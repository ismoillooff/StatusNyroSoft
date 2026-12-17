#!/usr/bin/env python3
"""Synthetic status.json files for the page tests (never production data).

    python3 monitor/make_fixtures.py web/tests/fixtures

Uses monitor/testdata/registry.json (synthetic components), never projects.json.

Each scenario runs the real StatusRecorder in a temporary folder with fixed times,
so the files are reproducible. `index.json` lists every scenario with the moment
("now") the page should be rendered at.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
from argparse import Namespace
from datetime import datetime
from pathlib import Path
from unittest import mock

os.environ["NYROSOFT_STATUS_REGISTRY"] = str(Path(__file__).resolve().parent / "testdata" / "registry.json")
sys.path.insert(0, str(Path(__file__).resolve().parent))

import statuspage as sp  # noqa: E402
from statuspage import Observation, StatusRecorder  # noqa: E402

T0 = datetime(2026, 11, 16, 9, 0, tzinfo=sp.TZ).timestamp()
MIN = sp.INTERVAL
UP = {c.id: Observation("up", 90.0 + 7 * (i % 3) if c.domain else None) for i, c in enumerate(sp.COMPONENTS)}


def states(**changes) -> dict:
    observations = dict(UP)
    for component_id, state in changes.items():
        observations[component_id] = None if state is None else Observation(
            state, (3500.0 if state == "degraded" else 120.0) if sp.BY_ID[component_id].domain and state != "down" else None)
    return observations


def run(recorder, start: float, minutes: int, observations: dict, jitter: bool = True) -> float:
    ts = start
    for minute in range(minutes):
        current = dict(observations)
        if jitter:
            for key, value in current.items():
                if value is not None and value.latency_ms is not None:
                    current[key] = Observation(value.state, value.latency_ms + (minute * 37) % 60)
        recorder.record(ts, current)
        ts += MIN
    return ts


def history(recorder, days: int, now: float) -> None:
    """Fill `days` past days of booked time directly (fast), as a long-running monitor would."""
    with recorder.store.transaction() as db:
        start = now - days * 86400
        for day in range(days):
            a = start + day * 86400
            for component in sp.COMPONENTS:
                down = 1800 if (day == days - 5 and component.id in ("api", "centers")) else 0
                slow = 600 if (day == days - 12 and component.id == "app") else 0
                maint = 3600 if (day == days - 20 and component.id in ("api", "database")) else 0
                sp.StatusStore.book(db, component.id, a, a + 86400 - down - slow - maint, "up", latency=95.0 + day % 7)
                if down:
                    sp.StatusStore.book(db, component.id, a + 86400 - down, a + 86400, "down")
                if slow:
                    sp.StatusStore.book(db, component.id, a + 86400 - slow, a + 86400, "degraded")
                if maint:
                    sp.StatusStore.book(db, component.id, a, a + maint, "maint")
        sp.StatusStore.set_meta(db, "monitoring_since", start)
        sp.StatusStore.set_meta(db, "last_ts", now - MIN)
        incident = sp.StatusStore.create_incident(
            db, kind="auto", impact="major", status="resolved", title=sp.auto_title(["api", "centers"], "major"),
            components=["api", "centers"], started=start + (days - 4) * 86400 - 1800, ended=start + (days - 4) * 86400, now=now)
        sp.StatusStore.add_update(db, incident, start + (days - 4) * 86400 - 1740, "investigating",
                                  sp.text_detected(["api", "centers"], "major"))
        sp.StatusStore.add_update(db, incident, start + (days - 4) * 86400, "resolved", sp.TEXT_RESOLVED)
        slow_incident = sp.StatusStore.create_incident(
            db, kind="auto", impact="minor", status="resolved", title=sp.auto_title(["app"], "minor"), components=["app"],
            started=start + (days - 11) * 86400 - 600, ended=start + (days - 11) * 86400, now=now)
        sp.StatusStore.add_update(db, slow_incident, start + (days - 11) * 86400, "resolved", sp.TEXT_RESOLVED)
        window = sp.StatusStore.create_incident(
            db, kind="maintenance", impact="maintenance", status="scheduled",
            title={"uz": "Ma'lumotlar bazasi yangilanishi", "ru": "Обновление базы данных"}, components=["api", "database"],
            started=start + (days - 20) * 86400 - 86400, ended=start + (days - 20) * 86400 - 86400 + 3600, now=now)
        sp.StatusStore.add_update(db, window, start + (days - 20) * 86400 - 86400 + 3600, "completed",
                                  {"uz": "Texnik ishlar yakunlandi.", "ru": "Технические работы завершены."})


def scenario(name: str, build) -> tuple[str, dict]:
    with tempfile.TemporaryDirectory() as folder:
        recorder = StatusRecorder(sp.status_dir(Path(folder)), site="https://status.example.uz")
        recorder.set_facts(last_backup=T0 - 6 * 3600, tls_valid_until=T0 + 47 * 86400)
        now = build(recorder)
        recorder.set_session(started=T0 - 3 * 86400, release="20261116T030000Z")
        document = recorder.export(now)
    return name, {"now": sp._iso(now), "document": document}


def build_all() -> dict:
    scenarios = {}

    def empty(r):  # the monitor has started but recorded nothing yet
        return T0

    def new_monitoring(r):
        return run(r, T0, 6, UP) - MIN

    def normal(r):
        history(r, 30, T0)
        return run(r, T0, 120, UP) - MIN

    def degraded(r):
        history(r, 30, T0)
        ts = run(r, T0, 60, UP)
        return run(r, ts, 7, states(api="degraded")) - MIN

    def outage(r):
        history(r, 30, T0)
        ts = run(r, T0, 60, UP)
        return run(r, ts, 4, states(api="down", centers="down")) - MIN

    def major(r):
        ts = run(r, T0, 30, UP)
        return run(r, ts, 4, states(website="down", centers="down", app="down", api="down")) - MIN

    def partial_unknown(r):
        history(r, 30, T0)
        return run(r, T0, 30, states(bot=None)) - MIN

    def maintenance(r):
        history(r, 30, T0)
        ts = run(r, T0, 30, UP)
        with mock.patch.object(sp.time, "time", return_value=ts):  # the CLI reads the clock; keep fixtures reproducible
            sp.command(Path(r.directory).parent, Namespace(
                statuspage_action="maintenance", maintenance_action="add",
                start=datetime.fromtimestamp(ts - 600, sp.TZ).strftime("%Y-%m-%d %H:%M"),
                end=datetime.fromtimestamp(ts + 3600, sp.TZ).strftime("%Y-%m-%d %H:%M"),
                components="api,database", title="Server yangilanishi", title_ru="Обновление сервера",
                message="API qisqa vaqt javob bermasligi mumkin.", message_ru="API может кратковременно не отвечать."),
                out=lambda *_: None)
        with mock.patch.object(sp.time, "time", return_value=ts):  # the CLI reads the clock; keep fixtures reproducible
            sp.command(Path(r.directory).parent, Namespace(
                statuspage_action="maintenance", maintenance_action="add",
                start=datetime.fromtimestamp(ts + 2 * 86400, sp.TZ).strftime("%Y-%m-%d %H:%M"),
                end=datetime.fromtimestamp(ts + 2 * 86400 + 7200, sp.TZ).strftime("%Y-%m-%d %H:%M"),
                components="website,centers,app,api", title="Rejalashtirilgan yangilanish", title_ru="Плановое обновление",
                message=None, message_ru=None), out=lambda *_: None)
        return run(r, ts, 5, states(api="down")) - MIN

    def stale(r):
        history(r, 30, T0)
        ts = run(r, T0, 30, UP)
        return ts + 20 * MIN  # exported later, no new probe

    def xss(r):
        ts = run(r, T0, 10, UP)
        with mock.patch.object(sp.time, "time", return_value=ts):  # the CLI reads the clock; keep fixtures reproducible
            sp.command(Path(r.directory).parent, Namespace(
                statuspage_action="incident", incident_action="open", components="api", impact="major",
                status="identified", title='<img src=x onerror="alert(1)"> API & "kirish"', title_ru=None,
                message="<script>alert('x')</script> Sabab: <b>disk</b> to'lgan.", message_ru="<i>Причина</i>"),
                out=lambda *_: None)
        return run(r, ts, 3, states(api="down")) - MIN

    for name, build in (("empty", empty), ("new_monitoring", new_monitoring), ("normal", normal),
                        ("degraded", degraded), ("outage", outage), ("major", major),
                        ("partial_unknown", partial_unknown), ("maintenance", maintenance),
                        ("stale", stale), ("xss", xss)):
        key, value = scenario(name, build)
        scenarios[key] = value
    return scenarios


def main(argv: list[str]) -> int:
    out = Path(argv[0] if argv else "StatusEduTester.uz/tests/fixtures")
    out.mkdir(parents=True, exist_ok=True)
    scenarios = build_all()
    for name, value in scenarios.items():
        (out / f"{name}.json").write_text(json.dumps(value["document"], ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (out / "index.json").write_text(json.dumps({name: value["now"] for name, value in scenarios.items()}, indent=1),
                                    encoding="utf-8")
    print(f"{len(scenarios)} scenarios -> {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
