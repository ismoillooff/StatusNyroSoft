"""status.nyrosoft.uz data: booking, automatic incidents, gaps, maintenance, export, probes, registry.

    python3 -m unittest discover -s monitor -p 'test_*.py'

Runs against testdata/registry.json (synthetic, the original EduTester component ids),
never against the real projects.json.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import time
import unittest
from argparse import Namespace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

os.environ["NYROSOFT_STATUS_REGISTRY"] = str(Path(__file__).resolve().parent / "testdata" / "registry.json")
sys.path.insert(0, str(Path(__file__).resolve().parent))

import monitor  # noqa: E402
import probes  # noqa: E402
import registry as reg  # noqa: E402
import statuspage as sp  # noqa: E402
from statuspage import Observation, StatusRecorder  # noqa: E402

T0 = datetime(2026, 11, 7, 12, 0, tzinfo=sp.TZ).timestamp()
ALL_UP = {c.id: Observation("up", 120.0 if c.domain else None) for c in sp.COMPONENTS}


def with_states(**states) -> dict:
    observations = dict(ALL_UP)
    for component_id, state in states.items():
        observations[component_id] = None if state is None else Observation(state, 150.0 if state != "down" else None)
    return observations


class Base(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.recorder = StatusRecorder(sp.status_dir(self.root))

    def run_minutes(self, start: float, minutes: int, observations: dict) -> float:
        ts = start
        for _ in range(minutes):
            self.recorder.record(ts, observations)
            ts += sp.INTERVAL
        return ts

    def document(self, now: float) -> dict:
        return self.recorder.export(now)

    def day(self, document, component_id, index=-1):
        return next(c for c in document["components"] if c["id"] == component_id)["days"][index]

    def component(self, document, component_id):
        return next(c for c in document["components"] if c["id"] == component_id)


class Booking(Base):
    def test_split_at_tashkent_midnight(self):
        midnight = datetime(2026, 11, 8, 0, 0, tzinfo=sp.TZ).timestamp()
        pieces = list(sp.day_segments(midnight - 90, midnight + 30))
        self.assertEqual([(d, round(b - a)) for d, a, b in pieces], [("2026-11-07", 90), ("2026-11-08", 30)])

    def test_maintenance_overlap_is_not_downtime(self):
        with self.recorder.store.transaction() as db:
            sp.StatusStore.book(db, "api", T0, T0 + 600, "down", [(T0 + 100, T0 + 400)])
            row = db.execute("SELECT down_s, maint_s FROM daily WHERE component = 'api'").fetchone()
        self.assertEqual((row["down_s"], row["maint_s"]), (300, 300))

    def test_healthy_minutes_give_full_uptime_and_a_file(self):
        end = self.run_minutes(T0, 10, ALL_UP)
        document = json.loads((self.root / "status/public/status.json").read_text(encoding="utf-8"))
        self.assertEqual(document["overall"], "operational")
        self.assertEqual(self.component(document, "api")["uptime"]["d90"], 100.0)
        self.assertEqual(self.component(document, "api")["latency_today_ms"], 120)
        self.assertEqual(len(document["days"]), 90)
        self.assertIsNone(self.day(document, "api", 0))  # before monitoring began: no data, not "up"
        self.assertEqual(self.day(self.document(end), "api")[0], 9 * 60)  # the first sample books no time

    def test_nothing_internal_leaks(self):
        self.run_minutes(T0, 3, ALL_UP)
        text = (self.root / "status/public/status.json").read_text(encoding="utf-8")
        for secret in ("127.0.0.1", "8009", "/var/", "/nonexistent", "/health", "example-bot", "probe.example",
                       "sqlite3", '"check"'):
            self.assertNotIn(secret, text)


class AutomaticIncidents(Base):
    def test_one_down_sample_is_not_an_incident(self):
        ts = self.run_minutes(T0, 3, ALL_UP)
        ts = self.run_minutes(ts, 1, with_states(api="down"))
        self.run_minutes(ts, 3, ALL_UP)
        self.assertEqual(self.document(ts + 300)["incidents"]["history"], [])

    def test_outage_opens_and_resolves(self):
        ts = self.run_minutes(T0, 3, ALL_UP)
        down_from = ts
        ts = self.run_minutes(ts, 4, with_states(api="down", centers="down"))
        document = self.document(ts)
        self.assertEqual(document["overall"], "partial_outage")
        self.assertEqual(self.component(document, "api")["status"], "outage")
        [active] = document["incidents"]["active"]
        self.assertEqual((active["kind"], active["impact"], active["status"]), ("auto", "major", "investigating"))
        self.assertEqual(active["components"], ["api", "centers"])
        self.assertIn("API", active["title"]["uz"])
        self.assertEqual(active["started"], sp._iso(down_from - sp.INTERVAL))

        recovered = ts
        ts = self.run_minutes(ts, 3, ALL_UP)
        document = self.document(ts)
        self.assertEqual(document["incidents"]["active"], [])
        [closed] = document["incidents"]["history"]
        self.assertEqual(closed["status"], "resolved")
        self.assertEqual(closed["ended"], sp._iso(recovered - sp.INTERVAL))
        self.assertEqual([u["status"] for u in closed["updates"]], ["resolved", "investigating"])
        self.assertLess(self.component(document, "api")["uptime"]["d90"], 100.0)

    def test_new_component_joins_the_open_incident(self):
        ts = self.run_minutes(T0, 2, with_states(api="down"))
        ts = self.run_minutes(ts, 2, with_states(api="down", app="down"))
        [active] = self.document(ts)["incidents"]["active"]
        self.assertEqual(active["components"], ["api", "app"])
        self.assertIn("Ilova", active["updates"][0]["body"]["uz"])

    def test_each_project_has_its_own_incident(self):
        ts = self.run_minutes(T0, 2, with_states(api="down"))
        ts = self.run_minutes(ts, 2, with_states(api="down", bot="down"))
        active = self.document(ts)["incidents"]["active"]
        self.assertEqual(sorted(tuple(i["components"]) for i in active), [("api",), ("bot",)])
        ts = self.run_minutes(ts, 3, with_states(api="down"))  # bot recovered, api did not
        document = self.document(ts)
        self.assertEqual([i["components"] for i in document["incidents"]["active"]], [["api"]])
        self.assertEqual([i["components"] for i in document["incidents"]["history"]], [["bot"]])

    def test_a_component_added_later_books_nothing_before_its_first_sample(self):
        without_bot = {k: v for k, v in ALL_UP.items() if k != "bot"}
        ts = self.run_minutes(T0, 5, without_bot)
        ts = self.run_minutes(ts, 1, ALL_UP)  # the bot is added: its first sample is a moment
        document = self.document(ts)
        self.assertIsNone(self.day(document, "bot"))  # no time booked, so no "100%" yet
        self.assertEqual(self.component(document, "bot")["monitoring_since"], sp._iso(ts - sp.INTERVAL))
        ts = self.run_minutes(ts, 2, ALL_UP)
        self.assertEqual(self.day(self.document(ts), "bot")[0], 2 * 60)

    def test_per_component_confirmation(self):
        strict = sp.BY_ID["bot"]
        patched = dict(sp.BY_ID, bot=sp.Component(**{**strict.__dict__, "down_after": 4}))
        with mock.patch.object(sp, "BY_ID", patched):
            ts = self.run_minutes(T0, 3, with_states(bot="down"))
            self.assertEqual(self.document(ts)["incidents"]["active"], [])  # 3 < 4
            ts = self.run_minutes(ts, 1, with_states(bot="down"))
            self.assertEqual(len(self.document(ts)["incidents"]["active"]), 1)

    def test_component_start_and_check_states_are_public_and_generic(self):
        ts = self.run_minutes(T0, 2, ALL_UP)
        StatusRecorder(sp.status_dir(self.root)).record(ts + 60, ALL_UP, {"bot": [{"state": "down"}]})
        document = self.document(ts + 60)
        bot = self.component(document, "bot")
        self.assertEqual(bot["checks"], [{"kind": "service_unit", "state": "down"}])
        self.assertEqual(bot["kind"], "bot")
        self.assertEqual(bot["monitoring_since"], sp._iso(T0))
        self.assertEqual(self.component(document, "network")["used_by"], [])
        self.assertEqual(document["groups"][2]["kind"], "shared")

    def test_slowness_is_a_minor_incident_after_five_minutes(self):
        ts = self.run_minutes(T0, 4, with_states(api="degraded"))
        self.assertEqual(self.document(ts)["incidents"]["active"], [])
        ts = self.run_minutes(ts, 1, with_states(api="degraded"))
        document = self.document(ts)
        self.assertEqual(document["incidents"]["active"][0]["impact"], "minor")
        self.assertEqual(document["overall"], "degraded")

    def test_all_core_down_is_a_major_outage(self):
        ts = self.run_minutes(T0, 2, with_states(website="down", centers="down", app="down", api="down"))
        document = self.document(ts)
        self.assertEqual(document["overall"], "major_outage")
        self.assertTrue(document["incidents"]["active"][0]["title"]["uz"].startswith("Barcha loyihalar"))

    def test_missing_data_is_unknown_not_up(self):
        ts = self.run_minutes(T0, 2, with_states(api=None))
        self.assertEqual(self.component(self.document(ts), "api")["status"], "unknown")


class Gaps(Base):
    def test_monitor_off_for_an_hour_is_an_outage(self):
        ts = self.run_minutes(T0, 3, ALL_UP)
        last = ts - sp.INTERVAL
        back = last + 3600
        ts = self.run_minutes(back, 4, ALL_UP)
        document = self.document(ts)
        [closed] = document["incidents"]["history"]
        self.assertEqual(closed["started"], sp._iso(last))
        self.assertEqual(closed["ended"], sp._iso(back - sp.INTERVAL))
        self.assertIn("ishlamadi", closed["updates"][-2]["body"]["uz"])
        api_day = self.day(document, "api")
        self.assertAlmostEqual(api_day[2], 3600 - sp.INTERVAL, delta=1)
        self.assertIsNone(self.component(document, "backups")["days"][-1][2] or None)  # backups are not "down" in a gap

    def test_a_short_restart_is_downtime_without_an_incident(self):
        ts = self.run_minutes(T0, 3, ALL_UP)
        ts = self.run_minutes(ts - sp.INTERVAL + 200, 3, ALL_UP)
        document = self.document(ts)
        self.assertEqual(document["incidents"]["history"], [])
        self.assertGreater(self.day(document, "api")[2], 0)

    def test_gap_inside_announced_maintenance(self):
        ts = self.run_minutes(T0, 3, ALL_UP)
        last = ts - sp.INTERVAL
        args = Namespace(statuspage_action="maintenance", maintenance_action="add",
                         start=datetime.fromtimestamp(last - 60, sp.TZ).strftime("%Y-%m-%d %H:%M"),
                         end=datetime.fromtimestamp(last + 3 * 3600, sp.TZ).strftime("%Y-%m-%d %H:%M"),
                         components=",".join(c.id for c in sp.COMPONENTS), title="Yangilanish", title_ru=None,
                         message=None, message_ru=None)
        self.assertEqual(sp.command(self.root, args, out=lambda *_: None), 0)
        ts = self.run_minutes(last + 1800, 4, ALL_UP)
        document = self.document(ts)
        self.assertEqual([i for i in document["incidents"]["history"] if i["kind"] == "auto"], [])
        self.assertEqual(self.day(document, "api")[2], 0)
        self.assertGreater(self.day(document, "api")[3], 1500)
        self.assertEqual(document["overall"], "maintenance")


class Commands(Base):
    def quiet(self, **fields):
        return sp.command(self.root, Namespace(**fields), out=lambda *_: None)

    def test_manual_incident_lifecycle(self):
        self.run_minutes(T0, 2, ALL_UP)
        self.assertEqual(self.quiet(statuspage_action="incident", incident_action="open", components="bot",
                                    impact="major", status="identified", title="Bot javob bermayapti", title_ru=None,
                                    message="Telegram tomonida nosozlik.", message_ru="Сбой на стороне Telegram."), 0)
        document = self.document(T0 + 120)
        [active] = document["incidents"]["active"]
        self.assertEqual(active["title"]["ru"], "Bot javob bermayapti")  # Uzbek shown when Russian is missing
        self.assertEqual(self.component(document, "bot")["status"], "outage")
        self.assertEqual(self.quiet(statuspage_action="incident", incident_action="update", id=active["id"],
                                    status="resolved", message="Tiklandi.", message_ru=None), 0)
        self.assertEqual(self.document(T0 + 180)["incidents"]["active"], [])

    def test_maintenance_is_listed_as_scheduled(self):
        start = datetime.now(sp.TZ) + timedelta(days=1)
        self.assertEqual(self.quiet(statuspage_action="maintenance", maintenance_action="add",
                                    start=start.strftime("%Y-%m-%d %H:%M"),
                                    end=(start + timedelta(hours=1)).strftime("%Y-%m-%d %H:%M"),
                                    components="api,centers", title="Server yangilanishi", title_ru="Обновление",
                                    message="Qisqa uzilish bo'lishi mumkin.", message_ru=None), 0)
        [scheduled] = self.recorder.export()["incidents"]["scheduled"]
        self.assertEqual(scheduled["phase"], "scheduled")
        self.assertEqual(self.quiet(statuspage_action="maintenance", maintenance_action="cancel", id=scheduled["id"]), 0)
        self.assertEqual(self.recorder.export()["incidents"]["scheduled"], [])

    def test_bad_input_is_refused(self):
        self.assertEqual(self.quiet(statuspage_action="incident", incident_action="open", components="payments",
                                    impact="minor", status="investigating", title="x", title_ru=None,
                                    message="y", message_ru=None), 2)
        self.assertEqual(self.quiet(statuspage_action="maintenance", maintenance_action="add", start="2026-11-08 03:00",
                                    end="2026-11-08 02:00", components="api", title="x", title_ru=None,
                                    message=None, message_ru=None), 2)


class Observe(unittest.TestCase):
    def test_every_component_is_observed(self):
        with mock.patch.object(probes, "_get", return_value=(200, 150.0, b"")), \
             mock.patch.object(probes, "probe_unit", return_value=Observation("up")), \
             mock.patch.object(probes, "probe_tcp", return_value=Observation("up")):
            observed, states, facts = monitor.observe()
        self.assertEqual(states["bot"], [{"state": "up"}])
        self.assertEqual(set(observed), set(sp.BY_ID))
        self.assertEqual(observed["api"], Observation("up", 150.0))
        self.assertEqual(observed["network"].state, "up")
        self.assertEqual(observed["backups"].state, "down")  # no successful backup on record
        self.assertEqual(facts, {})
        self.assertEqual(probes.network_observation(None).state, "down")

    def test_a_broken_check_is_no_data_not_up(self):
        broken = sp.Component("x", "platform", {"uz": "x", "ru": "x"}, {"uz": "x", "ru": "x"}, checks=({"type": "edge"},))
        with mock.patch.object(sp, "COMPONENTS", (broken,)):
            observed, _, _ = monitor.observe()
        self.assertIsNone(observed["x"])

    def test_tcp_and_disk(self):
        import socket
        server = socket.socket()
        server.bind(("127.0.0.1", 0))
        server.listen()
        port = server.getsockname()[1]
        self.assertEqual(probes.probe_tcp(port).state, "up")
        server.close()
        self.assertEqual(probes.probe_tcp(port).state, "down")
        Usage = __import__("collections").namedtuple("Usage", "total used free")
        for free, state in ((50, "up"), (10, "degraded"), (2, "down")):
            with mock.patch("shutil.disk_usage", return_value=Usage(100, 100 - free, free)):
                self.assertEqual(probes.probe_disk("/", 85, 95).state, state)

    def test_tls_from_nginx_certificates(self):
        import shutil as sh
        import subprocess
        if not sh.which("openssl"):
            self.skipTest("openssl not installed")
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            cert = root / "cert.pem"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "30", "-subj", "/CN=t",
                            "-keyout", str(root / "key.pem"), "-out", str(cert)], check=True, capture_output=True)
            (root / "sites-enabled").mkdir()
            (root / "snippets").mkdir()
            (root / "nginx.conf").write_text("http { include sites-enabled/*; }\n")
            (root / "sites-enabled" / "a").write_text(f"server {{ include snippets/tls.conf; }}\n")
            (root / "snippets" / "tls.conf").write_text(f"ssl_certificate {cert};\nssl_certificate_key {root}/key.pem;\n")
            (root / "snippets" / "unused.conf").write_text("ssl_certificate /missing/snakeoil.pem;\n")
            self.assertEqual(probes.nginx_certificates(root), [cert])  # unused snippet ignored
            expiry = probes.certificate_expiry(cert)
            now = time.time()
            self.assertAlmostEqual((expiry - now) / 86400, 30, delta=1)
            self.assertEqual(probes.probe_tls([str(cert)], 14, now)[0].state, "up")
            self.assertEqual(probes.probe_tls([str(cert)], 40, now)[0].state, "degraded")
            self.assertEqual(probes.probe_tls([str(cert)], 14, expiry + 1)[0].state, "down")
            self.assertEqual(probes.probe_tls([str(root / "missing.pem")], 14, now)[0].state, "down")

    def test_cli_parses_the_runner_commands(self):
        args = monitor.parser().parse_args(["incident", "open", "--components", "api", "--title", "t",
                                            "--message", "m"])
        self.assertEqual((args.statuspage_action, args.incident_action, args.impact), ("incident", "open", "minor"))
        self.assertEqual(monitor.parser().parse_args(["run"]).statuspage_action, "run")

    def test_backup_age(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "last-backup.json"
            now = datetime(2026, 11, 7, 12, tzinfo=timezone.utc)
            path.write_text(json.dumps({"ok": True, "finished_utc": (now - timedelta(hours=5)).isoformat()}))
            self.assertEqual(sp.backup_observation(path, now).state, "up")
            path.write_text(json.dumps({"ok": True, "finished_utc": (now - timedelta(hours=40)).isoformat()}))
            self.assertEqual(sp.backup_observation(path, now).state, "degraded")
            self.assertEqual(sp.backup_observation(Path(folder) / "missing.json", now).state, "degraded")

    def test_backup_finished(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "last-backup.json"
            finished = datetime(2026, 11, 7, 7, tzinfo=timezone.utc)
            path.write_text(json.dumps({"ok": True, "finished_utc": finished.isoformat()}))
            self.assertEqual(sp.backup_finished(path), finished.timestamp())
            path.write_text(json.dumps({"ok": False, "finished_utc": finished.isoformat()}))
            self.assertIsNone(sp.backup_finished(path))  # a failed backup is not "the last backup"
            self.assertIsNone(sp.backup_finished(Path(folder) / "missing.json"))

class Extended(Base):
    """Fields added for the 2026-11-16 page: since, 24 h strip, latency stats, feed, badge."""

    def test_percentile(self):
        self.assertIsNone(sp.percentile([], 0.5))
        self.assertEqual(sp.percentile([5], 0.95), 5)
        self.assertEqual(sp.percentile(range(1, 101), 0.95), 95)
        self.assertEqual(sp.percentile(range(1, 101), 0.5), 50)

    def test_since_follows_the_current_streak(self):
        ts = self.run_minutes(T0, 5, ALL_UP)
        document = self.document(ts - sp.INTERVAL)
        self.assertEqual(self.component(document, "api")["since"], sp._iso(T0))  # not before monitoring began
        ts = self.run_minutes(ts, 3, with_states(api="down"))
        document = self.document(ts - sp.INTERVAL)
        self.assertEqual(self.component(document, "api")["since"], sp._iso(T0 + 4 * 60))
        self.assertEqual(self.component(document, "website")["since"], sp._iso(T0))

    def test_recent_strip_keeps_the_worst_state_per_slot(self):
        ts = self.run_minutes(T0, 20, ALL_UP)
        ts = self.run_minutes(ts, 2, with_states(api="down"))
        ts = self.run_minutes(ts, 3, ALL_UP)
        document = self.document(ts - sp.INTERVAL)
        recent = self.component(document, "api")["recent"]
        self.assertEqual(len(recent), 96)
        self.assertEqual(len(recent), len(document["latency"]["series"]["api"]))
        self.assertIn("down", recent)
        self.assertEqual(recent.count("down"), 1)  # both bad minutes fall in one 15-minute slot
        self.assertEqual(recent[-2:], ["up", "down"])  # 12:00–12:15 clean; 12:15–12:30 holds the outage
        self.assertIsNone(recent[0])  # before monitoring began
        # time-weighted like the daily table: 24 booked minutes (the first sample books none), 2 of them down
        self.assertEqual(self.component(document, "api")["uptime"]["h24"], round(100 * 22 / 24, 3))
        self.assertEqual(self.component(document, "api")["window24"], [22 * 60, 0, 2 * 60, 0])
        self.assertEqual(self.component(document, "website")["uptime"]["h24"], 100.0)
        start = datetime.fromisoformat(document["recent"]["start"]).timestamp()
        self.assertEqual(document["recent"]["bucket_s"], sp.LATENCY_BUCKET)
        self.assertEqual(start, datetime.fromisoformat(document["latency"]["start"]).timestamp())

    def test_latency_stats_p95_and_daily(self):
        ts = T0
        for minute in range(30):
            observations = dict(ALL_UP)
            observations["api"] = Observation("up", 100.0 + minute)
            self.recorder.record(ts, observations)
            ts += sp.INTERVAL
        latency = self.document(ts - sp.INTERVAL)["latency"]
        stats = latency["stats"]["api"]
        self.assertEqual((stats["min"], stats["n"]), (100, 30))
        self.assertEqual(stats["p50"], 114)
        self.assertEqual(stats["p95"], 128)
        self.assertEqual(stats["p99"], 129)
        self.assertEqual(latency["source"], "server_local")
        values = [v for v in latency["p95"]["api"] if v is not None]
        medians = [v for v in latency["series"]["api"] if v is not None]
        self.assertTrue(all(p >= m for p, m in zip(values, medians)))
        self.assertEqual(len(latency["daily"]["api"]), sp.HISTORY_DAYS)
        self.assertEqual(latency["daily"]["api"][-1], round(sum(100 + m for m in range(30)) / 30))
        self.assertIsNone(latency["daily"]["api"][0])
        self.assertNotIn("bot", latency["daily"])  # only components with a public address are timed

    def test_checks_and_infrastructure(self):
        self.recorder.set_facts(last_backup=T0 - 3600, tls_valid_until=T0 + 40 * 86400)
        ts = self.run_minutes(T0, 3, ALL_UP)
        document = self.document(ts)
        self.assertEqual(document["checks_total"], 3 * len(sp.COMPONENTS))
        infrastructure = document["infrastructure"]
        self.assertEqual(infrastructure["last_backup_at"], sp._iso(T0 - 3600))
        self.assertEqual(infrastructure["tls_valid_until"], sp._iso(T0 + 40 * 86400))
        self.assertEqual(infrastructure["slow_ms"], int(sp.SLOW_MS))
        self.recorder.set_facts(last_backup=None)
        self.assertIsNone(self.document(ts)["infrastructure"]["last_backup_at"])
        self.assertIsNotNone(self.document(ts)["infrastructure"]["tls_valid_until"])

    def test_feed_is_valid_atom_with_escaped_text(self):
        import xml.etree.ElementTree as ET
        recorder = StatusRecorder(sp.status_dir(self.root), site="https://status.example.uz/")
        sp.command(self.root, Namespace(statuspage_action="incident", incident_action="open", components="api",
                                        impact="major", status="investigating", title='<b>API & "kirish"</b>',
                                        title_ru=None, message="Sabab: <script>alert(1)</script>", message_ru="Причина"),
                   out=lambda *_: None)
        recorder.export(T0)
        text = (self.root / "status/public/feed.xml").read_text(encoding="utf-8")
        self.assertNotIn("<script>", text)
        self.assertNotIn("<b>", text)
        atom = "{http://www.w3.org/2005/Atom}"
        root = ET.fromstring(text)
        [entry] = root.findall(f"{atom}entry")
        self.assertEqual(entry.find(f"{atom}title").text, '<b>API & "kirish"</b>')
        self.assertIn("<script>alert(1)</script>", entry.find(f"{atom}content").text)
        self.assertIn("Причина", entry.find(f"{atom}content").text)
        self.assertTrue(entry.find(f"{atom}id").text.startswith("https://status.example.uz/#incident-"))
        for secret in ("127.0.0.1", "8001", "/var/", "status-probe", "sqlite3"):
            self.assertNotIn(secret, text)

    def test_badge_per_state(self):
        import xml.etree.ElementTree as ET
        self.run_minutes(T0, 2, ALL_UP)
        badge = (self.root / "status/public/badge.svg").read_text(encoding="utf-8")
        self.assertIn("ishlamoqda", badge)
        for overall in (*sp.BADGE, "something-new"):
            ET.fromstring(sp.build_badge(overall))  # well-formed for every state
        self.assertIn("ma&apos;lumot", sp.build_badge("unknown").replace("'", "&apos;"))


class Audit20261116(Base):
    """Regressions from docs/status-page/AUDIT-2026-11-16.md."""

    def test_first_sample_does_not_book_time_before_monitoring_began(self):
        # 02:20:25 the very first sample saw the sites down; nothing was observed before it.
        self.recorder.record(T0, with_states(website="down"))
        ts = self.run_minutes(T0 + 44, 5, ALL_UP)
        document = self.document(ts)
        website = self.component(document, "website")
        self.assertEqual(website["days"][-1][2], 0)  # was 60 s of "down" before monitoring_since
        self.assertEqual(website["uptime"]["d90"], 100.0)
        self.assertEqual(document["monitoring_since"], sp._iso(T0))

    def test_incident_never_starts_before_monitoring(self):
        self.recorder.record(T0, with_states(bot="down"))
        self.recorder.record(T0 + 44, with_states(bot="down"))
        [incident] = self.document(T0 + 44)["incidents"]["active"]
        self.assertEqual(incident["started"], sp._iso(T0))  # was T0 - 60 s
        self.assertEqual(self.day(self.document(T0 + 44), "bot")[2], 44)

    def test_real_outage_after_the_first_sample_still_counts(self):
        self.recorder.record(T0, ALL_UP)
        self.recorder.record(T0 + 44, with_states(api="down"))
        self.assertEqual(self.day(self.document(T0 + 44), "api")[2], 44)


    def test_since_is_never_before_monitoring_even_from_old_streaks(self):
        # production kept streaks written by the old code: good_since 60 s before the first sample
        ts = self.run_minutes(T0, 3, ALL_UP)
        with self.recorder.store.transaction() as db:
            streaks = sp.StatusStore.get_meta(db, "streaks")
            streaks["database"]["good_since"] = T0 - 60
            sp.StatusStore.set_meta(db, "streaks", streaks)
        document = self.document(ts - sp.INTERVAL)
        self.assertEqual(self.component(document, "database")["since"], sp._iso(T0))
        self.assertTrue(all(c["since"] >= document["monitoring_since"] for c in document["components"] if c["since"]))


class Contract(Base):
    def test_one_unknown_service_withholds_operational(self):
        ts = self.run_minutes(T0, 3, with_states(bot=None))
        document = self.document(ts - sp.INTERVAL)
        self.assertEqual(self.component(document, "bot")["status"], "unknown")
        self.assertEqual(document["overall"], "unknown")

    def test_a_confirmed_outage_is_not_hidden_behind_unknown(self):
        ts = self.run_minutes(T0, 3, with_states(bot=None, api="down"))
        self.assertEqual(self.document(ts - sp.INTERVAL)["overall"], "partial_outage")

    def test_backups_do_not_decide_the_overall_state(self):
        ts = self.run_minutes(T0, 3, with_states(backups=None))
        self.assertEqual(self.document(ts - sp.INTERVAL)["overall"], "operational")

    def test_stale_contract(self):
        ts = self.run_minutes(T0, 2, ALL_UP)
        document = self.document(ts - sp.INTERVAL + sp.STALE_AFTER + 1)
        self.assertEqual(document["stale_after_s"], int(sp.STALE_AFTER))
        self.assertEqual(document["overall"], "unknown")
        self.assertTrue(all(c["status"] == "unknown" for c in document["components"]))
        # re-exporting refreshes generated_at, never last_check_at
        self.assertEqual(document["last_check_at"], sp._iso(ts - sp.INTERVAL))
        self.assertNotEqual(document["generated_at"], document["last_check_at"])

    def test_percentiles_need_enough_raw_samples(self):
        ts = self.run_minutes(T0, 10, ALL_UP)
        stats = self.document(ts - sp.INTERVAL)["latency"]["stats"]["api"]
        self.assertEqual(stats["n"], 10)
        self.assertIsNone(stats["p50"])
        self.assertIsNone(stats["p95"])
        self.assertEqual(stats["min"], 120)

    def test_slot_p95_needs_enough_samples(self):
        ts = self.run_minutes(T0, 5, ALL_UP)
        latency = self.document(ts - sp.INTERVAL)["latency"]
        self.assertTrue(all(v is None for v in latency["p95"]["api"]))
        self.assertTrue(any(v is not None for v in latency["series"]["api"]))

    def test_probe_kinds_are_public_and_generic(self):
        document = self.document(self.run_minutes(T0, 1, ALL_UP))
        kinds = {c["id"]: c["probe"] for c in document["components"]}
        self.assertEqual(kinds["api"], "origin_http")
        self.assertEqual(kinds["network"], "edge_http")
        self.assertEqual(set(kinds.values()), {"origin_http", "edge_http", "service_unit", "tcp_port", "backup_age"})

    def test_window_is_not_filled_before_monitoring(self):
        ts = self.run_minutes(T0, 3, ALL_UP)
        api = self.component(self.document(ts - sp.INTERVAL), "api")
        self.assertEqual(sum(api["window24"]), 2 * 60)
        self.assertEqual(sum(1 for d in api["days"] if d is not None), 1)


if __name__ == "__main__":
    unittest.main()


class Probes(unittest.TestCase):
    def test_http_status_content_and_speed(self):
        self.assertEqual(probes.site_observation(200, 150.0).state, "up")
        self.assertEqual(probes.site_observation(301, 150.0).state, "up")
        self.assertEqual(probes.site_observation(301, 150.0, expect=[200]).state, "down")
        self.assertEqual(probes.site_observation(200, sp.SLOW_MS + 1).state, "degraded")
        self.assertEqual(probes.site_observation(200, 900.0, slow_ms=500).state, "degraded")
        self.assertEqual(probes.site_observation(502, 20.0).state, "down")
        self.assertEqual(probes.site_observation(None, None).state, "down")
        self.assertEqual(probes.site_observation(200, 5.0, body=b"<h1>nginx</h1>", contains='<div id="root"').state, "down")
        self.assertEqual(probes.site_observation(200, 5.0, body=b'<div id="root">', contains='<div id="root"').state, "up")

    def test_http_against_a_real_loopback_server(self):
        import http.server
        import threading

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                body = b"ok-marker" if self.path == "/health" else b"nope"
                self.send_response(200 if self.path == "/health" else 503)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_address[1]}"
        try:
            up = probes.probe_http(url=f"{url}/health", contains="ok-marker", timeout=3)
            self.assertEqual(up.state, "up")
            self.assertIsNotNone(up.latency_ms)
            self.assertEqual(probes.probe_http(url=f"{url}/other", timeout=3).state, "down")
        finally:
            server.shutdown()
            server.server_close()
        self.assertEqual(probes.probe_http(url=f"{url}/health", timeout=1).state, "down")  # nothing listens now

    def test_heartbeat(self):
        with tempfile.TemporaryDirectory() as folder:
            beat = Path(folder) / "beat.json"
            self.assertEqual(probes.probe_heartbeat(str(beat), 120).state, "down")  # never written
            beat.write_text(json.dumps({"ts": time.time() - 30}))
            self.assertEqual(probes.probe_heartbeat(str(beat), 120).state, "up")
            beat.write_text(json.dumps({"ts": time.time() - 600}))  # process may run, the loop stopped
            self.assertEqual(probes.probe_heartbeat(str(beat), 120).state, "down")
            beat.write_text(json.dumps({"at": "2026-11-20T10:00:00+05:00", "ok": True}))
            now = datetime(2026, 11, 20, 10, 1, tzinfo=sp.TZ).timestamp()
            self.assertEqual(probes.probe_heartbeat(str(beat), 120, now).state, "up")
            beat.write_text(json.dumps({"ts": time.time(), "ok": False}))  # the service says it is broken
            self.assertEqual(probes.probe_heartbeat(str(beat), 120).state, "down")
            plain = Path(folder) / "touch"
            plain.write_text("")
            self.assertEqual(probes.probe_heartbeat(str(plain), 120).state, "up")  # mtime only

    def timer(self, timer: dict, service: dict, now: float = 10_000.0, max_age: float = 3600):
        def props(unit, *names):
            return timer if unit.endswith(".timer") else service
        with mock.patch.object(probes, "unit_properties", side_effect=props):
            observation = probes.probe_timer("job.timer", max_age, now=now)
        return observation.state if observation else None

    def test_timer_waiting_is_healthy_a_missed_or_failed_run_is_not(self):
        waiting = {"ActiveState": "active", "ActiveEnterTimestamp": "@9000"}
        ok = {"ActiveState": "inactive", "Result": "success", "ExecMainExitTimestamp": "@9500"}
        self.assertEqual(self.timer(waiting, ok), "up")
        self.assertEqual(self.timer(waiting, {**ok, "ExecMainExitTimestamp": "@1000"}), "down")  # overdue
        self.assertEqual(self.timer(waiting, {**ok, "Result": "exit-code", "ActiveState": "failed"}), "down")
        self.assertEqual(self.timer(waiting, {**ok, "ActiveState": "activating"}), "up")  # running now
        self.assertEqual(self.timer({**waiting, "ActiveState": "inactive"}, ok), "down")  # timer stopped
        never = {"ActiveState": "inactive", "Result": "success", "ExecMainExitTimestamp": ""}
        self.assertEqual(self.timer(waiting, never), "up")  # installed recently, first run still ahead
        self.assertEqual(self.timer({**waiting, "ActiveEnterTimestamp": "@1"}, never), "down")  # should have run
        self.assertIsNone(self.timer({}, ok))  # systemctl gave nothing: no result, not "up"

    def test_telegram_link_needs_the_units_own_processes_and_tolerates_reconnects(self):
        self.assertTrue(probes.is_telegram("149.154.167.51"))
        self.assertTrue(probes.is_telegram("2001:67c:4e8:f004::9"))
        self.assertTrue(probes.is_telegram("::ffff:91.108.56.100"))
        self.assertFalse(probes.is_telegram("1.1.1.1"))
        runner = probes.Runner()
        check = {"type": "telegram", "unit": "bot.service", "grace": 3}
        linked = {10: ["149.154.167.51"], 20: ["1.1.1.1"]}
        unlinked = {10: ["1.1.1.1"]}
        with mock.patch.object(probes, "unit_pids", return_value={10}):
            self.assertEqual(runner.run_check(("b", 0), check, 0, {}, linked).state, "up")
            states = [runner.run_check(("b", 0), check, 0, {}, unlinked).state for _ in range(3)]
            self.assertEqual(states, ["up", "up", "down"])  # the third round in a row without Telegram
            self.assertEqual(runner.run_check(("b", 0), check, 0, {}, linked).state, "up")
        with mock.patch.object(probes, "unit_pids", return_value={20}):  # another process's link does not count
            self.assertFalse(probes.telegram_linked("bot.service", linked))
        with mock.patch.object(probes, "unit_pids", return_value=set()):  # no process at all
            self.assertEqual(runner.run_check(("b", 0), check, 0, {}, linked).state, "down")

    def test_combine_never_turns_missing_into_healthy(self):
        up, down, slow = Observation("up", 5.0), Observation("down"), Observation("degraded")
        self.assertEqual(probes.combine([up, up]).state, "up")
        self.assertIsNone(probes.combine([up, None]))
        self.assertEqual(probes.combine([None, down]).state, "down")
        self.assertEqual(probes.combine([up, slow]).state, "degraded")
        self.assertIsNone(probes.combine([]))

    def test_checks_run_at_their_own_interval(self):
        component = sp.Component("x", "platform", {"uz": "x", "ru": "x"}, {"uz": "x", "ru": "x"},
                                 checks=({"type": "disk", "every_s": 300},))
        runner = probes.Runner()
        with mock.patch.object(probes, "probe_disk", return_value=Observation("up")) as disk:
            for minute in range(6):
                runner.observe(1000.0 + 60 * minute, components=(component,))
        self.assertEqual(disk.call_count, 2)  # at 0 s and at 300 s


class Registry(unittest.TestCase):
    def write(self, folder: str, data: dict) -> Path:
        path = Path(folder) / "projects.json"
        path.write_text(json.dumps(data), encoding="utf-8")
        return path

    @staticmethod
    def component(cid: str, check: dict, kind: str = "worker") -> dict:
        return {"id": cid, "kind": kind, "name": {"uz": cid, "ru": cid}, "description": {"uz": cid, "ru": cid},
                "check": check}

    @staticmethod
    def project(pid: str, *components, **extra) -> dict:
        return {"id": pid, "name": {"uz": pid, "ru": pid}, "description": {"uz": pid, "ru": pid}, **extra,
                "components": list(components)}

    def test_mistakes_are_refused_with_their_place(self):
        tcp = {"type": "tcp", "port": 1}
        cases = [
            ({"projects": []}, "no active components"),
            ({"projects": [self.project("p", self.component("a", {"type": "ftp"}))]}, "p/a"),
            ({"projects": [self.project("p", self.component("a", tcp), self.component("a", tcp))]}, "repeated"),
            ({"projects": [self.project("p", self.component("A b", tcp))]}, "a-z"),
            ({"projects": [{"id": "p", "name": {"uz": "p"}, "description": {"uz": "p", "ru": "p"},
                            "components": [self.component("a", tcp)]}]}, "uz.*ru"),
            ({"projects": [self.project("p", {**self.component("a", tcp), "kind": "robot"})]}, "kind"),
            ({"projects": [self.project("p", self.component("a", {"type": "systemd"}))]}, "needs unit"),
            ({"projects": [self.project("p", self.component("a", {"type": "heartbeat", "path": "/x"}))]}, "max_age_s"),
            ({"projects": [self.project("p", self.component("a", {"type": "tcp", "port": -1}))]}, "positive"),
            ({"projects": [self.project("p", self.component("a", {"type": "http", "url": "http://10.0.0.1:80/"}))]},
             "loopback"),
            ({"projects": [self.project("p", {**self.component("a", tcp), "used_by": ["ghost"]})]}, "ghost"),
            ({"projects": [self.project("p", {**self.component("a", tcp), "confirm": {"down_after": 0}})]}, "confirm"),
        ]
        with tempfile.TemporaryDirectory() as folder:
            for data, message in cases:
                with self.assertRaisesRegex(ValueError, message):
                    sp.load_registry(self.write(folder, data))

    def test_defaults_per_kind_and_status(self):
        with tempfile.TemporaryDirectory() as folder:
            path = self.write(folder, {"projects": [self.project("p",
                self.component("site", {"type": "http", "host": "p.uz"}, "web"),
                self.component("tls", {"type": "tls"}, "infra"),
                self.component("disk", {"type": "disk"}, "infra"),
                self.component("copy", {"type": "backup", "path": "/x"}, "backup"),
                self.component("job", {"type": "timer", "timer": "j.timer", "max_age_s": 90000}, "scheduled"),
                {**self.component("later", {"type": "systemd", "unit": "l.service"}), "status": "planned"},
                {**self.component("gone", {"type": "systemd", "unit": "g.service"}), "status": "retired"})]})
            _, groups, components, planned = sp.load_registry(path)
        by_id = {c.id: c for c in components}
        self.assertEqual(set(by_id), {"site", "tls", "disk", "copy", "job"})  # planned/retired are not probed
        self.assertEqual([c.id for c in planned], ["later"])
        self.assertEqual(by_id["site"].domain, "p.uz")
        self.assertTrue(by_id["site"].in_overall and by_id["site"].on_gap)
        self.assertFalse(by_id["tls"].in_overall or by_id["tls"].on_gap)
        self.assertFalse(by_id["disk"].in_overall)
        self.assertFalse(by_id["copy"].in_overall or by_id["copy"].on_gap)
        self.assertFalse(by_id["job"].in_overall or by_id["job"].on_gap)

    def test_registry_defaults_apply_unless_a_check_overrides_them(self):
        with tempfile.TemporaryDirectory() as folder:
            path = self.write(folder, {"defaults": {"timeout_s": 4, "slow_ms": 900, "confirm": {"down_after": 3}},
                                       "projects": [self.project("p",
                self.component("site", {"type": "http", "host": "p.uz"}, "web"),
                {**self.component("fast", {"type": "http", "host": "q.uz", "timeout_s": 2}, "web"), "confirm": {"down_after": 1}},
                self.component("bot", {"type": "systemd", "unit": "b.service"}, "bot"))]})
            _, _, components, _ = sp.load_registry(path)
        by_id = {c.id: c for c in components}
        self.assertEqual((by_id["site"].check["timeout_s"], by_id["site"].check["slow_ms"]), (4, 900))
        self.assertEqual(by_id["fast"].check["timeout_s"], 2)
        self.assertNotIn("slow_ms", by_id["bot"].check)
        self.assertEqual((by_id["site"].down_after, by_id["fast"].down_after, by_id["site"].recover_after), (3, 1, 3))

    def test_the_real_registry_is_valid(self):
        site, groups, components, _ = sp.load_registry(sp.DEFAULT_REGISTRY)
        self.assertTrue(site.get("url", "").startswith("https://"))
        self.assertTrue(groups and components)
        for component in components:  # every bot, agent and worker is watched beyond "the process exists"
            if component.kind in ("bot", "agent"):
                self.assertIn("telegram_link", component.probes, component.id)

    def test_incident_titles_name_the_project(self):
        self.assertEqual(sp.auto_title(["bot"], "major")["uz"], "Xizmatlar — Telegram bot: xizmat ko'rsatishda uzilish")

    def test_discovery_reports_only_what_is_missing(self):
        path = Path(os.environ["NYROSOFT_STATUS_REGISTRY"])
        missing = monitor.discover(
            path, names={"example.uz", "www.example.uz", "api.example.uz", "new.example.uz"},
            units={"example-bot.service", "ignored.service", "new-worker.service", "new-job.timer"},
            ports={8005, 8009, 8010})
        self.assertEqual(missing, {"domains": ["new.example.uz"], "units": ["new-job.timer", "new-worker.service"],
                                   "ports": [8010]})
        lines = []
        self.assertEqual(monitor.print_missing(missing, lines.append), 1)
        self.assertEqual(monitor.print_missing({"domains": [], "units": [], "ports": []}, lines.append), 0)

    def test_running_monitor_reloads_a_changed_registry_and_keeps_a_broken_one_out(self):
        original = Path(os.environ["NYROSOFT_STATUS_REGISTRY"])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "projects.json"
            data = json.loads(original.read_text(encoding="utf-8"))
            path.write_text(json.dumps(data), encoding="utf-8")
            registry = monitor.Registry(path)
            self.assertFalse(registry.refresh())
            try:
                data["projects"][1]["components"].append(self.component("worker", {"type": "systemd", "unit": "w.service"}))
                path.write_text(json.dumps(data), encoding="utf-8")
                os.utime(path, (time.time() + 5, time.time() + 5))
                self.assertTrue(registry.refresh())
                self.assertIn("worker", sp.BY_ID)
                path.write_text("{ broken", encoding="utf-8")
                os.utime(path, (time.time() + 10, time.time() + 10))
                with mock.patch("sys.stderr"):
                    self.assertFalse(registry.refresh())
                self.assertIn("worker", sp.BY_ID)  # the previous registry stays
            finally:
                sp.configure(original)
        self.assertNotIn("worker", sp.BY_ID)


class RegistryCli(unittest.TestCase):
    """nyrosoft-status registry …: atomic, validated, idempotent; history survives retiring."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)
        self.path = self.dir / "projects.json"
        self.path.write_text(Path(os.environ["NYROSOFT_STATUS_REGISTRY"]).read_text(encoding="utf-8"), encoding="utf-8")

    def cli(self, *argv) -> tuple[int, list[str]]:
        lines: list[str] = []
        args = monitor.parser().parse_args(["registry", *argv])
        return reg.command(args, self.path, lines.append), lines

    def manifest(self, **extra) -> Path:
        data = {"id": "newbot", "kind": "standalone", "name": {"uz": "Yangi bot", "ru": "Новый бот"},
                "description": {"uz": "Mustaqil bot", "ru": "Отдельный бот"},
                "components": [{"id": "newbot-bot", "kind": "bot", "name": {"uz": "Bot", "ru": "Бот"},
                                "description": {"uz": "Portsiz bot", "ru": "Бот без порта"},
                                "checks": [{"type": "systemd", "unit": "newbot.service"},
                                           {"type": "telegram", "unit": "newbot.service"}]}], **extra}
        file = self.dir / "manifest.json"
        file.write_text(json.dumps(data), encoding="utf-8")
        return file

    def test_apply_adds_a_portless_bot_once(self):
        code, lines = self.cli("apply", str(self.manifest()))
        self.assertEqual(code, 0, lines)
        self.assertIn("+ project newbot", lines)
        before = self.path.read_text(encoding="utf-8")
        code, lines = self.cli("apply", str(self.manifest()))
        self.assertEqual((code, lines[-1]), (0, "✓ nothing to change."))
        self.assertEqual(self.path.read_text(encoding="utf-8"), before)  # idempotent
        _, groups, components, _ = sp.load_registry(self.path)
        bot = next(c for c in components if c.id == "newbot-bot")
        self.assertEqual((bot.kind, bot.probes), ("bot", ["service_unit", "telegram_link"]))
        self.assertEqual(groups[-1].kind, "shared")  # shared infrastructure stays last
        self.assertTrue(any(self.dir.joinpath(".registry-history").glob("projects-*.json")))

    def test_a_broken_change_never_reaches_the_live_file(self):
        before = self.path.read_text(encoding="utf-8")
        code, lines = self.cli("add-service", "--project", "platform", "--id", "x", "--kind", "bot",
                               "--name-uz", "X", "--name-ru", "X", "--desc-uz", "x", "--desc-ru", "x",
                               "--check", '{"type": "telegram"}')
        self.assertEqual(code, 2)
        self.assertIn("needs unit", lines[0])
        self.assertEqual(self.path.read_text(encoding="utf-8"), before)
        self.assertEqual(list(self.dir.glob(".projects.*.json")), [])  # no temporary file left behind

    def test_a_component_id_cannot_move_between_projects_silently(self):
        file = self.manifest()
        data = json.loads(file.read_text())
        data["components"][0]["id"] = "bot"  # belongs to "services"
        file.write_text(json.dumps(data))
        code, lines = self.cli("apply", str(file))
        self.assertEqual(code, 2)
        self.assertIn("already belongs", lines[0])

    def test_retire_keeps_history_and_hides_the_component(self):
        code, _ = self.cli("retire", "bot")
        self.assertEqual(code, 0)
        _, _, components, _ = sp.load_registry(self.path)
        self.assertNotIn("bot", {c.id for c in components})
        self.assertIn('"status": "retired"', self.path.read_text(encoding="utf-8"))
        self.assertEqual(self.cli("retire", "bot")[1][-1], "✓ nothing to change.")

    def test_deploy_check_waits_for_the_monitor(self):
        public = self.dir / "status.json"
        os.utime(self.path, (1000, 1000))
        lines: list[str] = []
        self.assertEqual(reg.deploy_check("ghost", public, self.path, out=lines.append), 2)
        rows = [{"id": c, "status": "operational"} for c in ("website", "centers", "app", "api")]
        public.write_text(json.dumps({"last_check_at": "2026-11-20T10:00:00+05:00", "components": rows}))
        self.assertEqual(reg.deploy_check("platform", public, self.path, out=lines.append, sleep=lambda s: None), 0)
        rows[3]["status"] = "outage"
        public.write_text(json.dumps({"last_check_at": "2026-11-20T10:00:00+05:00", "components": rows}))
        self.assertEqual(reg.deploy_check("platform", public, self.path, out=lines.append, sleep=lambda s: None), 1)
        rows[3]["status"] = "unknown"  # not observed yet and the wait is over
        public.write_text(json.dumps({"last_check_at": "2026-11-20T10:00:00+05:00", "components": rows}))
        self.assertEqual(reg.deploy_check("platform", public, self.path, wait=0, out=lines.append,
                                          sleep=lambda s: None), 1)
