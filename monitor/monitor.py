#!/usr/bin/env python3
"""nyrosoft-status: the monitor behind status.nyrosoft.uz.

    nyrosoft-status run                                 probe every 60 s (nyrosoft-status.service)
    nyrosoft-status show                                current status, uptime, open incidents
    nyrosoft-status check                               validate projects.json, probe once, compare with the server
    nyrosoft-status discover                            only the comparison with the server
    nyrosoft-status registry list|validate|apply|add-service|retire
    nyrosoft-status deploy-check PROJECT                last step of every deploy
    nyrosoft-status incident open|update ...            announce or update an incident
    nyrosoft-status maintenance add|cancel|finish ...   planned work, Tashkent time

What is monitored comes from projects.json (repository root; NYROSOFT_STATUS_REGISTRY
overrides). The running monitor re-reads it when the file changes, so adding a project
needs no restart. Check types: probes.py. Registry edits: registry.py.

Standard library only. Settings (environment, all optional):

    NYROSOFT_STATUS_DATA      /var/lib/nyrosoft-status   status/ lives here
    NYROSOFT_STATUS_REGISTRY  <repo>/projects.json
"""
from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import probes  # noqa: E402
import registry as reg  # noqa: E402
import statuspage as sp  # noqa: E402

DISCOVER_EVERY = 3600.0
NGINX_DIR = Path("/etc/nginx")
UNIT_DIR = Path("/etc/systemd/system")
PORT_RANGE = range(8000, 9000)  # the server's port rule: application ports start at 8000


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, "").strip() or default


def registry_path() -> Path:
    return Path(env("NYROSOFT_STATUS_REGISTRY") or sp.DEFAULT_REGISTRY)


def data_dir() -> Path:
    return Path(env("NYROSOFT_STATUS_DATA", "/var/lib/nyrosoft-status"))


# -- discovery: what runs on the server but is not in projects.json ---------------

def _nginx_server_names(root: Path = NGINX_DIR) -> set[str]:
    names: set[str] = set()
    for file in [*root.glob("conf.d/*.conf"), *root.glob("sites-enabled/*")]:
        try:
            text = file.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for line in text.splitlines():
            line = line.split("#", 1)[0].strip()
            if line.startswith("server_name"):
                names.update(n for n in line[len("server_name"):].rstrip(";").split() if n and n != "_")
    return names


def _enabled_units(root: Path = UNIT_DIR) -> set[str]:
    """Services and timers someone installed and enabled in /etc/systemd/system."""
    found: set[str] = set()
    for path in sorted([*root.glob("*.service"), *root.glob("*.timer")]):
        if path.is_symlink() and os.readlink(path) == "/dev/null":
            continue  # masked
        try:
            state = subprocess.run(["systemctl", "is-enabled", path.name], capture_output=True, text=True,
                                   timeout=10).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            continue
        if state == "enabled":
            found.add(path.name)
    return found


