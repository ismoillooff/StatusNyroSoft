// node --test StatusEduTester.uz/tests/   — the page's data rules (assets/model.js) on the
// synthetic fixtures from deploy/ubuntu/status/make_fixtures.py. No production data.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const M = require("../assets/model.js");

const dir = path.join(__dirname, "fixtures");
const index = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
const load = (name) => ({ doc: M.normalize(JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), "utf8"))), now: Date.parse(index[name]) });
const view = (name, extra = {}) => { const { doc, now } = load(name); return M.overallView(doc, { now, ...extra }); };

test("each scenario gets its own banner state", () => {
  assert.equal(view("normal").state, "operational");
  assert.equal(view("new_monitoring").state, "operational");
  assert.equal(view("degraded").state, "degraded");
  assert.equal(view("outage").state, "partial_outage");
  assert.equal(view("major").state, "major_outage");
  assert.equal(view("maintenance").state, "maintenance");
  assert.equal(view("partial_unknown").state, "partial_unknown");
  assert.deepEqual(view("partial_unknown").unknown, ["bot"]);
  assert.equal(view("stale").state, "stale");
  assert.equal(view("empty").state, "no_data");
  assert.equal(M.overallView(null, { now: 0 }).state, "loading");
  assert.equal(M.overallView(null, { now: 0, error: true }).state, "error");
});

test("a failed refresh never confirms green, even with fresh-looking data", () => {
  assert.equal(view("normal", { fetchFailed: true }).state, "fetch_failed");
});

test("staleness is judged by last_check_at and the published contract, not generated_at", () => {
  const { doc, now } = load("normal");
  assert.equal(doc.stale_after_s, 210);
  assert.equal(M.isStale(doc, now + 200_000), false);
  assert.equal(M.isStale(doc, now + 211_000), true);
  const regenerated = { ...doc, generated_at: new Date(now + 600_000).toISOString() };
  assert.equal(M.isStale(regenerated, now + 600_000), true);
  assert.equal(M.isStale({ ...doc, stale_after_s: undefined }, now + 200_000), false); // fallback 210 s
});

test("an older monitor that said operational with an unknown service is corrected", () => {
  const { doc, now } = load("partial_unknown");
  assert.equal(M.overallView({ ...doc, overall: "operational" }, { now }).state, "partial_unknown");
});

test("backups do not decide the banner", () => {
  const { doc, now } = load("normal");
  doc.components.find((c) => c.id === "backups").status = "unknown";
  assert.equal(M.overallView(doc, { now }).state, "operational");
});

test("bad payloads never default to healthy", () => {
  assert.throws(() => M.normalize(null));
  assert.throws(() => M.normalize({ overall: "operational" }));
  const doc = M.normalize({ overall: "great", components: [{ id: "api", status: "fine", days: [[1, 2]] }], days: ["2026-11-16"] });
  assert.equal(doc.overall, "unknown");
  assert.equal(doc.components[0].status, "unknown");
  assert.deepEqual(doc.components[0].days, [null]);
  assert.deepEqual(doc.incidents, { active: [], scheduled: [], history: [] });
  assert.equal(M.overallView(doc, { now: Date.now() }).state, "no_data"); // no last_check_at
  assert.deepEqual(doc.groups.map((g) => g.id), ["other"]);
});

