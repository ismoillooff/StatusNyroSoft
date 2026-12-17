"""Checks the monitor runs. Each returns an Observation (up | degraded | down) or None ("no result").

Every function takes its limits as arguments; the defaults are the registry defaults
(README.md, "Tekshiruv turlari"). Nothing here writes anything anywhere.

    http       HTTPS to the local nginx with the public host name (real SNI), or a loopback URL
    edge       through public DNS and Cloudflare; only Cloudflare's own 52x/530 count as down
    systemd    systemctl is-active
    telegram   the unit's processes hold an established TCP connection to Telegram's networks
    heartbeat  a file the service touches (or writes {"ts": …}) is younger than max_age_s
    timer      a systemd timer is active and its last run succeeded within max_age_s
    tcp        127.0.0.1:<port> accepts a connection
    backup     last-backup.json says ok and is younger than max_age_h
    tls        every certificate nginx uses is valid for more than warn_days
    disk       used space below degraded_pct / down_pct
"""
from __future__ import annotations

import http.client
import ipaddress
import json
import re
import shutil
import socket
import ssl
import subprocess
import time
from datetime import datetime
from pathlib import Path

import statuspage as sp
from statuspage import Observation

TIMEOUT = 10.0
ORIGIN_UNREACHABLE = {520, 521, 522, 523, 524, 525, 526, 530}  # Cloudflare answering for an unreachable origin
TLS_WARN_DAYS = 14
NGINX_DIR = Path("/etc/nginx")
CGROUP_ROOT = Path("/sys/fs/cgroup")
# https://core.telegram.org/resources/cidr.txt
TELEGRAM_NETS = [ipaddress.ip_network(n) for n in (
    "91.108.4.0/22", "91.108.8.0/22", "91.108.12.0/22", "91.108.16.0/22", "91.108.20.0/22", "91.108.56.0/22",
    "91.105.192.0/23", "149.154.160.0/20", "185.76.151.0/24",
    "2001:67c:4e8::/48", "2001:b28:f23c::/48", "2001:b28:f23d::/48", "2001:b28:f23f::/48", "2a0a:f280::/32")]


# -- HTTP ----------------------------------------------------------------------------

class _LocalHTTPS(http.client.HTTPSConnection):
    """HTTPS to 127.0.0.1 with the public host name as SNI, so nginx picks the real server block and certificate."""

    def __init__(self, host: str, **kwargs):
        super().__init__(host, 443, **kwargs)
        self._sni = host

    def connect(self):
        raw = socket.create_connection(("127.0.0.1", 443), self.timeout)
        self.sock = self._context.wrap_socket(raw, server_hostname=self._sni)


def _get(host: str, path: str, *, local: bool, timeout: float = TIMEOUT, url: str | None = None) -> tuple[int, float, bytes]:
    """One GET. Returns (status, milliseconds, first 64 KiB of the body). Raises OSError on network errors."""
    started = time.monotonic()
    if url:  # loopback service without nginx (http://127.0.0.1:PORT/...)
        match = re.match(r"(https?)://(127\.0\.0\.1|localhost):(\d+)(/.*)?$", url)
        if not match:
            raise OSError("not a loopback url")
        scheme, hostname, port, path = match.group(1), match.group(2), int(match.group(3)), match.group(4) or "/"
        if scheme == "https":
            context = ssl._create_unverified_context()  # noqa: SLF001 - loopback, self-signed is normal
            connection = http.client.HTTPSConnection(hostname, port, timeout=timeout, context=context)
        else:
            connection = http.client.HTTPConnection(hostname, port, timeout=timeout)
        host = f"{hostname}:{port}"
    else:
        context = ssl.create_default_context()
        if local:  # our own nginx: origin certificates (Cloudflare origin CA) are not publicly trusted
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
        connection = (_LocalHTTPS(host, timeout=timeout, context=context) if local
                      else http.client.HTTPSConnection(host, 443, timeout=timeout, context=context))
    try:
        connection.request("GET", path or "/", headers={"Host": host, "User-Agent": "nyrosoft-status/1",
                                                        "Accept": "*/*"})
        response = connection.getresponse()
        body = response.read(65536)
        return response.status, (time.monotonic() - started) * 1000, body
    finally:
        connection.close()