def _listening_ports() -> set[int]:
    try:
        out = subprocess.run(["ss", "-tlnH"], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return set()
    ports = set()
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 4:
            try:
                ports.add(int(parts[3].rsplit(":", 1)[1]))
            except (IndexError, ValueError):
                pass
    return {p for p in ports if p in PORT_RANGE}


def covered(path: Path | None = None) -> dict[str, set]:
    """Domains, units and ports projects.json accounts for: checks, project lists and "ignore".
    Planned and retired components count too: they are known, just not monitored."""
    raw = json.loads((path or registry_path()).read_text(encoding="utf-8"))
    out = {"domains": set(), "units": set(), "ports": set()}
    ignore = raw.get("ignore") or {}
    for key in out:
        out[key].update(ignore.get(key) or [])
    for project in raw.get("projects") or []:
        for key in out:
            out[key].update(project.get(key) or [])
        for component in project.get("components") or []:
            for check in component.get("checks") or [component.get("check") or {}]:
                if check.get("host"):
                    out["domains"].add(check["host"])
                for key in ("unit", "timer", "service"):
                    if check.get(key):
                        out["units"].add(check[key])
                if check.get("port"):
                    out["ports"].add(int(check["port"]))
    out["ports"] = {int(p) for p in out["ports"]}
    return out


def discover(path: Path | None = None, *, names=None, units=None, ports=None) -> dict[str, list]:
    """What is deployed on the server but missing from projects.json. Nothing found here is ever
    monitored automatically: a process without a public name and a check is not a "healthy service"."""
    known = covered(path)
    names = _nginx_server_names() if names is None else set(names)
    units = _enabled_units() if units is None else set(units)
    ports = _listening_ports() if ports is None else set(ports)
    return {
        "domains": sorted(n for n in names if n not in known["domains"]),
        "units": sorted(u for u in units if u not in known["units"]),
        "ports": sorted(p for p in ports if p not in known["ports"]),
    }


def print_missing(missing: dict[str, list], out=print) -> int:
    labels = {"domains": "nginx domain", "units": "enabled systemd unit", "ports": "listening port 8000-8999"}
    if not any(missing.values()):
        out("✓ projects.json covers every domain, service, timer and port on this server.")
        return 0
    out("✗ Running on this server but missing from projects.json (add a component with "
        "`nyrosoft-status registry apply`, list it in the project's \"domains\"/\"units\"/\"ports\", or in \"ignore\"):")
    for key, items in missing.items():
        for item in items:
            out(f"  {labels[key]}: {item}")
    return 1


# -- commands --------------------------------------------------------------------

class Registry:
    """Reloads projects.json when it changes; a broken file keeps the previous one."""

    def __init__(self, path: Path):
        self.path = path
        self.mtime = self._mtime()

    def _mtime(self) -> float | None:
        try:
            return self.path.stat().st_mtime
        except OSError:
            return None

    def refresh(self) -> bool:
        mtime = self._mtime()
        if mtime == self.mtime:
            return False
        self.mtime = mtime
        try:
            sp.configure(self.path)
        except ValueError as exc:
            print(f"nyrosoft-status: projects.json rejected, keeping the previous one: {exc}", file=sys.stderr, flush=True)
            return False
        print(f"nyrosoft-status: projects.json reloaded ({len(sp.COMPONENTS)} components)", flush=True)
        return True


def observe(now: float | None = None, runner: probes.Runner | None = None):
    """One round over every active component (tests and `check` use a fresh Runner)."""
    return (runner or probes.Runner()).observe(now)


def run(root: Path) -> int:
    halt = threading.Event()
    for signum in (signal.SIGTERM, signal.SIGINT):
        signal.signal(signum, lambda *_: halt.set())
    registry = Registry(registry_path())
    runner = probes.Runner()
    recorder = sp.StatusRecorder(sp.status_dir(root))
    recorder.set_session(started=time.time(), release=None)
    recorder.export()  # nginx can serve the file before the first observation
    print("nyrosoft-status: monitoring %d components every %.0f s" % (len(sp.COMPONENTS), sp.INTERVAL), flush=True)
    discovered = 0.0
    while not halt.is_set():
        started = time.monotonic()
        try:
            registry.refresh()
            now = time.time()
            observations, states, facts = runner.observe(now)
            if facts:
                recorder.set_facts(**facts)
            recorder.record(now, observations, states)
            if now - discovered >= DISCOVER_EVERY:
                discovered = now
                missing = discover(registry.path)
                if any(missing.values()):
                    print_missing(missing, out=lambda line: print(f"nyrosoft-status: {line}", file=sys.stderr,
                                                                  flush=True))
        except Exception as exc:  # noqa: BLE001 - one bad minute must not stop the monitor
            print(f"nyrosoft-status: recording failed: {exc!r}", file=sys.stderr, flush=True)
        halt.wait(max(1.0, sp.INTERVAL - (time.monotonic() - started)))
    return 0


def check(out=print) -> int:
    try:
        sp.configure(registry_path())
    except ValueError as exc:
        out(f"✗ projects.json: {exc}")
        return 2
    out(f"✓ projects.json: {len(sp.GROUPS)} projects, {len(sp.COMPONENTS)} active components.")
    observations, states, _ = observe()
    bad = 0
    for component in sp.COMPONENTS:
        observation = observations.get(component.id)
        state = observation.state if observation else "no result"
        detail = ", ".join(f"{kind}={s['state'] or '—'}" for kind, s in zip(component.probes, states[component.id]))
        bad += state != "up"
        out(f"  {'✓' if state == 'up' else '✗'} {component.group:<10} {component.id:<26} {state:<9} {detail}")
    return max(print_missing(discover(), out), 1 if bad else 0)


def parser() -> argparse.ArgumentParser:
    names = ", ".join(sp.BY_ID)
    root = argparse.ArgumentParser(prog="nyrosoft-status", description=__doc__.split("\n\n")[0])
    actions = root.add_subparsers(dest="statuspage_action", metavar="action", required=True)
    actions.add_parser("run", help="probe every minute and write status.json (systemd)")
    actions.add_parser("show", help="current status, uptime and open incidents (also re-exports status.json)")
    actions.add_parser("check", help="validate projects.json, probe once, compare with the server")
    actions.add_parser("discover", help="list domains, units and ports missing from projects.json")
    reg.add_parser(actions)
    deploy = actions.add_parser("deploy-check", help="last step of a deploy: the project is monitored and up")
    deploy.add_argument("project")
    deploy.add_argument("--wait", type=float, default=150.0, help="seconds to wait for the monitor (default 150)")
    incident = actions.add_parser("incident", help="announce or update an incident")
    incident_actions = incident.add_subparsers(dest="incident_action", metavar="open|update", required=True)
    opened = incident_actions.add_parser("open", help="announce a new incident")
    opened.add_argument("--components", required=True, help=f"comma separated: {names}")
    opened.add_argument("--impact", choices=("minor", "major"), default="minor")
    opened.add_argument("--status", choices=sp.INCIDENT_STATUSES[:3], default="investigating")
    updated = incident_actions.add_parser("update", help="post an update; --status resolved closes it")
    updated.add_argument("id", type=int)
    updated.add_argument("--status", choices=sp.INCIDENT_STATUSES, required=True)
    maintenance = actions.add_parser("maintenance", help="planned maintenance windows (Tashkent time)")
    maintenance_actions = maintenance.add_subparsers(dest="maintenance_action", metavar="add|cancel|finish",
                                                     required=True)
    added = maintenance_actions.add_parser("add", help="schedule a window")
    added.add_argument("--start", required=True, help="YYYY-MM-DD HH:MM, Tashkent time")
    added.add_argument("--end", required=True, help="YYYY-MM-DD HH:MM, Tashkent time")
    added.add_argument("--components", required=True, help=f"comma separated: {names}")
    for name in ("cancel", "finish"):
        maintenance_actions.add_parser(name, help=f"{name} a window").add_argument("id", type=int)
    for sub, needs_title, needs_message in ((opened, True, True), (updated, False, True), (added, True, False)):
        if needs_title:
            sub.add_argument("--title", required=True, help="title in Uzbek")
            sub.add_argument("--title-ru", help="title in Russian (Uzbek is shown when missing)")
        sub.add_argument("--message", required=needs_message, help="text in Uzbek")
        sub.add_argument("--message-ru", help="text in Russian (Uzbek is shown when missing)")
    return root


def main(argv=None) -> int:
    args = parser().parse_args(argv)
    action = args.statuspage_action
    if action == "run":
        return run(data_dir())
    if action == "check":
        return check()
    if action == "discover":
        return print_missing(discover())
    if action == "registry":
        return reg.command(args, registry_path())
    if action == "deploy-check":
        return reg.deploy_check(args.project, sp.status_dir(data_dir()) / "public" / "status.json", registry_path(),
                                wait=args.wait)
    return sp.command(data_dir(), args)


if __name__ == "__main__":
    sys.exit(main())
