/* status.nyrosoft.uz — the data rules of the page, without any DOM.
   Loaded as a classic script before app.js (window.StatusModel) and required by
   the Node tests (assets/model.test.js, `node --test`). The rules are written down
   in docs/status-page/RULES.md; keep both in step. */
(function (root) {
  "use strict";

  const DAY_S = 86400;
  const DEFAULT_STALE_S = 210; // statuspage.STALE_AFTER: 3 intervals + 30 s
  const COMPONENT_STATUS = ["operational", "degraded", "outage", "maintenance", "unknown"];
  const OVERALL = ["operational", "degraded", "partial_outage", "major_outage", "maintenance", "unknown"];
  const PERIODS = { "24h": 1, "7d": 7, "30d": 30, "90d": 90 };
  const SLOT_STATES = ["up", "degraded", "down", "maint"];

  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const str = (v) => (typeof v === "string" ? v : null);
  const pair = (v) => (isObj(v) ? { uz: String(v.uz ?? v.ru ?? ""), ru: String(v.ru ?? v.uz ?? "") } : { uz: "", ru: "" });
  /** Only absolute https links reach an href; anything else (javascript:, data:, relative) is dropped. */
  const safeUrl = (v) => (typeof v === "string" && /^https:\/\/[^\s"<>]+$/.test(v) ? v : null);
  const KINDS = ["web", "api", "bot", "agent", "worker", "scheduled", "backup", "infra"];
  /** Filter chips on the Holat page -> component kinds they show. */
  const KIND_FILTERS = { all: KINDS, web: ["web"], api: ["api"], bot: ["bot"], agent: ["agent"], worker: ["worker"],
    jobs: ["scheduled", "backup"], infra: ["infra"] };
  const time = (iso) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };

  function normalizeDay(day) {
    if (!Array.isArray(day) || day.length < 4) return null;
    const v = day.slice(0, 4).map((x) => Math.max(0, num(x) ?? 0));
    return v;
  }

  function normalizeIncident(raw) {
    if (!isObj(raw)) return null;
    const id = num(raw.id);
    if (id == null || !time(raw.started)) return null;
    const kind = ["auto", "manual", "maintenance"].includes(raw.kind) ? raw.kind : "manual";
    const impact = ["minor", "major", "maintenance"].includes(raw.impact) ? raw.impact : kind === "maintenance" ? "maintenance" : "major";
    const updates = (Array.isArray(raw.updates) ? raw.updates : [])
      .filter((u) => isObj(u) && time(u.at))
      .map((u) => ({ at: u.at, status: String(u.status || ""), body: pair(u.body) }))
      .sort((a, b) => time(a.at) - time(b.at)); // oldest first: read top to bottom
    const item = {
      id, kind, impact, status: String(raw.status || ""), title: pair(raw.title),
      components: Array.isArray(raw.components) ? raw.components.filter((c) => typeof c === "string") : [],
      started: raw.started, ended: time(raw.ended) ? raw.ended : null, updates,
    };
    if (kind === "maintenance") {
      item.phase = ["scheduled", "in_progress", "completed", "cancelled"].includes(raw.phase) ? raw.phase : "scheduled";
    }
    return item;
  }

  /** Validate status.json. Throws when it cannot be used at all; otherwise fills gaps with
      "unknown"/null, never with a healthy default. */
  function normalize(raw) {
    if (!isObj(raw) || !Array.isArray(raw.components)) throw new Error("status.json: no components");
    const days = Array.isArray(raw.days) ? raw.days.filter((d) => typeof d === "string") : [];
    const components = raw.components.filter((c) => isObj(c) && typeof c.id === "string").map((c) => ({
      id: c.id,
      group: str(c.group) || "other",
      name: pair(c.name),
      description: pair(c.description),
      status: COMPONENT_STATUS.includes(c.status) ? c.status : "unknown",
      since: time(c.since) ? c.since : null,
      uptime: isObj(c.uptime) ? { h24: num(c.uptime.h24), d7: num(c.uptime.d7), d30: num(c.uptime.d30), d90: num(c.uptime.d90) } : {},
      latency_today_ms: num(c.latency_today_ms),
      days: days.map((_, i) => normalizeDay(Array.isArray(c.days) ? c.days[i] : null)),
      recent: Array.isArray(c.recent) ? c.recent.map((s) => (SLOT_STATES.includes(s) ? s : null)) : null,
      window24: Array.isArray(c.window24) ? normalizeDay(c.window24) : null,
      probe: str(c.probe),
      checks: (Array.isArray(c.checks) ? c.checks : []).filter(isObj)
        .map((k) => ({ kind: str(k.kind) || "unknown", state: ["up", "degraded", "down"].includes(k.state) ? k.state : null })),
      icon: str(c.icon),
      kind: KINDS.includes(c.kind) ? c.kind : "web",
      criticality: ["critical", "normal", "low"].includes(c.criticality) ? c.criticality : "normal",
      used_by: (Array.isArray(c.used_by) ? c.used_by : []).filter((v) => typeof v === "string"),
      monitoring_since: time(c.monitoring_since) ? c.monitoring_since : null,
      in_overall: c.in_overall !== false,
    }));
    const incidents = isObj(raw.incidents) ? raw.incidents : {};
    const list = (key) => (Array.isArray(incidents[key]) ? incidents[key] : []).map(normalizeIncident).filter(Boolean);
    const groups = (Array.isArray(raw.groups) ? raw.groups : []).filter((g) => isObj(g) && typeof g.id === "string")
      .map((g) => ({ id: g.id, name: pair(g.name), description: pair(g.description), url: safeUrl(g.url),
        kind: ["project", "standalone", "shared"].includes(g.kind) ? g.kind : "project" }));
    for (const c of components) if (!groups.some((g) => g.id === c.group)) groups.push({ id: c.group, name: { uz: c.group, ru: c.group }, description: pair(null), url: null, kind: "project" });
    const planned = (Array.isArray(raw.planned) ? raw.planned : []).filter((c) => isObj(c) && typeof c.id === "string")
      .map((c) => ({ id: c.id, group: str(c.group) || "", name: pair(c.name), description: pair(c.description), kind: KINDS.includes(c.kind) ? c.kind : "web" }));
    const site = isObj(raw.site) ? { name: str(raw.site.name) || "NyroSoft", url: safeUrl(raw.site.url), home: safeUrl(raw.site.home) } : null;
    return {
      schema: num(raw.schema) ?? 1,
      generated_at: time(raw.generated_at) ? raw.generated_at : null,
      last_check_at: time(raw.last_check_at) ? raw.last_check_at : null,
      interval_s: num(raw.interval_s) ?? 60,
      stale_after_s: num(raw.stale_after_s) ?? DEFAULT_STALE_S,
      monitoring_since: time(raw.monitoring_since) ? raw.monitoring_since : null,
      running_since: time(raw.running_since) ? raw.running_since : null,
      last_deploy_at: time(raw.last_deploy_at) ? raw.last_deploy_at : null,
      overall: OVERALL.includes(raw.overall) ? raw.overall : "unknown",
      days, site, groups, components, planned,
      latency: isObj(raw.latency) ? raw.latency : {},
      recent: isObj(raw.recent) ? raw.recent : null,
      checks_total: num(raw.checks_total),
      infrastructure: isObj(raw.infrastructure) ? raw.infrastructure : {},
      incidents: { active: list("active"), scheduled: list("scheduled"), history: list("history") },
    };
  }

  const staleAfterMs = (doc) => (num(doc && doc.stale_after_s) ?? DEFAULT_STALE_S) * 1000;
  /** Judged by the last probe, never by generated_at: a re-exported file is not a new check. */
  function isStale(doc, now) {
    const last = time(doc && doc.last_check_at);
    return last == null || now - last > staleAfterMs(doc);
  }

  /** What the banner says. See RULES.md, "Overall state". */
  function overallView(doc, { now, fetchFailed = false, error = false } = {}) {
    if (!doc) return { state: error ? "error" : "loading", unknown: [], affected: [] };
    const counted = doc.components.filter((c) => c.in_overall);
    const unknown = counted.filter((c) => c.status === "unknown").map((c) => c.id);
    const affected = counted.filter((c) => ["outage", "degraded", "maintenance"].includes(c.status)).map((c) => c.id);
    if (isStale(doc, now)) return { state: doc.last_check_at ? "stale" : "no_data", unknown, affected };
    if (fetchFailed) return { state: "fetch_failed", unknown, affected };
    let state = doc.overall;
    if (state === "unknown") state = counted.length && unknown.length === counted.length ? "no_data" : "partial_unknown";
    // an older monitor did not withhold "operational" while a service was unknown
    if (state === "operational" && unknown.length) state = "partial_unknown";
    return { state, unknown, affected };
  }

  function dayTone(day) {
    if (!day) return "nodata";
    const [up, slow, down, maint] = day;
    const total = up + slow + down;
    if (total <= 0) return maint > 0 ? "maint" : "nodata";
    const uptime = (up + slow) / total;
    if (down === 0 && slow / total < 0.02) return maint > total ? "maint" : "ok";
    if (down <= 120) return "soft";
    if (uptime >= 0.99) return "warn";
    if (uptime >= 0.95) return "partial";
    return "bad";
  }
  const slotTone = (slot) => ({ up: "ok", degraded: "warn", down: "bad", maint: "maint" }[slot] || "nodata");

  const uptimeOf = (seconds) => {
    if (!seconds) return null;
    const [up, slow, down] = seconds;
    return up + slow + down > 0 ? (100 * (up + slow)) / (up + slow + down) : null;
  };
  const sum = (days) => days.reduce((acc, d) => (d ? acc.map((v, i) => v + d[i]) : acc), [0, 0, 0, 0]);

  /** Length of the selected period in seconds, counted to `now`; today is partial. */
  function periodSeconds(doc, period, now) {
    if (period === "24h") return DAY_S;
    const n = PERIODS[period] || 90;
    const today = doc.days[doc.days.length - 1];
    const midnight = today ? Date.parse(`${today}T00:00:00+05:00`) : now;
    return (n - 1) * DAY_S + Math.max(0, Math.min(DAY_S, (now - midnight) / 1000));
  }

  /** Seconds [up, slow, down, maint] of one component in the period, and what they mean. */
  function periodStats(doc, component, period, now) {
    const seconds = period === "24h" ? (component.window24 || null)
      : sum(component.days.slice(-(PERIODS[period] || 90)));
    const total = periodSeconds(doc, period, now);
    const observed = seconds ? seconds.reduce((a, b) => a + b, 0) : 0;
    return {
      seconds, uptime: uptimeOf(seconds), observed, total,
      coverage: total > 0 ? Math.min(1, observed / total) : 0,
      down: seconds ? seconds[2] : 0, slow: seconds ? seconds[1] : 0, maint: seconds ? seconds[3] : 0,
      unobserved: Math.max(0, total - observed),
    };
  }

  /** Worst availability among the services (not an average): the honest one-number summary. */
  function worstUptime(doc, period, now, ids) {
    let worst = null;
    for (const c of doc.components) {
      if (ids && !ids.includes(c.id)) continue;
      const stats = periodStats(doc, c, period, now);
      if (stats.uptime == null) continue;
      if (!worst || stats.uptime < worst.uptime) worst = { id: c.id, uptime: stats.uptime };
    }
    return worst;
  }

  function periodStart(doc, period, now) {
    if (period === "24h") return now - DAY_S * 1000;
    const n = PERIODS[period] || 90;
    const first = doc.days[Math.max(0, doc.days.length - n)];
    return first ? Date.parse(`${first}T00:00:00+05:00`) : now - n * DAY_S * 1000;
  }

  /** Incidents that overlap the period, filtered by service and kind (all | major | minor | maintenance). */
  function incidentsIn(doc, period, { service = "", kind = "all" } = {}, now) {
    const from = periodStart(doc, period, now);
    return [...doc.incidents.active, ...doc.incidents.history].filter((i) => {
      if (i.kind === "maintenance" && i.phase === "cancelled") return false;
      if (service && !i.components.includes(service)) return false;
      if (kind !== "all" && i.impact !== kind) return false;
      const end = i.ended ? time(i.ended) : now;
      return end >= from && time(i.started) <= now;
    }).sort((a, b) => time(b.started) - time(a.started));
  }

  /** Index of the first day that monitoring saw; days before it were not observed at all. */
  function firstObservedDay(doc) {
    if (!doc.monitoring_since) return doc.days.length;
    const t = time(doc.monitoring_since) + 5 * 3600 * 1000;
    const d = new Date(t);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    const index = doc.days.indexOf(key);
    return index < 0 ? (key < (doc.days[0] || "") ? 0 : doc.days.length) : index;
  }

  /** Time since monitoring began, capped by the period (what "observed period" means on the page). */
  function observedSpan(doc, now) {
    const since = time(doc.monitoring_since);
    return since == null ? null : Math.max(0, now - since);
  }

  /** p50/p95/p99 only from enough raw samples; null otherwise (no estimate from slot medians). */
  function latencyStats(doc, id) {
    const stats = doc.latency && isObj(doc.latency.stats) ? doc.latency.stats[id] : null;
    if (!isObj(stats)) return { n: 0, p50: null, p95: null, p99: null, min: null, enough: false };
    const out = { n: num(stats.n) ?? 0, p50: num(stats.p50), p95: num(stats.p95), p99: num(stats.p99), min: num(stats.min) };
    out.enough = out.p50 != null;
    return out;
  }

  /** First moment a component was observed: its own start, else the monitor's (older files). */
  const componentSince = (doc, component) => time(component.monitoring_since) ?? time(doc.monitoring_since);

  /** Status filter on the Holat page. "problem" = a confirmed outage or slowness. */
  const STATUS_FILTERS = {
    all: () => true,
    problem: (c) => c.status === "outage" || c.status === "degraded",
    operational: (c) => c.status === "operational",
    unknown: (c) => c.status === "unknown",
    maintenance: (c) => c.status === "maintenance",
  };

  /** Does the component pass the search text, kind chip and status filter? Search covers both
      languages of the name, description and project, so "бот" and "bot" both find bots. */
  function matches(doc, component, { q = "", kind = "all", status = "all" } = {}) {
    if (!(KIND_FILTERS[kind] || KINDS).includes(component.kind)) return false;
    if (!(STATUS_FILTERS[status] || STATUS_FILTERS.all)(component)) return false;
    const needle = q.trim().toLocaleLowerCase();
    if (!needle) return true;
    const group = doc.groups.find((g) => g.id === component.group);
    const hay = [component.id, component.name.uz, component.name.ru, component.description.uz, component.description.ru,
      group && group.name.uz, group && group.name.ru].join(" ").toLocaleLowerCase();
    return needle.split(/\s+/).every((word) => hay.includes(word));
  }

  const RANK = { operational: 0, maintenance: 1, unknown: 2, degraded: 3, outage: 4 };
  /** A project's state: the worst of the components that count; unknown is never "operational". */
  function groupStatus(doc, groupId) {
    const members = doc.components.filter((c) => c.group === groupId);
    const counted = members.filter((c) => c.in_overall);
    const pool = counted.length ? counted : members;
    if (!pool.length) return "unknown";
    return pool.reduce((acc, c) => ((RANK[c.status] ?? 2) > (RANK[acc] ?? 0) ? c.status : acc), "operational");
  }

  /** Next poll delay: steady 60 s, backing off after failures (15 s, 30 s, 60 s, 120 s, 300 s). */
  function nextDelay(failures, steady = 60000) {
    if (!failures) return steady;
    return Math.min(300000, 15000 * 2 ** Math.min(failures - 1, 5));
  }

  const api = {
    normalize, isStale, staleAfterMs, overallView, dayTone, slotTone, uptimeOf, periodSeconds, periodStats,
    worstUptime, incidentsIn, periodStart, firstObservedDay, observedSpan, latencyStats, nextDelay, PERIODS,
    componentSince, matches, groupStatus, KINDS, KIND_FILTERS, STATUS_FILTERS,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  root.StatusModel = api;
})(typeof window !== "undefined" ? window : globalThis);
