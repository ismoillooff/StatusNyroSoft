#!/usr/bin/env python3
"""End-to-end self-test with real probes and a real recorder, isolated from production.

    sudo python3 monitor/selftest.py

Uses its own registry and data folder in a temporary directory, transient systemd units
(systemd-run, removed at the end) and an HTTP server on an ephemeral loopback port. The
live monitor, projects.json and every running service are untouched.

Scenarios: an HTTP service up, then down; a bot whose process runs while its heartbeat goes
stale; a scheduled job whose last run failed; a portless bot added through the registry CLI;
a broken registry change refused; planned maintenance booked as maintenance.
"""
from __future__ import annotations

import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from argparse import Namespace
from pathlib import Path

HERE = Path(__file__).resolve().parent
TMP = Path(tempfile.mkdtemp(prefix="nyrosoft-selftest-"))
REGISTRY = TMP / "projects.json"
os.environ["NYROSOFT_STATUS_REGISTRY"] = str(REGISTRY)
sys.path.insert(0, str(HERE))

UNITS = ["nyrosoft-selftest-bot.service", "nyrosoft-selftest-job.service", "nyrosoft-selftest-job.timer"]
results: list[tuple[bool, str]] = []


def ok(condition: bool, text: str) -> None:
    results.append((bool(condition), text))
    print(f"{'✓' if condition else '✗'} {text}", flush=True)


def sh(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True)


def component(cid, kind, checks, **extra):
    return {"id": cid, "kind": kind, "name": {"uz": cid, "ru": cid}, "description": {"uz": cid, "ru": cid},
            "checks": checks, **extra}


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'<div id="root"></div>')

    def log_message(self, *args):
        pass


def main() -> int:
    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    beat = TMP / "bot-heartbeat.json"
    beat.write_text(json.dumps({"ts": time.time()}))
    sh("systemd-run", "--unit", UNITS[0], "--quiet", "sleep", "600")
    # a job that fails, fired once by a transient timer
    sh("systemd-run", "--unit", "nyrosoft-selftest-job", "--quiet", "--on-active=1s", "--timer-property=AccuracySec=1s",
       "/bin/false")
    time.sleep(3)

    REGISTRY.write_text(json.dumps({"site": {"name": "Selftest", "url": "https://status.nyrosoft.uz"}, "projects": [{
        "id": "selftest", "name": {"uz": "Selftest", "ru": "Selftest"}, "description": {"uz": "t", "ru": "t"},
        "components": [
            component("st-web", "web", [{"type": "http", "url": f"http://127.0.0.1:{port}/", "contains": '<div id="root"', "timeout_s": 3}]),
            component("st-bot", "bot", [{"type": "systemd", "unit": UNITS[0]},
                                        {"type": "heartbeat", "path": str(beat), "max_age_s": 600}],
                      confirm={"down_after": 2}),
            component("st-job", "scheduled", [{"type": "timer", "timer": UNITS[2], "service": UNITS[1], "max_age_s": 3600}]),
        ]}]}), encoding="utf-8")

    import probes
    import registry as reg
    import statuspage as sp
    import monitor

    sp.configure(REGISTRY)
    runner = probes.Runner()
    recorder = sp.StatusRecorder(sp.status_dir(TMP / "data"))
    clock = [time.time()]

    def round_(n=1):
        for _ in range(n):
            clock[0] += 60
            observations, states, facts = runner.observe(clock[0])
            recorder.record(clock[0], observations, states)
        return {c["id"]: c for c in recorder.export(clock[0])["components"]}

    rows = round_(3)
    ok(rows["st-web"]["status"] == "operational", "HTTP service answering with its marker → operational")
    ok(rows["st-bot"]["status"] == "operational", "bot process running, heartbeat fresh → operational")
    ok(rows["st-job"]["status"] == "outage", "scheduled job whose last run failed → outage (not 'waiting')")

    server.shutdown()
    server.server_close()
    rows = round_(2)
    ok(rows["st-web"]["status"] == "outage", "HTTP service stopped → outage")

    beat.write_text(json.dumps({"ts": time.time() - 3600}))
    rows = round_(2)
    active = sh("systemctl", "is-active", UNITS[0]).stdout.strip()
    ok(active == "active" and rows["st-bot"]["status"] == "outage",
       f"bot process still {active}, heartbeat stale → outage")
    ok([c["state"] for c in rows["st-bot"]["checks"]] == ["up", "down"], "details show which check failed (process ok, heartbeat not)")
    document = recorder.export(clock[0])
    ok(any(set(i["components"]) >= {"st-bot"} for i in document["incidents"]["active"]),
       "confirmed failures opened an automatic incident")

    def cli(*argv):
        lines = []
        code = reg.command(monitor.parser().parse_args(["registry", *argv]), REGISTRY, lines.append)
        return code, lines

    manifest = TMP / "manifest.json"
    manifest.write_text(json.dumps({"id": "lonebot", "kind": "standalone", "name": {"uz": "Lone bot", "ru": "Lone bot"},
                                    "description": {"uz": "portsiz", "ru": "без порта"},
                                    "components": [component("lone-bot", "bot", [{"type": "systemd", "unit": UNITS[0]}])]}))
    code, _ = cli("apply", str(manifest))
    again, lines = cli("apply", str(manifest))
    sp.configure(REGISTRY)
    rows = round_(1)
    ok(code == 0 and again == 0 and lines[-1] == "✓ nothing to change.", "registry apply adds a project once (idempotent)")
    ok(rows.get("lone-bot", {}).get("status") == "operational", "portless bot from the new project is monitored")
    ok(rows["lone-bot"]["monitoring_since"] is not None and rows["lone-bot"]["days"][-1] is None,
       "the new component books no time before its first sample")

    before = REGISTRY.read_text()
    code, lines = cli("add-service", "--project", "lonebot", "--id", "x", "--kind", "bot", "--name-uz", "x", "--name-ru", "x",
                      "--desc-uz", "x", "--desc-ru", "x", "--check", '{"type": "heartbeat", "path": "/x"}')
    ok(code == 2 and REGISTRY.read_text() == before, f"broken change refused, live registry untouched ({lines[0].strip()})")

    start = time.strftime("%Y-%m-%d %H:%M", time.gmtime(clock[0] + 5 * 3600))
    end = time.strftime("%Y-%m-%d %H:%M", time.gmtime(clock[0] + 5 * 3600 + 3600))
    sp.command(TMP / "data", Namespace(statuspage_action="maintenance", maintenance_action="add", start=start, end=end,
                                       components="st-web", title="Selftest", title_ru=None, message=None, message_ru=None),
               out=lambda *_: None)
    rows = round_(2)
    ok(rows["st-web"]["status"] == "maintenance", "outage inside announced maintenance → maintenance, not downtime")
    public = json.dumps(recorder.export(clock[0]))
    ok(str(port) not in public and str(beat) not in public and UNITS[0] not in public,
       "status.json carries no port, path or unit name")
    return 0 if all(r for r, _ in results) else 1


if __name__ == "__main__":
    try:
        code = main()
    finally:
        for unit in UNITS:
            sh("systemctl", "stop", unit)
            sh("systemctl", "reset-failed", unit)
        subprocess.run(["rm", "-rf", str(TMP)])
    print(f"\n{sum(r for r, _ in results)}/{len(results)} passed; transient units and {TMP} removed.")
    sys.exit(code)