test("incident text stays text and updates read oldest first", () => {
  const { doc } = load("xss");
  const manual = doc.incidents.active.find((i) => i.kind === "manual");
  assert.match(manual.title.uz, /<img src=x/); // kept verbatim; app.js only ever sets textContent
  assert.equal(manual.title.ru, manual.title.uz); // Russian falls back to Uzbek
  const auto = load("normal").doc.incidents.history.find((i) => i.kind === "auto" && i.updates.length > 1);
  const times = auto.updates.map((u) => Date.parse(u.at));
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

test("a new monitor does not claim 90 days", () => {
  const { doc, now } = load("new_monitoring");
  const api = doc.components.find((c) => c.id === "api");
  const stats = M.periodStats(doc, api, "90d", now);
  assert.equal(stats.observed, 5 * 60); // the first sample books no time
  assert.ok(stats.coverage < 0.001);
  assert.equal(stats.uptime, 100);
  assert.equal(M.firstObservedDay(doc), doc.days.length - 1);
  assert.equal(api.days.filter(Boolean).length, 1); // the days before are null, not 0 % or 100 %
});

test("no data is null, not 0 % or 100 %", () => {
  const { doc, now } = load("empty");
  for (const c of doc.components) {
    assert.equal(M.periodStats(doc, c, "24h", now).uptime, null);
    assert.equal(M.periodStats(doc, c, "90d", now).uptime, null);
  }
  assert.equal(M.worstUptime(doc, "30d", now), null);
});

test("periods use their own data: 24 h from the 24 h window, days from the daily table", () => {
  const { doc, now } = load("outage");
  const api = doc.components.find((c) => c.id === "api");
  const day = M.periodStats(doc, api, "24h", now);
  assert.equal(day.down, 4 * 60);
  assert.equal(day.seconds, api.window24);
  const month = M.periodStats(doc, api, "30d", now);
  assert.ok(month.down >= 1800 + 4 * 60); // the past outage of the history plus today's
  assert.ok(month.total > 29 * 86400 && month.total <= 30 * 86400);
  const worst = M.worstUptime(doc, "24h", now);
  assert.ok(["api", "centers"].includes(worst.id));
});

test("maintenance time is not downtime", () => {
  const { doc, now } = load("maintenance");
  const api = doc.components.find((c) => c.id === "api");
  const day = M.periodStats(doc, api, "24h", now);
  assert.equal(day.down, 0);
  assert.ok(day.maint >= 4 * 60);
  assert.equal(day.uptime, 100);
});

test("only maintenance or nothing in the period gives no uptime (no division by zero)", () => {
  assert.equal(M.uptimeOf([0, 0, 0, 3600]), null);
  assert.equal(M.uptimeOf([0, 0, 0, 0]), null);
  assert.equal(M.uptimeOf(null), null);
});

test("incident filters follow period, service and kind", () => {
  const { doc, now } = load("outage");
  assert.equal(M.incidentsIn(doc, "24h", {}, now).length, 1);
  assert.equal(M.incidentsIn(doc, "30d", {}, now).length, 4);
  assert.equal(M.incidentsIn(doc, "30d", { service: "app" }, now).length, 1);
  assert.equal(M.incidentsIn(doc, "30d", { kind: "maintenance" }, now).length, 1);
  assert.equal(M.incidentsIn(doc, "30d", { kind: "major", service: "bot" }, now).length, 0);
});

test("Tashkent days: a day starts at 00:00 UTC+5", () => {
  const { doc, now } = load("normal");
  const start = M.periodStart(doc, "7d", now);
  assert.equal(new Date(start).toISOString().slice(11, 16), "19:00"); // 00:00 in Tashkent
  const seconds = M.periodSeconds(doc, "7d", now);
  assert.equal(seconds, 6 * 86400 + (10 * 3600 + 59 * 60)); // to 10:59 today
});

test("percentiles only from enough raw samples", () => {
  assert.equal(M.latencyStats(load("new_monitoring").doc, "api").enough, false);
  const normal = M.latencyStats(load("normal").doc, "api");
  assert.equal(normal.enough, true);
  assert.ok(normal.p50 <= normal.p95 && normal.p95 <= normal.p99);
  assert.equal(M.latencyStats(load("normal").doc, "bot").n, 0);
});

test("polling backs off after failures and returns to steady", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map((f) => M.nextDelay(f)), [60000, 15000, 30000, 60000, 120000, 240000, 300000]);
});

// ---- NyroSoft: kinds, filters, project state, per-component start ----
test("filters: search in both languages and the project name, kind chips, status", () => {
  const doc = M.normalize({
    days: ["2026-11-20"],
    groups: [{ id: "p", name: { uz: "EduTester", ru: "EduTester" } }, { id: "s", name: { uz: "Server", ru: "Сервер" }, kind: "shared" }],
    components: [
      { id: "bot", group: "p", kind: "bot", status: "operational", name: { uz: "Telegram bot", ru: "Телеграм-бот" }, description: { uz: "", ru: "" } },
      { id: "api", group: "p", kind: "api", status: "outage", name: { uz: "API", ru: "API" }, description: { uz: "", ru: "" } },
      { id: "nginx", group: "s", kind: "infra", status: "unknown", name: { uz: "Veb-server", ru: "Веб-сервер" }, description: { uz: "", ru: "" } },
      { id: "copy", group: "p", kind: "backup", status: "operational", in_overall: false, name: { uz: "Zaxira", ru: "Копии" }, description: { uz: "", ru: "" } },
    ],
  });
  const ids = (f) => doc.components.filter((c) => M.matches(doc, c, f)).map((c) => c.id);
  assert.deepEqual(ids({ q: "телеграм" }), ["bot"]);
  assert.deepEqual(ids({ q: "edutester api" }), ["api"]);
  assert.deepEqual(ids({ q: "сервер" }), ["nginx"]);
  assert.deepEqual(ids({ kind: "bot" }), ["bot"]);
  assert.deepEqual(ids({ kind: "jobs" }), ["copy"]);
  assert.deepEqual(ids({ status: "problem" }), ["api"]);
  assert.deepEqual(ids({ status: "unknown" }), ["nginx"]);
  assert.equal(M.groupStatus(doc, "p"), "outage");      // the worst counted component
  assert.equal(M.groupStatus(doc, "s"), "unknown");     // unknown is never "operational"
  assert.equal(doc.groups[1].kind, "shared");
});

test("unknown kinds and unsafe links are not trusted", () => {
  const doc = M.normalize({
    days: [], groups: [{ id: "p", name: { uz: "P", ru: "P" }, url: "javascript:alert(1)" }],
    components: [{ id: "x", group: "p", kind: "robot", status: "operational", checks: [{ kind: "telegram_link", state: "maybe" }] }],
  });
  assert.equal(doc.components[0].kind, "web");
  assert.equal(doc.components[0].checks[0].state, null);
  assert.equal(doc.groups[0].url, null);
});

test("a component added later starts at its own first observation, not the monitor's", () => {
  const doc = M.normalize({
    days: ["2026-11-20"], monitoring_since: "2026-11-01T00:00:00+05:00",
    components: [{ id: "new", status: "operational", monitoring_since: "2026-11-20T10:00:00+05:00" }, { id: "old", status: "operational" }],
  });
  assert.equal(M.componentSince(doc, doc.components[0]), Date.parse("2026-11-20T10:00:00+05:00"));
  assert.equal(M.componentSince(doc, doc.components[1]), Date.parse("2026-11-01T00:00:00+05:00"));
});
