"""Data behind the public status page, status.nyrosoft.uz.

    nyrosoft-status.service (monitor.py)      /var/lib/nyrosoft-status/status/
      every 60 s: observe() ──► record() ──► status.sqlite3     history, incidents
                                         └─► public/status.json  what the page reads
    nginx serves public/status.json and the static page in /var/www/nyrosoft/status.

What is monitored is not written here: it comes from the registry, projects.json
in the repository root (NYROSOFT_STATUS_REGISTRY overrides the path). Every
project deployed on the server is one group there, and each of its parts (site,
API, bot, worker) is one component with a private "check" that monitor.py runs.
Time is booked per component and per local day (Asia/Tashkent), so the page can
show 90 days of uptime without keeping 90 days of samples.

When the monitor is not running, nothing is recorded. The next start therefore
books the time since the last sample as an outage, and a gap of 5 minutes or
more becomes an incident. Planned work is announced with `nyrosoft-status
maintenance add`; outage time inside a maintenance window is booked as
maintenance, not as downtime.

Nothing secret goes into status.json: the "check" of a component (ports, units,
paths, health URLs) never leaves the registry; no error text, no commit hashes.
"""
from __future__ import annotations

import json
import math
import os
import sqlite3
import statistics
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from xml.sax.saxutils import escape as xml_escape

SCHEMA_VERSION = 1
INTERVAL = 60.0  # seconds between observations
MAX_WEIGHT = 150.0  # a sample covers at most this much time; more is a gap
INCIDENT_GAP = 300.0  # a gap this long becomes an incident
DOWN_AFTER = 2  # consecutive down samples before an incident opens
DEGRADED_AFTER = 5  # consecutive degraded samples before an incident opens
RECOVER_AFTER = 3  # consecutive good samples before an automatic incident resolves
SLOW_MS = 3000.0  # a public answer slower than this is degraded
HISTORY_DAYS = 90
SAMPLE_RETENTION = 2 * 86400
LATENCY_BUCKET = 15 * 60
BACKUP_FRESH_HOURS = 30.0
RECENT_HOURS = 24  # the per-component 24-hour strip, LATENCY_BUCKET slots
FEED_ENTRIES = 50
STALE_AFTER = 3 * INTERVAL + 30  # no sample for this long: every component is "unknown" (status.json stale_after_s)
MIN_STATS_SAMPLES = 30  # fewer raw samples than this over 24 h: no p50/p95/p99
MIN_BUCKET_SAMPLES = 10  # fewer raw samples in a 15-minute slot: no p95 for that slot
STATE_CODE = {"up": "up", "degraded": "degraded", "down": "down", "maint": "maint"}

TZ = timezone(timedelta(hours=5), "Asia/Tashkent")  # Uzbekistan has no DST
STATES = ("up", "degraded", "down", "maint")
SEVERITY = {"up": 0, "maint": 1, "degraded": 2, "down": 3}
INCIDENT_STATUSES = ("investigating", "identified", "monitoring", "resolved")


@dataclass(frozen=True)
class Component:
    id: str
    group: str
    name: dict
    description: dict
    core: bool = False  # all core components down at once = "major outage" (the whole server)
    domain: str | None = None  # public host of an HTTP check; such components have response times
    on_gap: bool = True  # booked as down while the monitor was not running
    in_overall: bool = True
    probe: str = "origin_http"  # kind of the first check, explained on the page ("Ma'lumot"); generic
    icon: str | None = None  # icon name on the page (web/assets/app.js ICON)
    checks: tuple = field(default=(), compare=False, repr=False)  # private: what monitor.py runs
    kind: str = "web"  # web | api | bot | agent | worker | scheduled | backup | infra
    criticality: str = "normal"  # critical | normal | low
    used_by: tuple = ()  # shared components: the projects that depend on them
    down_after: int = 2  # consecutive failed samples before an automatic incident
    degraded_after: int = 5  # consecutive slow samples before a "minor" incident
    recover_after: int = 3  # consecutive good samples before it resolves
    added: str | None = None  # date the component entered the registry (informational)

    @property
    def check(self) -> dict:
        return self.checks[0] if self.checks else {}

    @property
    def probes(self) -> list[str]:
        return [PROBE_KIND[c["type"]] for c in self.checks]


@dataclass(frozen=True)
class Group:
    id: str
    name: dict
    description: dict
    url: str | None = None
    kind: str = "project"  # project | standalone (a bot or worker of its own) | shared (infrastructure)


# check type in projects.json -> public probe kind in status.json (never the check's details)
PROBE_KIND = {"http": "origin_http", "edge": "edge_http", "systemd": "service_unit", "tcp": "tcp_port",
              "backup": "backup_age", "tls": "tls_expiry", "disk": "disk_usage", "telegram": "telegram_link",
              "heartbeat": "heartbeat", "timer": "scheduled_run"}
# what each check type must name; numbers are validated separately
CHECK_REQUIRES = {"http": (("host", "url"),), "edge": (("url",),), "systemd": (("unit",),), "tcp": (("port",),),
                  "backup": (("path",),), "tls": (), "disk": (), "telegram": (("unit",),),
                  "heartbeat": (("path",), ("max_age_s",)), "timer": (("timer",), ("max_age_s",))}
CHECK_NUMBERS = ("timeout_s", "every_s", "slow_ms", "max_age_s", "port", "warn_days", "degraded_pct", "down_pct",
                 "grace", "max_age_h")
KINDS = ("web", "api", "bot", "agent", "worker", "scheduled", "backup", "infra")
GROUP_KINDS = ("project", "standalone", "shared")
CRITICALITY = ("critical", "normal", "low")
# kinds that describe the server's housekeeping rather than what users use: shown, not counted in "overall"
NOT_IN_OVERALL = ("backup", "scheduled")
NOT_ON_GAP = ("backup", "scheduled")
ID_CHARS = set("abcdefghijklmnopqrstuvwxyz0123456789-_")
DEFAULT_REGISTRY = Path(__file__).resolve().parent.parent / "projects.json"


def _text(value, where: str, what: str = "name") -> dict:
    if not isinstance(value, dict) or not str(value.get("uz", "")).strip() or not str(value.get("ru", "")).strip():
        raise ValueError(f"{where}: {what} needs both {{\"uz\": …, \"ru\": …}}")
    return {"uz": str(value["uz"]).strip(), "ru": str(value["ru"]).strip()}


def _id(value, where: str) -> str:
    value = str(value or "").strip()
    if not value or set(value) - ID_CHARS:
        raise ValueError(f"{where}: id {value!r} must be non-empty and use a-z, 0-9, '-' and '_' only")
    return value