def site_observation(status: int | None, ms: float | None, *, expect=None, slow_ms: float | None = None,
                     body: bytes = b"", contains: str | None = None) -> Observation:
    if status is None:
        return Observation("down")
    ok = status in expect if expect else 200 <= status < 400
    if not ok or (contains and contains.encode("utf-8") not in body):
        return Observation("down")
    return Observation("degraded" if ms is not None and ms > (slow_ms or sp.SLOW_MS) else "up", ms)


def probe_http(host: str | None = None, path: str = "/", *, url: str | None = None, expect=None, contains=None,
               timeout: float = TIMEOUT, slow_ms: float | None = None) -> Observation:
    try:
        status, ms, body = _get(host or "", path, local=True, timeout=timeout, url=url)
    except (OSError, http.client.HTTPException):
        return Observation("down")
    return site_observation(status, ms, expect=expect, slow_ms=slow_ms, body=body, contains=contains)


def probe_site(host: str, path: str = "/") -> Observation:  # kept for callers of the first version
    return probe_http(host, path)


def network_observation(status: int | None) -> Observation:
    """The Cloudflare edge answered; only its own 52x/530 say it cannot reach us."""
    if status is None or status in ORIGIN_UNREACHABLE:
        return Observation("down")
    return Observation("up")


def probe_edge(url: str, timeout: float = TIMEOUT) -> Observation:
    match = re.match(r"https://([^/:]+)(/.*)?$", url or "")
    if not match:
        return Observation("down")
    try:
        status, _, _ = _get(match.group(1), match.group(2) or "/", local=False, timeout=timeout)
    except (OSError, http.client.HTTPException, socket.timeout):
        return network_observation(None)
    return network_observation(status)


# -- processes ---------------------------------------------------------------------------

def _systemctl(*args: str, timeout: float = 10) -> subprocess.CompletedProcess | None:
    try:
        return subprocess.run(["systemctl", *args], capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return None


def unit_properties(unit: str, *names: str) -> dict[str, str]:
    result = _systemctl("show", "--timestamp=unix", unit, *[f"-p{n}" for n in names])
    if result is None or result.returncode != 0:
        return {}
    return dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)


def probe_unit(unit: str) -> Observation | None:
    if not unit:
        return None
    result = _systemctl("is-active", "--quiet", unit)
    if result is None:
        return None
    return Observation("up" if result.returncode == 0 else "down")


def unit_pids(unit: str) -> set[int]:
    group = unit_properties(unit, "ControlGroup").get("ControlGroup", "")
    if not group:
        return set()
    pids: set[int] = set()
    for procs in (CGROUP_ROOT / group.lstrip("/")).rglob("cgroup.procs"):
        try:
            pids.update(int(line) for line in procs.read_text().split())
        except (OSError, ValueError):
            continue
    return pids