def _checks(item: dict, where: str, defaults: dict | None = None) -> tuple:
    raw = item.get("checks") if "checks" in item else [item["check"]] if "check" in item else []
    if not isinstance(raw, list) or not raw:
        raise ValueError(f"{where}: needs \"checks\" (a non-empty list) or \"check\"")
    out = []
    for n, check in enumerate(raw, 1):
        here = f"{where} check {n}"
        if not isinstance(check, dict) or check.get("type") not in PROBE_KIND:
            raise ValueError(f"{here}: type must be one of {', '.join(PROBE_KIND)}")
        for alternatives in CHECK_REQUIRES[check["type"]]:
            if not any(check.get(key) not in (None, "") for key in alternatives):
                raise ValueError(f"{here} ({check['type']}): needs {' or '.join(alternatives)}")
        for key in CHECK_NUMBERS:
            if key in check and (isinstance(check[key], bool) or not isinstance(check[key], (int, float))
                                 or check[key] <= 0):
                raise ValueError(f"{here}: {key} must be a positive number")
        if check["type"] == "http" and check.get("url") and not str(check["url"]).startswith(
                ("http://127.0.0.1:", "https://127.0.0.1:", "http://localhost:")):
            raise ValueError(f"{here}: url is for loopback services only; public sites use host + path")
        if "expect" in check and not (isinstance(check["expect"], list) and check["expect"]
                                      and all(isinstance(c, int) and 100 <= c <= 599 for c in check["expect"])):
            raise ValueError(f"{here}: expect must be a list of HTTP status codes")
        check = dict(check)
        for key in ("timeout_s", "slow_ms"):  # registry-wide defaults; a check may override them
            if key in (defaults or {}) and key not in check and (key != "slow_ms" or check["type"] == "http"):
                check[key] = defaults[key]
        out.append(check)
    return tuple(out)


def load_registry(path: Path) -> tuple[dict, tuple, tuple, tuple]:
    """projects.json -> (site, groups, active components, planned components).

    Raises ValueError naming the place of the first mistake; nothing is half-loaded."""
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"{path}: {exc}") from exc
    if not isinstance(raw, dict) or not isinstance(raw.get("projects"), list):
        raise ValueError(f"{path}: needs a \"projects\" list")
    site = raw.get("site") or {}
    defaults = raw.get("defaults") or {}
    if not isinstance(defaults, dict):
        raise ValueError(f"{path}: defaults must be an object")
    for key in ("timeout_s", "slow_ms"):
        if key in defaults and (isinstance(defaults[key], bool) or not isinstance(defaults[key], (int, float))
                                or defaults[key] <= 0):
            raise ValueError(f"{path}: defaults.{key} must be a positive number")
    base_confirm = {"down_after": DOWN_AFTER, "degraded_after": DEGRADED_AFTER, "recover_after": RECOVER_AFTER,
                    **(defaults.get("confirm") or {})}
    groups, components, planned, seen = [], [], [], set()
    project_ids = [str(p.get("id", "")) for p in raw["projects"] if isinstance(p, dict)]
    for project in raw["projects"]:
        pid = _id(project.get("id"), "project")
        if pid in {g.id for g in groups}:
            raise ValueError(f"project {pid}: id repeated")
        kind = project.get("kind", "project")
        if kind not in GROUP_KINDS:
            raise ValueError(f"project {pid}: kind must be one of {', '.join(GROUP_KINDS)}")
        groups.append(Group(pid, _text(project.get("name"), pid), _text(project.get("description"), pid, "description"),
                            project.get("url"), kind))
        for item in project.get("components") or []:
            cid = _id(item.get("id"), f"{pid}/?")
            where = f"{pid}/{cid}"
            if cid in seen:
                raise ValueError(f"{where}: component id repeated")
            seen.add(cid)
            ckind = item.get("kind")
            if ckind not in KINDS:
                raise ValueError(f"{where}: kind must be one of {', '.join(KINDS)}")
            criticality = item.get("criticality", "normal")
            if criticality not in CRITICALITY:
                raise ValueError(f"{where}: criticality must be one of {', '.join(CRITICALITY)}")
            used_by = tuple(item.get("used_by") or ())
            unknown = [u for u in used_by if u not in project_ids]
            if unknown:
                raise ValueError(f"{where}: used_by names unknown project(s) {', '.join(unknown)}")
            confirm = {**base_confirm, **(item.get("confirm") or {})}
            for key in ("down_after", "degraded_after", "recover_after"):
                if key in confirm and (not isinstance(confirm[key], int) or isinstance(confirm[key], bool)
                                       or not 1 <= confirm[key] <= 60):
                    raise ValueError(f"{where}: confirm.{key} must be a whole number from 1 to 60")
            status = item.get("status", "active")
            if status not in ("active", "planned", "retired"):
                raise ValueError(f"{where}: status must be active, planned or retired")
            checks = _checks(item, where, defaults)
            first = checks[0]
            http = next((c for c in checks if c["type"] == "http"), None)
            component = Component(
                cid, pid, _text(item.get("name"), where), _text(item.get("description"), where, "description"),
                core=bool(item.get("core", False)),
                domain=(http.get("host") or "local") if http else None,
                on_gap=bool(item.get("on_gap", ckind not in NOT_ON_GAP and first["type"] not in ("tls", "backup"))),
                in_overall=bool(item.get("in_overall", ckind not in NOT_IN_OVERALL
                                         and first["type"] not in ("tls", "disk", "backup"))),
                probe=PROBE_KIND[first["type"]], icon=item.get("icon"), checks=checks, kind=ckind,
                criticality=criticality, used_by=used_by,
                down_after=confirm.get("down_after", DOWN_AFTER), degraded_after=confirm.get("degraded_after", DEGRADED_AFTER),
                recover_after=confirm.get("recover_after", RECOVER_AFTER), added=item.get("added"))
            if status == "active":
                components.append(component)
            elif status == "planned":
                planned.append(component)
            # retired: not probed, not shown; its history stays in the database
    if not components:
        raise ValueError(f"{path}: no active components")
    return site, tuple(groups), tuple(components), tuple(planned)


def configure(path: Path | str | None = None) -> None:
    """Load the registry into the module: GROUPS, COMPONENTS, BY_ID, PLANNED, SITE_URL, BRAND."""
    global SITE, SITE_URL, BRAND, GROUPS, GROUP_BY_ID, COMPONENTS, BY_ID, PLANNED
    site, groups, components, planned = load_registry(
        Path(path or os.environ.get("NYROSOFT_STATUS_REGISTRY") or DEFAULT_REGISTRY))
    SITE, GROUPS, COMPONENTS, PLANNED = site, groups, components, planned
    SITE_URL = str(SITE.get("url") or "https://status.nyrosoft.uz").rstrip("/")
    BRAND = str(SITE.get("name") or "NyroSoft")
    GROUP_BY_ID = {group.id: group for group in GROUPS}
    BY_ID = {component.id: component for component in COMPONENTS}


configure()


@dataclass(frozen=True)
class Observation:
    state: str  # up | degraded | down
    latency_ms: float | None = None


# -- probes -> observations live in monitor.py; this one is shared with the tests --

def backup_observation(path: Path | None, now: datetime | None = None) -> Observation | None:
    if path is None:
        return None
    try:
        record = json.loads(Path(path).read_text(encoding="utf-8-sig"))
        finished = datetime.fromisoformat(record["finished_utc"])
    except (OSError, ValueError, KeyError, TypeError):
        return Observation("degraded")
    if finished.tzinfo is None:
        finished = finished.replace(tzinfo=timezone.utc)
    age = ((now or datetime.now(timezone.utc)) - finished).total_seconds() / 3600
    return Observation("up" if record.get("ok") and age <= BACKUP_FRESH_HOURS else "degraded")


def backup_finished(path: Path | None) -> float | None:
    """Epoch seconds of the last successful backup, or None."""
    if path is None:
        return None
    try:
        record = json.loads(Path(path).read_text(encoding="utf-8-sig"))
        finished = datetime.fromisoformat(record["finished_utc"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if not record.get("ok"):
        return None
    if finished.tzinfo is None:
        finished = finished.replace(tzinfo=timezone.utc)
    return finished.timestamp()


def percentile(values, fraction: float) -> float | None:
    """Nearest-rank percentile; None for no values."""
    ordered = sorted(values)
    if not ordered:
        return None
    rank = max(1, math.ceil(fraction * len(ordered)))
    return ordered[min(rank, len(ordered)) - 1]


# -- storage -----------------------------------------------------------------

def local_day(ts: float) -> str:
    return datetime.fromtimestamp(ts, TZ).date().isoformat()


def day_segments(start: float, end: float):
    """(day, start, end) pieces of [start, end) split at local midnight."""
    current = start
    while current < end:
        local = datetime.fromtimestamp(current, TZ)
        midnight = datetime.combine(local.date() + timedelta(days=1), datetime.min.time(), TZ).timestamp()
        piece_end = min(end, midnight)
        yield local.date().isoformat(), current, piece_end
        current = piece_end


def _subtract(start: float, end: float, windows: list[tuple[float, float]]):
    """Split [start, end) into (piece_start, piece_end, inside_a_window)."""
    cuts = sorted((max(start, a), min(end, b)) for a, b in windows if a < end and b > start)
    cursor = start
    for a, b in cuts:
        if a > cursor:
            yield cursor, a, False
        if b > cursor:
            yield max(a, cursor), b, True
            cursor = b
    if cursor < end:
        yield cursor, end, False


class StatusStore:
    """status.sqlite3: daily time per component, recent samples, incidents. Safe for the
    runner thread and the statuspage CLI at the same time (WAL, immediate transactions)."""

    def __init__(self, directory: Path):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.path = self.directory / "status.sqlite3"
        db = sqlite3.connect(self.path, timeout=15)
        try:  # executescript commits on its own, so it stays outside transaction()
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS daily (
                    day TEXT NOT NULL, component TEXT NOT NULL,
                    up_s REAL NOT NULL DEFAULT 0, degraded_s REAL NOT NULL DEFAULT 0,
                    down_s REAL NOT NULL DEFAULT 0, maint_s REAL NOT NULL DEFAULT 0,
                    latency_sum REAL NOT NULL DEFAULT 0, latency_n INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (day, component));
                CREATE TABLE IF NOT EXISTS samples (
                    ts REAL NOT NULL, component TEXT NOT NULL, state TEXT NOT NULL, latency REAL);
                CREATE INDEX IF NOT EXISTS samples_ts ON samples (ts);
                CREATE TABLE IF NOT EXISTS incidents (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    kind TEXT NOT NULL,          -- auto | manual | maintenance
                    impact TEXT NOT NULL,        -- minor | major | maintenance
                    status TEXT NOT NULL,        -- investigating .. resolved | scheduled | cancelled
                    title_uz TEXT NOT NULL, title_ru TEXT NOT NULL DEFAULT '',
                    components TEXT NOT NULL,    -- JSON list of component ids
                    started REAL NOT NULL,       -- maintenance: window start
                    ended REAL,                  -- resolved at / maintenance: window end
                    created REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS incident_updates (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    incident_id INTEGER NOT NULL REFERENCES incidents (id),
                    ts REAL NOT NULL, status TEXT NOT NULL,
                    body_uz TEXT NOT NULL, body_ru TEXT NOT NULL DEFAULT '');
            """)
        finally:
            db.close()

    @contextmanager
    def transaction(self):
        db = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute("BEGIN IMMEDIATE")
            try:
                yield db
            except BaseException:
                db.execute("ROLLBACK")
                raise
            db.execute("COMMIT")
        finally:
            db.close()

    # meta
    @staticmethod
    def get_meta(db, key: str, default=None):
        row = db.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
        return json.loads(row["value"]) if row else default

    @staticmethod
    def set_meta(db, key: str, value) -> None:
        db.execute("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                   (key, json.dumps(value)))

    # time
    @staticmethod
    def book(db, component: str, start: float, end: float, state: str,
             windows: list[tuple[float, float]] = (), latency: float | None = None) -> None:
        """Add [start, end) in `state`; down/degraded time inside a maintenance window counts as maintenance."""
        pieces = [] if end <= start else (
            _subtract(start, end, list(windows)) if state in ("down", "degraded") else [(start, end, False)])
        for piece_start, piece_end, maintained in pieces:
            booked = "maint" if maintained else state
            for day, a, b in day_segments(piece_start, piece_end):
                db.execute(f"""INSERT INTO daily (day, component, {booked}_s) VALUES (?, ?, ?)
                               ON CONFLICT (day, component) DO UPDATE SET {booked}_s = {booked}_s + excluded.{booked}_s""",
                           (day, component, b - a))
        if latency is not None:
            db.execute("""INSERT INTO daily (day, component, latency_sum, latency_n) VALUES (?, ?, ?, 1)
                          ON CONFLICT (day, component) DO UPDATE SET latency_sum = latency_sum + excluded.latency_sum,
                          latency_n = latency_n + 1""", (local_day(end - 0.001), component, latency))

    # incidents
    @staticmethod
    def maintenance_windows(db, start: float, end: float) -> dict[str, list[tuple[float, float]]]:
        windows: dict[str, list[tuple[float, float]]] = {}
        for row in db.execute("""SELECT components, started, ended FROM incidents WHERE kind = 'maintenance'
                                 AND status != 'cancelled' AND started < ? AND ended > ?""", (end, start)):
            for component in json.loads(row["components"]):
                windows.setdefault(component, []).append((row["started"], row["ended"]))
        return windows

    @staticmethod
    def create_incident(db, *, kind: str, impact: str, status: str, title: dict, components, started: float,
                        ended: float | None = None, now: float | None = None) -> int:
        cursor = db.execute("""INSERT INTO incidents (kind, impact, status, title_uz, title_ru, components, started,
                               ended, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                            (kind, impact, status, title["uz"], title.get("ru", ""), json.dumps(sorted(components)),
                             started, ended, now or time.time()))
        return cursor.lastrowid

    @staticmethod
    def add_update(db, incident_id: int, ts: float, status: str, body: dict) -> None:
        db.execute("INSERT INTO incident_updates (incident_id, ts, status, body_uz, body_ru) VALUES (?, ?, ?, ?, ?)",
                   (incident_id, ts, status, body["uz"], body.get("ru", "")))

    @staticmethod
    def incident(db, incident_id: int):
        return db.execute("SELECT * FROM incidents WHERE id = ?", (incident_id,)).fetchone()


# -- automatic incidents: wording ---------------------------------------------

def _names(components, language: str) -> str:
    components = [c for c in sorted(components, key=lambda c: [x.id for x in COMPONENTS].index(c)) if c in BY_ID]
    core = [c.id for c in COMPONENTS if c.core]
    if core and all(c in components for c in core) and len(components) >= len(core):
        return "Barcha loyihalar" if language == "uz" else "Все проекты"
    names = [_label(BY_ID[c], language) for c in components]
    joiner = " va " if language == "uz" else " и "
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + joiner + names[-1]


def _label(component: Component, language: str) -> str:
    """'EduTester — API': component names repeat across projects, so the project goes first."""
    group = GROUP_BY_ID.get(component.group)
    return f"{group.name[language]} — {component.name[language]}" if group else component.name[language]


def auto_title(components, impact: str) -> dict:
    uz, ru = _names(components, "uz"), _names(components, "ru")
    if impact == "major":
        return {"uz": f"{uz}: xizmat ko'rsatishda uzilish", "ru": f"{ru}: перебои в работе"}
    return {"uz": f"{uz}: sekinlashuv kuzatilmoqda", "ru": f"{ru}: замедление работы"}


def _clock(ts: float) -> str:
    return datetime.fromtimestamp(ts, TZ).strftime("%d.%m %H:%M")


def text_detected(components, impact: str) -> dict:
    uz, ru = _names(components, "uz"), _names(components, "ru")
    if impact == "major":
        return {"uz": f"Avtomatik monitoring {uz} javob bermayotganini aniqladi. Sababini aniqlayapmiz.",
                "ru": f"Автоматический мониторинг обнаружил, что {ru} не отвечает. Выясняем причину."}
    return {"uz": f"Avtomatik monitoring {uz} odatdagidan sekin javob berayotganini aniqladi. Kuzatib boryapmiz.",
            "ru": f"Автоматический мониторинг обнаружил, что {ru} отвечает медленнее обычного. Следим за ситуацией."}


def text_also(components) -> dict:
    return {"uz": f"Muammo quyidagilarga ham ta'sir qilmoqda: {_names(components, 'uz')}.",
            "ru": f"Проблема затронула также: {_names(components, 'ru')}."}


def text_gap(start: float, end: float) -> dict:
    return {"uz": f"Server {_clock(start)} dan {_clock(end)} gacha ishlamadi. Monitoring qayta ishga tushganda qayd etildi.",
            "ru": f"Сервер не работал с {_clock(start)} до {_clock(end)}. Зафиксировано при перезапуске мониторинга."}


SERVER_KEY = "_server"  # open_auto key of the incident a monitor gap opens for every project
TEXT_RESOLVED = {"uz": "Xizmat to'liq tiklandi va barqaror ishlamoqda.",
                 "ru": "Работа полностью восстановлена и стабильна."}


# -- the recorder --------------------------------------------------------------

class StatusRecorder:
    def __init__(self, directory: Path, *, log=None, events=None, site: str | None = None):
        self.directory = Path(directory)
        self.site = (site or SITE_URL).rstrip("/")
        self.store = StatusStore(self.directory)
        self.public = self.directory / "public"
        self.public.mkdir(parents=True, exist_ok=True)
        self.log = log
        self.events = events

    def set_session(self, *, started: float, release: str | None) -> None:
        with self.store.transaction() as db:
            self.store.set_meta(db, "session", {"started": started, "release": release})

    def set_facts(self, **facts) -> None:
        """Public infrastructure facts (epoch seconds or None): last_backup, tls_valid_until."""
        with self.store.transaction() as db:
            known = self.store.get_meta(db, "facts", {})
            known.update(facts)
            self.store.set_meta(db, "facts", known)

    def record(self, now: float, observations: dict[str, Observation | None], checks: dict | None = None) -> None:
        """One round. checks: {component id: [{"kind": public probe kind, "state": up|degraded|down|None}]}."""
        store = self.store
        with store.transaction() as db:
            last = store.get_meta(db, "last_ts")
            streaks = store.get_meta(db, "streaks", {})
            window_start = min(last, now - INTERVAL) if last else now - INTERVAL
            windows = store.maintenance_windows(db, window_start, now)
            # The very first sample marks a moment, not a minute: nothing before it was observed.
            weight = 0.0 if last is None else INTERVAL
            gap = None
            if last is not None:
                elapsed = now - last
                if elapsed <= MAX_WEIGHT:
                    weight = max(elapsed, 0.0)
                else:
                    gap = (last, now - INTERVAL)
            if gap:
                self._book_gap(db, gap, windows, streaks, now)

            current = {}
            seen_before = store.get_meta(db, "first_seen")
            for component_id, observation in observations.items():
                if component_id not in BY_ID or observation is None:
                    continue
                state = observation.state
                if state in ("down", "degraded") and any(a <= now < b for a, b in windows.get(component_id, ())):
                    state = "maint"
                # a component's first sample marks a moment: nothing before it was observed (never "100%")
                own = 0.0 if seen_before is not None and component_id not in seen_before else weight
                store.book(db, component_id, now - own, now, state, latency=observation.latency_ms)
                db.execute("INSERT INTO samples (ts, component, state, latency) VALUES (?, ?, ?, ?)",
                           (now, component_id, state, observation.latency_ms))
                current[component_id] = state
                self._streak(streaks, component_id, state, now - own)

            first_seen = store.get_meta(db, "first_seen")
            if first_seen is None:  # databases from before per-component starts: the earliest kept sample
                first_seen = {row[0]: row[1] for row in db.execute(
                    "SELECT component, MIN(ts) FROM samples WHERE ts < ? GROUP BY component", (now,))}
            for component_id in current:  # the moment each component was first observed
                first_seen.setdefault(component_id, now)
            store.set_meta(db, "first_seen", first_seen)
            if checks is not None:
                store.set_meta(db, "check_states", {k: v for k, v in checks.items() if k in BY_ID})
            self._incidents(db, streaks, now)
            checks = store.get_meta(db, "checks_total")
            if checks is None:  # first run of this version: count the samples recorded before it
                checks = db.execute("SELECT COUNT(*) FROM samples WHERE ts < ?", (now,)).fetchone()[0]
            store.set_meta(db, "checks_total", checks + len(current))
            store.set_meta(db, "last_ts", now)
            store.set_meta(db, "streaks", streaks)
            store.set_meta(db, "current", current)
            if store.get_meta(db, "monitoring_since") is None:
                store.set_meta(db, "monitoring_since", now)
            db.execute("DELETE FROM samples WHERE ts < ?", (now - SAMPLE_RETENTION,))
        self.export(now)

    def _book_gap(self, db, gap, windows, streaks, now) -> None:
        start, end = gap
        affected = [c.id for c in COMPONENTS if c.on_gap]
        for component_id in affected:
            self.store.book(db, component_id, start, end, "down", windows.get(component_id, ()))
            streak = streaks.setdefault(component_id, {})
            if not streak.get("bad"):
                streak["bad_since"] = start
            streak.update(bad=max(streak.get("bad", 0), BY_ID[component_id].down_after), worst="down", good=0,
                          good_since=None)
        if end - start + INTERVAL < INCIDENT_GAP:
            return
        unplanned = [c for c in affected
                     if sum(b - a for a, b, inside in _subtract(start, end, windows.get(c, ())) if not inside) > 0]
        if not unplanned:
            for component_id in affected:  # all of it was announced maintenance
                streaks[component_id].update(bad=0, worst=None)
            return
        incident_id = self._open_or_extend(db, unplanned, "major", start, now, key=SERVER_KEY)
        self.store.add_update(db, incident_id, now, "investigating", text_gap(start, end))
        if self.events:
            self.events.add("warn", f"Status page: no observations for {(end - start) / 60:.0f} min; "
                                    "booked as an outage")

    @staticmethod
    def _streak(streaks: dict, component_id: str, state: str, start: float) -> None:
        """start: beginning of the interval this sample stands for (never before monitoring began)."""
        streak = streaks.setdefault(component_id, {})
        if state in ("down", "degraded"):
            if not streak.get("bad"):
                streak["bad_since"] = start
            streak["bad"] = streak.get("bad", 0) + 1
            if SEVERITY[state] > SEVERITY.get(streak.get("worst") or "up", 0):
                streak["worst"] = state
            streak.update(good=0, good_since=None)
        else:  # up, or maintenance: neither opens nor holds an automatic incident
            if not streak.get("good"):
                streak["good_since"] = start
            streak["good"] = streak.get("good", 0) + 1
            streak.update(bad=0, worst=None)

    # One automatic incident per project at a time (plus one for a server-wide monitor gap),
    # so a problem in one project never edits the incident of another.
    def _open_autos(self, db) -> dict:
        value = self.store.get_meta(db, "open_auto")
        if isinstance(value, int):  # stored by the single-incident version
            value = {SERVER_KEY: value}
        return value or {}

    def _open_auto(self, db, key: str):
        autos = self._open_autos(db)
        incident_id = autos.get(key)
        if incident_id is None:
            return None
        row = self.store.incident(db, incident_id)
        if row is None or row["status"] == "resolved":  # resolved by hand in the meantime
            autos.pop(key, None)
            self.store.set_meta(db, "open_auto", autos)
            return None
        return row

    def _open_or_extend(self, db, components, impact: str, started: float, now: float, key: str) -> int:
        row = self._open_auto(db, key)
        if row is None:
            incident_id = self.store.create_incident(db, kind="auto", impact=impact, status="investigating",
                                                     title=auto_title(components, impact), components=components,
                                                     started=started, now=now)
            self.store.add_update(db, incident_id, now, "investigating", text_detected(components, impact))
            autos = self._open_autos(db)
            autos[key] = incident_id
            self.store.set_meta(db, "open_auto", autos)
            if self.events:
                self.events.add("warn", f"Status page: incident #{incident_id} opened ({', '.join(sorted(components))})")
            return incident_id
        known = set(json.loads(row["components"]))
        merged = sorted(known | set(components))
        impact = "major" if "major" in (row["impact"], impact) else "minor"
        if merged != sorted(known) or impact != row["impact"] or started < row["started"]:
            title = auto_title(merged, impact)
            db.execute("UPDATE incidents SET components = ?, impact = ?, title_uz = ?, title_ru = ?, started = ? "
                       "WHERE id = ?", (json.dumps(merged), impact, title["uz"], title["ru"],
                                        min(started, row["started"]), row["id"]))
            new = sorted(set(components) - known)
            if new:
                self.store.add_update(db, row["id"], now, row["status"], text_also(new))
        return row["id"]

    def _incidents(self, db, streaks: dict, now: float) -> None:
        def confirmed(component_id: str, streak: dict) -> bool:
            c = BY_ID.get(component_id)
            if c is None or not streak.get("bad"):
                return False
            return ((streak.get("worst") == "down" and streak["bad"] >= c.down_after)
                    or (streak.get("worst") == "degraded" and streak["bad"] >= c.degraded_after))

        triggered: dict[str, dict] = {}
        for component_id, streak in streaks.items():
            if confirmed(component_id, streak):
                triggered.setdefault(BY_ID[component_id].group, {})[component_id] = streak
        for key, members in triggered.items():
            impact = "major" if any(s.get("worst") == "down" for s in members.values()) else "minor"
            started = min(s.get("bad_since") or now for s in members.values())
            self._open_or_extend(db, list(members), impact, started, now, key=key)
        for key in list(self._open_autos(db)):
            if key in triggered:
                continue
            row = self._open_auto(db, key)
            if row is None:
                continue
            components = [c for c in json.loads(row["components"]) if c in BY_ID]  # retired ones cannot recover
            if all(streaks.get(c, {}).get("good", 0) >= BY_ID[c].recover_after for c in components):
                resolved = max([streaks[c].get("good_since") or now for c in components] or [now])
                db.execute("UPDATE incidents SET status = 'resolved', ended = ? WHERE id = ?", (resolved, row["id"]))
                self.store.add_update(db, row["id"], now, "resolved", TEXT_RESOLVED)
                autos = self._open_autos(db)
                autos.pop(key, None)
                self.store.set_meta(db, "open_auto", autos)
                if self.events:
                    self.events.add("ok", f"Status page: incident #{row['id']} resolved")

    # -- export ------------------------------------------------------------
    def export(self, now: float | None = None) -> dict:
        now = now or time.time()
        with self.store.transaction() as db:
            document = build_document(db, now)
        write_json(self.public / "status.json", document)
        write_text(self.public / "feed.xml", build_feed(document, self.site))
        write_text(self.public / "badge.svg", build_badge(document["overall"]))
        return document


def _iso(ts: float | None) -> str | None:
    return None if ts is None else datetime.fromtimestamp(ts, TZ).isoformat(timespec="seconds")


def _release_time(release: str | None) -> str | None:
    try:
        return datetime.strptime(release, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc).astimezone(TZ) \
            .isoformat(timespec="seconds")
    except (TypeError, ValueError):
        return None


def _uptime(days: list) -> float | None:
    up = sum(d[0] + d[1] for d in days if d)
    down = sum(d[2] for d in days if d)
    return None if up + down <= 0 else round(100.0 * up / (up + down), 3)


def _displayed(component_id: str, observed: str | None, active: list[dict]) -> str:
    """operational | degraded | outage | maintenance | unknown, as the page shows it right now."""
    state = observed
    for incident in active:
        if component_id not in incident["components"]:
            continue
        if incident["kind"] == "maintenance":
            if incident["phase"] == "in_progress":
                return "maintenance"
            continue
        if incident["kind"] == "manual":  # a human said so; never better than what is measured
            claimed = "down" if incident["impact"] == "major" else "degraded"
            if SEVERITY[claimed] > SEVERITY.get(state or "up", 0):
                state = claimed
    return {"up": "operational", "degraded": "degraded", "down": "outage", "maint": "maintenance",
            None: "unknown"}[state]


def _incident_json(db, row, now: float) -> dict:
    updates = [{"at": _iso(u["ts"]), "status": u["status"], "body": {"uz": u["body_uz"], "ru": u["body_ru"] or u["body_uz"]}}
               for u in db.execute("SELECT * FROM incident_updates WHERE incident_id = ? ORDER BY ts DESC, id DESC",
                                   (row["id"],))]
    item = {"id": row["id"], "kind": row["kind"], "impact": row["impact"], "status": row["status"],
            "title": {"uz": row["title_uz"], "ru": row["title_ru"] or row["title_uz"]},
            "components": json.loads(row["components"]), "started": _iso(row["started"]),
            "ended": _iso(row["ended"]), "updates": updates}
    if row["kind"] == "maintenance":
        item["phase"] = ("cancelled" if row["status"] == "cancelled" else
                         "scheduled" if now < row["started"] else
                         "in_progress" if now < row["ended"] else "completed")
    return item


def build_document(db, now: float) -> dict:
    get = StatusStore.get_meta
    today = datetime.fromtimestamp(now, TZ).date()
    days = [(today - timedelta(days=offset)).isoformat() for offset in range(HISTORY_DAYS - 1, -1, -1)]
    table: dict[tuple[str, str], sqlite3.Row] = {
        (row["component"], row["day"]): row
        for row in db.execute("SELECT * FROM daily WHERE day >= ?", (days[0],))}

    rows = db.execute("""SELECT * FROM incidents WHERE (kind != 'maintenance' AND (status != 'resolved' OR ended >= ?))
                         OR (kind = 'maintenance' AND ended >= ? AND started <= ?) ORDER BY started DESC, id DESC""",
                      (now - HISTORY_DAYS * 86400, now - HISTORY_DAYS * 86400, now + 60 * 86400)).fetchall()
    incidents = [_incident_json(db, row, now) for row in rows]
    active = [i for i in incidents if (i["kind"] != "maintenance" and i["status"] != "resolved")
              or (i["kind"] == "maintenance" and i["phase"] == "in_progress")]
    scheduled = [i for i in incidents if i["kind"] == "maintenance" and i["phase"] == "scheduled"]
    history = [i for i in incidents if i not in active and i not in scheduled
               and not (i["kind"] == "maintenance" and i["phase"] == "cancelled")]

    current = get(db, "current", {})
    last_ts = get(db, "last_ts")
    stale = last_ts is None or now - last_ts > STALE_AFTER
    streaks = get(db, "streaks", {})
    monitoring_since = get(db, "monitoring_since")
    first_seen = get(db, "first_seen", {})
    check_states = get(db, "check_states", {})
    recent = _recent(db, now)
    components = []
    for component in COMPONENTS:
        series = []
        latency_sum = latency_n = 0
        for day in days:
            row = table.get((component.id, day))
            if row is None or row["up_s"] + row["degraded_s"] + row["down_s"] + row["maint_s"] <= 0:
                series.append(None)
                continue
            series.append([round(row["up_s"]), round(row["degraded_s"]), round(row["down_s"]), round(row["maint_s"])])
            if day == days[-1]:
                latency_sum, latency_n = row["latency_sum"], row["latency_n"]
        observed = None if stale else current.get(component.id)
        streak = streaks.get(component.id, {})
        since = streak.get("bad_since") if streak.get("bad") else streak.get("good_since")
        if since is not None and monitoring_since is not None:
            since = max(since, monitoring_since)  # streaks stored by monitors before the 2026-11-16 fix can start earlier
        slots, h24, window24 = recent.get(component.id, ([None] * recent["_count"], None, [0, 0, 0, 0]))
        components.append({
            "id": component.id, "group": component.group, "name": component.name,
            "description": component.description, "status": _displayed(component.id, observed, active),
            "since": None if observed is None else _iso(since),
            "uptime": {"d90": _uptime(series), "d30": _uptime(series[-30:]), "d7": _uptime(series[-7:]), "h24": h24},
            "latency_today_ms": round(latency_sum / latency_n) if latency_n else None,
            "days": series,
            "recent": slots,
            "window24": window24,
            "probe": component.probe,
            "checks": _public_checks(component, None if stale else check_states.get(component.id)),
            "icon": component.icon,
            "kind": component.kind,
            "criticality": component.criticality,
            "used_by": list(component.used_by),
            "monitoring_since": _iso(first_seen.get(component.id)),
            "in_overall": component.in_overall,
        })

    overall = _overall(components)
    session = get(db, "session", {})
    facts = get(db, "facts", {})
    return {
        "schema": SCHEMA_VERSION,
        "generated_at": _iso(now),
        "last_check_at": _iso(last_ts),
        "interval_s": int(INTERVAL),
        "stale_after_s": int(STALE_AFTER),
        "timezone": "Asia/Tashkent",
        "monitoring_since": _iso(get(db, "monitoring_since")),
        "running_since": _iso(session.get("started")),
        "last_deploy_at": _release_time(session.get("release")),
        "overall": overall,
        "days": days,
        "site": {"name": BRAND, "url": SITE_URL, "home": SITE.get("home")},
        "groups": [{"id": g.id, "name": g.name, "description": g.description, "url": g.url, "kind": g.kind}
                   for g in GROUPS],
        "planned": [{"id": c.id, "group": c.group, "name": c.name, "description": c.description, "kind": c.kind}
                    for c in PLANNED],
        "components": components,
        "latency": _latency(db, now, days, table),
        "incidents": {"active": active, "scheduled": scheduled, "history": history},
        "checks_total": get(db, "checks_total", 0),
        "recent": {"start": _iso(recent["_start"]), "bucket_s": LATENCY_BUCKET},
        "infrastructure": {
            "last_backup_at": _iso(facts.get("last_backup")),
            "tls_valid_until": _iso(facts.get("tls_valid_until")),
            "slow_ms": int(SLOW_MS),
            "down_after": DOWN_AFTER, "degraded_after": DEGRADED_AFTER, "recover_after": RECOVER_AFTER,
        },
    }


def _public_checks(component: Component, states: list | None) -> list[dict]:
    """What the page may say about how a component is checked: the generic kind and its last result."""
    states = states if isinstance(states, list) and len(states) == len(component.checks) else [None] * len(component.checks)
    return [{"kind": kind, "state": (state or {}).get("state") if isinstance(state, dict) else None}
            for kind, state in zip(component.probes, states)]


def _overall(components: list[dict]) -> str:
    counted = [c for c in components if BY_ID[c["id"]].in_overall]
    statuses = [c["status"] for c in counted]
    if all(s == "unknown" for s in statuses):
        return "unknown"
    core = [c["status"] for c in counted if BY_ID[c["id"]].core]
    if core and all(s == "outage" for s in core):
        return "major_outage"
    if "outage" in statuses:
        return "partial_outage"
    if "degraded" in statuses:
        return "degraded"
    if "maintenance" in statuses:
        return "maintenance"
    if "unknown" in statuses:  # one unconfirmed service is enough to withhold "all operational"
        return "unknown"
    return "operational"


def _window(now: float) -> tuple[float, int]:
    """Start of the last 24 h in whole LATENCY_BUCKET slots (the current one included), and the slot count."""
    end = now - (now % LATENCY_BUCKET) + LATENCY_BUCKET
    return end - RECENT_HOURS * 3600, int(RECENT_HOURS * 3600 // LATENCY_BUCKET)


def _recent(db, now: float) -> dict:
    """Per component over the last 24 h: worst observed state per 15-minute slot, the seconds
    booked as [up, degraded, down, maint] and the uptime from them. Each sample stands for the
    time since the previous one, as in record(); time without samples is not counted at all
    (the page shows it as "no data"), even where record() booked a monitor gap as down."""
    start, count = _window(now)
    window_start = now - RECENT_HOURS * 3600
    slots: dict[str, list] = {c.id: [None] * count for c in COMPONENTS}
    seconds: dict[str, list[float]] = {c.id: [0.0, 0.0, 0.0, 0.0] for c in COMPONENTS}
    previous: dict[str, float] = {}
    rows = db.execute("SELECT ts, component, state FROM samples WHERE ts > ? ORDER BY ts",
                      (window_start - MAX_WEIGHT,))
    for row in rows:
        component, state, ts = row["component"], row["state"], row["ts"]
        if component not in slots or state not in STATE_CODE:
            continue
        before = previous.get(component)
        previous[component] = ts
        if ts <= start and ts <= window_start:
            continue  # only there to know the interval of the next sample
        if ts > start:
            index = min(count - 1, int((ts - start) // LATENCY_BUCKET))
            known = slots[component][index]
            if known is None or SEVERITY[state] > SEVERITY[known]:
                slots[component][index] = state
        weight = (ts - before) if before is not None and ts - before <= MAX_WEIGHT else (0.0 if before is None else INTERVAL)
        weight = max(0.0, min(weight, ts - window_start))
        seconds[component][STATES.index(state)] += weight
    result: dict = {"_start": start, "_count": count}
    for component, states in slots.items():
        up, slow, down, maint = seconds[component]
        uptime = None if up + slow + down <= 0 else round(100.0 * (up + slow) / (up + slow + down), 3)
        result[component] = (states, uptime, [round(up), round(slow), round(down), round(maint)])
    return result


def _latency(db, now: float, days: list[str] | None = None, table: dict | None = None) -> dict:
    """Public response time over the last 24 h per 15 minutes (median and p95), 24 h
    percentiles, and the daily average over the page's 90 days."""
    start, count = _window(now)
    measured = [c.id for c in COMPONENTS if c.domain]
    buckets: dict[str, dict[int, list[float]]] = {c: {} for c in measured}
    for row in db.execute("SELECT ts, component, latency FROM samples WHERE ts > ? AND latency IS NOT NULL",
                          (start,)):
        if row["component"] in buckets:
            index = min(count - 1, int((row["ts"] - start) // LATENCY_BUCKET))
            buckets[row["component"]].setdefault(index, []).append(row["latency"])
    series = {component: [round(statistics.median(values)) if (values := points.get(i)) else None
                          for i in range(count)]
              for component, points in buckets.items()}
    p95 = {component: [round(percentile(values, 0.95))
                       if (values := points.get(i)) and len(values) >= MIN_BUCKET_SAMPLES else None
                       for i in range(count)]
           for component, points in buckets.items()}
    stats = {}
    for component, points in buckets.items():
        values = [v for chunk in points.values() for v in chunk]  # raw samples, never slot medians
        enough = len(values) >= MIN_STATS_SAMPLES
        stats[component] = {
            "n": len(values),
            "p50": round(percentile(values, 0.5)) if enough else None,
            "p95": round(percentile(values, 0.95)) if enough else None,
            "p99": round(percentile(values, 0.99)) if enough else None,
            "min": round(min(values)) if values else None}
    daily = {}
    for component in measured:
        values = []
        for day in days or []:
            row = (table or {}).get((component, day))
            values.append(round(row["latency_sum"] / row["latency_n"]) if row is not None and row["latency_n"] else None)
        daily[component] = values
    return {"start": _iso(start), "bucket_s": LATENCY_BUCKET, "series": series, "p95": p95,
            "stats": stats, "daily": daily, "source": "server_local",
            "min_samples": MIN_STATS_SAMPLES, "min_bucket_samples": MIN_BUCKET_SAMPLES}


# -- feed and badge -------------------------------------------------------------

FEED_STATUS = {
    "investigating": "Tekshirilmoqda", "identified": "Sabab aniqlandi", "monitoring": "Kuzatuvda",
    "resolved": "Hal qilindi", "scheduled": "Rejalashtirilgan", "completed": "Yakunlandi", "cancelled": "Bekor qilindi",
}


def _feed_text(incident: dict) -> str:
    lines = []
    for update in incident["updates"]:
        when = datetime.fromisoformat(update["at"]).strftime("%d.%m.%Y %H:%M")
        label = FEED_STATUS.get(update["status"], update["status"])
        body = update["body"]["uz"]
        lines.append(f"{when} — {label}. {body}".strip())
        if update["body"].get("ru") and update["body"]["ru"] != body:
            lines.append(f"    {update['body']['ru']}")
    return "\n".join(lines)


def build_feed(document: dict, site: str | None = None) -> str:
    """Atom feed of incidents and planned maintenance, newest first. Plain text content only."""
    site = site or SITE_URL
    incidents = [*document["incidents"]["active"], *document["incidents"]["scheduled"], *document["incidents"]["history"]]
    incidents.sort(key=lambda i: max([i["started"], *[u["at"] for u in i["updates"]]]), reverse=True)
    incidents = incidents[:FEED_ENTRIES]
    updated = document["generated_at"]
    entries = []
    for incident in incidents:
        touched = max([incident["started"], *[u["at"] for u in incident["updates"]]])
        title = incident["title"]["uz"]
        if incident["kind"] == "maintenance":
            title = f"Texnik ishlar: {title}"
        entries.append(
            "  <entry>\n"
            f"    <id>{xml_escape(site)}/#incident-{int(incident['id'])}</id>\n"
            f"    <title>{xml_escape(title)}</title>\n"
            f"    <link rel=\"alternate\" type=\"text/html\" href=\"{xml_escape(site)}/#incident-{int(incident['id'])}\"/>\n"
            f"    <published>{xml_escape(incident['started'])}</published>\n"
            f"    <updated>{xml_escape(touched)}</updated>\n"
            f"    <content type=\"text\">{xml_escape(_feed_text(incident))}</content>\n"
            "  </entry>\n")
    return ('<?xml version="1.0" encoding="utf-8"?>\n'
            '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="uz">\n'
            f"  <title>{xml_escape(BRAND)} — tizim holati</title>\n"
            "  <subtitle>Hodisalar va rejalashtirilgan texnik ishlar</subtitle>\n"
            f"  <id>{xml_escape(site)}/</id>\n"
            f"  <link rel=\"alternate\" type=\"text/html\" href=\"{xml_escape(site)}/\"/>\n"
            f"  <link rel=\"self\" type=\"application/atom+xml\" href=\"{xml_escape(site)}/feed.xml\"/>\n"
            f"  <updated>{xml_escape(updated)}</updated>\n"
            f"  <author><name>{xml_escape(BRAND)}</name></author>\n"
            + "".join(entries) + "</feed>\n")


BADGE = {
    "operational": ("ishlamoqda", "#16a34a"), "degraded": ("sekinlashgan", "#d97706"),
    "partial_outage": ("qisman uzilish", "#ea580c"), "major_outage": ("uzilish", "#dc2626"),
    "maintenance": ("texnik ishlar", "#2563eb"), "unknown": ("ma'lumot yo'q", "#64748b"),
}


def build_badge(overall: str, label: str | None = None) -> str:
    """Shields-style SVG badge; widths from a fixed per-character estimate (Verdana 11 px)."""
    label = label or BRAND
    message, colour = BADGE.get(overall, BADGE["unknown"])
    left = round(len(label) * 6.6 + 14)
    right = round(len(message) * 6.6 + 14)
    width = left + right
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="20" role="img" '
            f'aria-label="{xml_escape(label)}: {xml_escape(message)}">'
            f"<title>{xml_escape(label)}: {xml_escape(message)}</title>"
            '<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/>'
            '<stop offset="1" stop-opacity=".1"/></linearGradient>'
            f'<clipPath id="r"><rect width="{width}" height="20" rx="3" fill="#fff"/></clipPath>'
            f'<g clip-path="url(#r)"><rect width="{left}" height="20" fill="#1e293b"/>'
            f'<rect x="{left}" width="{right}" height="20" fill="{colour}"/>'
            f'<rect width="{width}" height="20" fill="url(#s)"/></g>'
            '<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">'
            f'<text x="{left / 2:.1f}" y="14">{xml_escape(label)}</text>'
            f'<text x="{left + right / 2:.1f}" y="14">{xml_escape(message)}</text></g></svg>\n')


def write_json(path: Path, document: dict) -> None:
    write_text(path, json.dumps(document, ensure_ascii=False, separators=(",", ":")))


def write_text(path: Path, text: str) -> None:
    """Atomic replace; retry briefly instead of ever leaving a half-written file."""
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(text, encoding="utf-8")
    for attempt in range(20):
        try:
            os.replace(temporary, path)
            return
        except PermissionError:
            time.sleep(0.05 * (attempt + 1))
    raise PermissionError(f"could not replace {path}")


# -- the statuspage command ------------------------------------------------------

def status_dir(root: Path) -> Path:
    """root is the data directory, /var/lib/nyrosoft-status on the server."""
    return Path(root) / "status"


def parse_local(value: str) -> float:
    """'2026-11-08 02:00' in Tashkent time -> epoch seconds."""
    for pattern in ("%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M", "%d.%m.%Y %H:%M"):
        try:
            return datetime.strptime(value, pattern).replace(tzinfo=TZ).timestamp()
        except ValueError:
            continue
    raise ValueError(f"time '{value}' is not YYYY-MM-DD HH:MM (Tashkent time)")


def parse_components(value: str) -> list[str]:
    components = [part.strip() for part in value.split(",") if part.strip()]
    unknown = [c for c in components if c not in BY_ID]
    if unknown or not components:
        raise ValueError(f"unknown component(s) {', '.join(unknown) or '(none)'}; choose from: {', '.join(BY_ID)}")
    return components


def command(root: Path, args, out=print) -> int:
    """nyrosoft-status show|incident|maintenance (see monitor.py). Exit 0 on success, 2 on bad input."""
    recorder = StatusRecorder(status_dir(root))
    store = recorder.store
    now = time.time()
    try:
        action = args.statuspage_action
        if action == "incident":
            if args.incident_action == "open":
                components = parse_components(args.components)
                with store.transaction() as db:
                    incident_id = store.create_incident(
                        db, kind="manual", impact=args.impact, status=args.status,
                        title={"uz": args.title, "ru": args.title_ru or ""}, components=components, started=now, now=now)
                    store.add_update(db, incident_id, now, args.status,
                                     {"uz": args.message, "ru": args.message_ru or ""})
                out(f"Incident #{incident_id} opened.")
            else:  # update
                if args.status not in INCIDENT_STATUSES:
                    raise ValueError(f"status must be one of {', '.join(INCIDENT_STATUSES)}")
                with store.transaction() as db:
                    row = store.incident(db, args.id)
                    if row is None or row["kind"] == "maintenance":
                        raise ValueError(f"no incident #{args.id} (maintenance uses 'statuspage maintenance')")
                    ended = now if args.status == "resolved" else None
                    db.execute("UPDATE incidents SET status = ?, ended = ? WHERE id = ?", (args.status, ended, args.id))
                    store.add_update(db, args.id, now, args.status, {"uz": args.message, "ru": args.message_ru or ""})
                    if args.status == "resolved":
                        autos = recorder._open_autos(db)
                        store.set_meta(db, "open_auto", {k: v for k, v in autos.items() if v != args.id})
                out(f"Incident #{args.id}: {args.status}.")
        elif action == "maintenance":
            if args.maintenance_action == "add":
                start, end = parse_local(args.start), parse_local(args.end)
                if end <= start:
                    raise ValueError("--end must be after --start")
                components = parse_components(args.components)
                with store.transaction() as db:
                    incident_id = store.create_incident(
                        db, kind="maintenance", impact="maintenance", status="scheduled",
                        title={"uz": args.title, "ru": args.title_ru or ""}, components=components,
                        started=start, ended=end, now=now)
                    if args.message:
                        store.add_update(db, incident_id, now, "scheduled",
                                         {"uz": args.message, "ru": args.message_ru or ""})
                out(f"Maintenance #{incident_id} scheduled for {_clock(start)}–{_clock(end)} (Tashkent).")
            else:  # cancel | finish
                with store.transaction() as db:
                    row = store.incident(db, args.id)
                    if row is None or row["kind"] != "maintenance":
                        raise ValueError(f"no maintenance #{args.id}")
                    if args.maintenance_action == "cancel":
                        db.execute("UPDATE incidents SET status = 'cancelled' WHERE id = ?", (args.id,))
                        store.add_update(db, args.id, now, "cancelled",
                                         {"uz": "Rejalashtirilgan ishlar bekor qilindi.",
                                          "ru": "Запланированные работы отменены."})
                    else:
                        db.execute("UPDATE incidents SET ended = ? WHERE id = ?", (max(now, row["started"]), args.id))
                        store.add_update(db, args.id, now, "completed",
                                         {"uz": "Texnik ishlar yakunlandi.", "ru": "Технические работы завершены."})
                out(f"Maintenance #{args.id}: {args.maintenance_action}ed.")
    except ValueError as exc:
        out(f"✗ {exc}")
        return 2
    _print_summary(recorder.export(now), out)  # every action re-exports, so the page shows it at once
    return 0


def _print_summary(document: dict, out) -> None:
    out(f"Overall: {document['overall']}  ·  last check {document['last_check_at'] or 'never'}  ·  "
        f"monitoring since {document['monitoring_since'] or '—'}")
    for component in document["components"]:
        uptime = component["uptime"]["d90"]
        out(f"  {component['id']:<24} {component['status']:<12} 90d {'—' if uptime is None else f'{uptime:.3f}%'}")
    for label in ("active", "scheduled"):
        for incident in document["incidents"][label]:
            out(f"  [{label}] #{incident['id']} {incident['kind']}/{incident['impact']} {incident['status']}: "
                f"{incident['title']['uz']}")