def established_peers() -> dict[int, list[str]]:
    """pid -> remote addresses of its established TCP connections (one `ss` per round)."""
    try:
        out = subprocess.run(["ss", "-tnpH", "state", "established"], capture_output=True, text=True,
                             timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return {}
    peers: dict[int, list[str]] = {}
    for line in out.splitlines():
        parts = line.split()
        if len(parts) < 5:
            continue
        remote = parts[3].rsplit(":", 1)[0].strip("[]")
        for pid in re.findall(r"pid=(\d+)", line):
            peers.setdefault(int(pid), []).append(remote)
    return peers


def is_telegram(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return False
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return any(ip in net for net in TELEGRAM_NETS)


def telegram_linked(unit: str, peers: dict[int, list[str]] | None = None) -> bool | None:
    """True: a process of the unit talks to Telegram now. None: the unit has no processes."""
    pids = unit_pids(unit)
    if not pids:
        return None
    peers = established_peers() if peers is None else peers
    return any(is_telegram(addr) for pid in pids for addr in peers.get(pid, ()))


def probe_heartbeat(path: str, max_age_s: float, now: float | None = None) -> Observation:
    """A file the service rewrites while it works: {"ts": epoch} / {"at": ISO time}, or just its mtime."""
    now = now or time.time()
    file = Path(path)
    try:
        stamp = file.stat().st_mtime
        text = file.read_text(encoding="utf-8", errors="replace")[:4096].strip()
    except OSError:
        return Observation("down")
    if text.startswith("{"):
        try:
            data = json.loads(text)
            if isinstance(data.get("ts"), (int, float)):
                stamp = float(data["ts"])
            elif isinstance(data.get("at"), str):
                stamp = datetime.fromisoformat(data["at"].replace("Z", "+00:00")).timestamp()
            if data.get("ok") is False:
                return Observation("down")
        except (ValueError, AttributeError):
            pass
    return Observation("down" if now - stamp > max_age_s else "up")


def _unix(value: str | None) -> float | None:
    if value and value.startswith("@"):
        try:
            return float(value[1:])
        except ValueError:
            return None
    return None


def probe_timer(timer: str, max_age_s: float, service: str | None = None, now: float | None = None) -> Observation:
    """Up while the timer waits for its next run and the last run (if any) succeeded within max_age_s."""
    now = now or time.time()
    service = service or timer.removesuffix(".timer") + ".service"
    t = unit_properties(timer, "ActiveState", "ActiveEnterTimestamp")
    s = unit_properties(service, "ActiveState", "Result", "ExecMainStatus", "ExecMainExitTimestamp",
                        "ExecMainStartTimestamp")
    if not t or not s:
        return None
    if t.get("ActiveState") != "active":
        return Observation("down")
    if s.get("ActiveState") in ("active", "activating", "reloading"):
        return Observation("up")  # running right now
    if s.get("ActiveState") == "failed" or s.get("Result", "success") != "success":
        return Observation("down")
    last = _unix(s.get("ExecMainExitTimestamp")) or _unix(s.get("ExecMainStartTimestamp"))
    if last is None:  # never ran since the timer was started: waiting is healthy, for one period
        since = _unix(t.get("ActiveEnterTimestamp"))
        return Observation("up" if since is None or now - since <= max_age_s else "down")
    return Observation("down" if now - last > max_age_s else "up")


def probe_tcp(port: int, host: str = "127.0.0.1", timeout: float = 5) -> Observation:
    started = time.monotonic()
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            pass
    except (OSError, ValueError):
        return Observation("down")
    return Observation("up", (time.monotonic() - started) * 1000)


# -- server ------------------------------------------------------------------------------

def probe_disk(path: str = "/", degraded_pct: float = 85, down_pct: float = 95) -> Observation:
    try:
        usage = shutil.disk_usage(path)
    except OSError:
        return Observation("down")
    used = 100.0 * (usage.total - usage.free) / usage.total if usage.total else 100.0
    return Observation("down" if used >= down_pct else "degraded" if used >= degraded_pct else "up")


def probe_backup(path: str, max_age_h: float = sp.BACKUP_FRESH_HOURS) -> Observation:
    finished = sp.backup_finished(Path(path))
    if finished is None:
        return Observation("down")
    return Observation("up" if time.time() - finished <= max_age_h * 3600 else "degraded")


def nginx_certificates(root: Path = NGINX_DIR) -> list[Path]:
    """Every ssl_certificate file the enabled nginx configuration names (keys excluded).

    Reads nginx.conf, conf.d/ and sites-enabled/, and snippets only where they are included,
    so an unused snippet (Debian's snakeoil.conf) does not count."""
    queue = [root / "nginx.conf", *root.glob("conf.d/*.conf"), *root.glob("sites-enabled/*")]
    seen: set[Path] = set()
    found: set[Path] = set()
    while queue:
        file = queue.pop()
        if file in seen:
            continue
        seen.add(file)
        try:
            text = file.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        text = "\n".join(line.split("#", 1)[0] for line in text.splitlines())
        for match in re.finditer(r"(?:^|[\s;{}])ssl_certificate\s+([^;\s]+)\s*;", text):
            if "$" not in match.group(1):
                found.add(Path(match.group(1)))
        for match in re.finditer(r"(?:^|[\s;{}])include\s+([^;\s]+)\s*;", text):
            if "snippets/" in match.group(1):
                target = Path(match.group(1))
                queue.extend(sorted((target if target.is_absolute() else root / target).parent.glob(target.name)))
    return sorted(found)


def certificate_expiry(path: Path) -> float | None:
    """notAfter of a PEM certificate (epoch seconds), or None when it cannot be read."""
    try:
        decoded = ssl._ssl._test_decode_cert(str(path))  # noqa: SLF001 - stdlib, no extra dependency
        return float(ssl.cert_time_to_seconds(decoded["notAfter"]))
    except (OSError, ssl.SSLError, KeyError, ValueError):
        return None


def probe_tls(files: list[str] | None = None, warn_days: float = TLS_WARN_DAYS,
              now: float | None = None) -> tuple[Observation, float | None]:
    """Down: a certificate expired or cannot be read. Degraded: one expires within warn_days."""
    now = now or time.time()
    paths = [Path(f) for f in files] if files else nginx_certificates()
    if not paths:
        return Observation("down"), None
    expiries = [certificate_expiry(p) for p in paths]
    if any(e is None for e in expiries):
        return Observation("down"), None
    first = min(expiries)
    if first <= now:
        return Observation("down"), first
    return Observation("degraded" if first - now < warn_days * 86400 else "up"), first


# -- one component -----------------------------------------------------------------------

SEVERITY = {"up": 0, "degraded": 1, "down": 2}


def combine(results: list[Observation | None]) -> Observation | None:
    """down > degraded > no result > up: a missing result never turns into a healthy one."""
    known = [r for r in results if r is not None]
    worst = max(known, key=lambda r: SEVERITY[r.state], default=None)
    if worst is not None and worst.state != "up":
        return Observation(worst.state, next((r.latency_ms for r in known if r.latency_ms is not None), None))
    if len(known) < len(results) or not known:
        return None
    return Observation("up", next((r.latency_ms for r in known if r.latency_ms is not None), None))


class Runner:
    """Runs every component's checks; remembers what a check needs between rounds
    (its last result when it is not due yet, how long Telegram has been unreachable)."""

    def __init__(self):
        self.last: dict[tuple[str, int], tuple[float, Observation | None]] = {}
        self.telegram_misses: dict[tuple[str, int], int] = {}

    def run_check(self, key: tuple[str, int], check: dict, now: float, facts: dict,
                  peers: dict | None) -> Observation | None:
        kind = check["type"]
        timeout = float(check.get("timeout_s", TIMEOUT))
        if kind == "http":
            return probe_http(check.get("host"), check.get("path", "/"), url=check.get("url"), expect=check.get("expect"),
                              contains=check.get("contains"), timeout=timeout, slow_ms=check.get("slow_ms"))
        if kind == "edge":
            return probe_edge(check["url"], timeout)
        if kind == "systemd":
            return probe_unit(check["unit"])
        if kind == "telegram":
            linked = telegram_linked(check["unit"], peers)
            if linked is None:
                return Observation("down")  # no process at all
            misses = 0 if linked else self.telegram_misses.get(key, 0) + 1
            self.telegram_misses[key] = misses
            # a reconnect takes seconds; only a link missing for `grace` rounds in a row counts
            return Observation("down" if misses >= int(check.get("grace", 3)) else "up")
        if kind == "heartbeat":
            return probe_heartbeat(check["path"], float(check["max_age_s"]), now)
        if kind == "timer":
            return probe_timer(check["timer"], float(check["max_age_s"]), check.get("service"), now)
        if kind == "tcp":
            return probe_tcp(check["port"], check.get("host", "127.0.0.1"), timeout)
        if kind == "backup":
            return probe_backup(check["path"], float(check.get("max_age_h", sp.BACKUP_FRESH_HOURS)))
        if kind == "tls":
            observation, first = probe_tls(check.get("files"), check.get("warn_days", TLS_WARN_DAYS), now)
            facts["tls_valid_until"] = first
            return observation
        if kind == "disk":
            return probe_disk(check.get("path", "/"), check.get("degraded_pct", 85), check.get("down_pct", 95))
        return None

    def observe(self, now: float | None = None, components=None) -> tuple[dict, dict, dict]:
        """Returns (observations per component, public check states per component, public facts)."""
        now = now or time.time()
        components = sp.COMPONENTS if components is None else components
        facts: dict = {}
        needs_peers = any(c["type"] == "telegram" for comp in components for c in comp.checks)
        peers = established_peers() if needs_peers else None
        observations: dict[str, Observation | None] = {}
        states: dict[str, list] = {}
        for component in components:
            results = []
            for index, check in enumerate(component.checks):
                key = (component.id, index)
                every = float(check.get("every_s", 0) or 0)
                cached = self.last.get(key)
                if cached and every and now - cached[0] < every - 1:
                    result = cached[1]
                else:
                    try:
                        result = self.run_check(key, check, now, facts, peers)
                    except (KeyError, TypeError, ValueError):  # a broken check is "no result", never "up"
                        result = None
                    self.last[key] = (now, result)
                results.append(result)
            observations[component.id] = combine(results)
            states[component.id] = [{"state": r.state if r else None} for r in results]
        return observations, states, facts
