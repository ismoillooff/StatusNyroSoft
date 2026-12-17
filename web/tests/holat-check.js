/* Browser check of the Holat page against the live site, with status.json replaced in the
   browser only (page.route) — no service on the server is touched.

     PW_CORE=/path/to/playwright-core CHROME=/path/to/chrome-headless-shell \
       node web/tests/holat-check.js [https://status.nyrosoft.uz/]

   Scenarios: first render (skeleton -> tables), filters and search, keyboard (toggle, strip
   tooltip), a poll that changes one service (only that row highlights; focus and scroll
   stay), stale data, a failed poll (last good data stays), maintenance, a new project and a
   portless bot appearing, no-data history, reduced motion, language and theme kept, 320 px. */
"use strict";
const { chromium } = require(process.env.PW_CORE || "playwright-core");
const assert = require("node:assert/strict");

const SITE = process.argv[2] || "https://status.nyrosoft.uz/";
const results = [];
const check = async (name, fn) => {
  try { await fn(); results.push(["ok", name]); } catch (e) { results.push(["FAIL", `${name}: ${e.message.split("\n")[0]}`]); }
};

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const live = await (await fetch(new URL("status.json", SITE))).json();
  const fresh = () => {
    const doc = structuredClone(live);
    const now = new Date();
    doc.last_check_at = doc.generated_at = new Date(now.getTime() + 5 * 3600e3).toISOString().replace("Z", "+05:00").replace(/\.\d+/, "");
    return doc;
  };
  let doc = fresh();
  let failNext = false;
  const open = async (opts = {}) => {
    const context = await browser.newContext({ viewport: { width: opts.width || 1280, height: 900 }, reducedMotion: opts.reduced ? "reduce" : "no-preference" });
    const page = await context.newPage();
    page.errors = [];
    page.on("pageerror", (e) => page.errors.push(e.message));
    await page.clock.install();
    await page.route("**/status.json*", (route) => (failNext ? route.fulfill({ status: 502, body: "bad gateway" })
      : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(doc) })));
    await page.goto(SITE, { waitUntil: "networkidle" });
    await page.waitForSelector(".svc-wrap");
    return { page, context };
  };
  const poll = async (page) => { await page.clock.runFor(61_000); await page.waitForTimeout(400); };

  await check("first render: tables for every project, no skeleton left, no script errors", async () => {
    const { page, context } = await open();
    const groups = await page.$$eval(".proj:not(.skel)", (els) => els.map((e) => e.dataset.group));
    assert.deepEqual(groups, live.groups.filter((g) => live.components.some((c) => c.group === g.id)).map((g) => g.id));
    assert.equal(await page.$$eval(".svc-wrap", (els) => els.length), live.components.length);
    assert.equal(await page.$(".skel"), null);
    assert.equal(await page.getAttribute("#live", "data-live"), "live");
    assert.deepEqual(page.errors, []);
    await context.close();
  });

  await check("filters: search, kind chips, status, empty result", async () => {
    const { page, context } = await open();
    const visible = () => page.$$eval(".svc-wrap", (els) => els.filter((e) => !e.hidden).map((e) => e.dataset.id));
    await page.click('[data-key="kind-bot"]');
    const bots = live.components.filter((c) => c.kind === "bot").map((c) => c.id);
    assert.deepEqual(await visible(), bots);
    await page.click('[data-key="kind-all"]');
    await page.fill("#q", "con-dor api");
    assert.deepEqual(await visible(), ["condor-api"]);
    await page.fill("#q", "бот");
    assert.ok((await visible()).length >= 1, "Russian search finds bots");
    await page.fill("#q", "zzzz-nothing");
    assert.ok(await page.isVisible(".projects__empty"));
    await page.fill("#q", "");
    await page.selectOption("#status-filter", "problem");
    assert.deepEqual(await visible(), live.components.filter((c) => ["outage", "degraded"].includes(c.status)).map((c) => c.id));
    await context.close();
  });

  await check("keyboard: Enter opens details, arrows walk the strip with a tooltip, Esc closes it", async () => {
    const { page, context } = await open();
    const id = live.components[0].id;
    await page.focus(`[data-key="svc-${id}"]`);
    await page.keyboard.press("Enter");
    assert.equal(await page.getAttribute(`.svc-wrap[data-id="${id}"]`, "data-open"), "true");
    assert.ok(await page.isVisible(`#svc-${id} .checks__list`));
    await page.focus(`[data-key="strip-${id}"]`);
    await page.keyboard.press("ArrowLeft");
    assert.ok(await page.isVisible("#tip"));
    assert.match(await page.textContent("#tip"), /\d\d:\d\d–\d\d:\d\d/);
    await page.keyboard.press("Escape");
    assert.ok(await page.isHidden("#tip"));
    await page.focus(`[data-key="proj-${live.components[0].group}"]`);
    await page.keyboard.press("Enter");
    assert.equal(await page.getAttribute(`.proj[data-group="${live.components[0].group}"]`, "data-collapsed"), "true");
    await context.close();
  });

  await check("a poll that breaks one service: only its row highlights, banner turns red, focus and scroll stay", async () => {
    doc = fresh();
    const { page, context } = await open();
    const target = live.components.find((c) => c.kind === "api");
    const other = live.components.find((c) => c.id !== target.id && c.kind === "web");
    await page.focus(`[data-key="strip-${other.id}"]`);
    await page.evaluate(() => window.scrollTo(0, 600));
    const before = await page.evaluate(() => window.scrollY);
    doc = fresh();
    doc.components.find((c) => c.id === target.id).status = "outage";
    doc.overall = "partial_outage";
    await poll(page);
    assert.equal(await page.getAttribute(`.svc-wrap[data-id="${target.id}"] .pill`, "data-status"), "outage");
    const changed = await page.$$eval(".svc-wrap.is-changed", (els) => els.map((e) => e.dataset.id));
    assert.deepEqual(changed, [target.id]);
    assert.equal(await page.getAttribute("#banner", "data-tone"), "bad");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.key), `strip-${other.id}`);
    assert.equal(await page.evaluate(() => window.scrollY), before);
    assert.match(await page.textContent("#announce"), new RegExp(target.name.uz));
    await context.close();
  });

  await check("stale data: indicator says so, no 'all working' claim", async () => {
    doc = fresh();
    doc.last_check_at = "2026-01-01T00:00:00+05:00";
    const { page, context } = await open();
    assert.equal(await page.getAttribute("#live", "data-live"), "stale");
    assert.notEqual(await page.evaluate(() => document.body.dataset.overall), "operational");
    await context.close();
    doc = fresh();
  });

  await check("failed poll: last good data stays with its time, retry offered", async () => {
    doc = fresh();
    const { page, context } = await open();
    failNext = true;
    await poll(page);
    failNext = false;
    assert.equal(await page.getAttribute("#live", "data-live"), "failed");
    assert.equal(await page.$$eval(".svc-wrap", (els) => els.length), live.components.length);
    assert.ok(await page.isVisible('#banner [data-key="retry"]'));
    await context.close();
  });

  await check("maintenance, a new project with a portless bot and empty history appear without code changes", async () => {
    doc = fresh();
    doc.components[0].status = "maintenance";
    doc.groups.splice(doc.groups.length - 1, 0, { id: "newbot", kind: "standalone", name: { uz: "Yangi bot", ru: "Новый бот" }, description: { uz: "Mustaqil bot", ru: "Отдельный бот" }, url: null });
    const days = doc.days.map(() => null);
    doc.components.push({ id: "newbot-bot", group: "newbot", kind: "bot", status: "unknown", name: { uz: "Bot", ru: "Бот" },
      description: { uz: "Portsiz bot", ru: "Бот без порта" }, uptime: {}, days, recent: doc.components[0].recent.map(() => null),
      window24: [0, 0, 0, 0], probe: "service_unit", checks: [{ kind: "service_unit", state: null }, { kind: "telegram_link", state: null }],
      in_overall: true, monitoring_since: null, used_by: [] });
    doc.overall = "partial_unknown";
    const { page, context } = await open();
    assert.equal(await page.getAttribute(`.svc-wrap[data-id="${doc.components[0].id}"] .pill`, "data-status"), "maintenance");
    assert.ok(await page.isVisible('.proj[data-group="newbot"]'));
    assert.equal(await page.textContent('.svc-wrap[data-id="newbot-bot"] .cell--uptime strong'), "—");  // never 100% without data
    assert.notEqual(await page.evaluate(() => document.body.dataset.overall), "operational");
    await context.close();
    doc = fresh();
  });

  await check("reduced motion: no entry animation, no pulse", async () => {
    const { page, context } = await open({ reduced: true });
    assert.equal(await page.$(".enter"), null);
    const pulse = await page.evaluate(() => getComputedStyle(document.querySelector(".live__dot"), "::after").display);
    assert.equal(pulse, "none");
    await context.close();
  });

  await check("language and theme are kept after a reload", async () => {
    const { page, context } = await open();
    await page.click('[data-lang="ru"]');
    await page.click("#theme-toggle");
    const theme = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".svc-wrap");
    assert.equal(await page.evaluate(() => document.documentElement.lang), "ru");
    assert.equal(await page.textContent(".hero__title"), "Статус всех сервисов");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
    await context.close();
  });

  await check("320 px: no horizontal scroll, every row shows name, state and strip", async () => {
    const { page, context } = await open({ width: 320 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    const ok = await page.$$eval(".svc-wrap", (els) => els.every((e) => e.querySelector(".svc__title").offsetWidth > 0
      && e.querySelector(".pill").offsetWidth > 0 && e.querySelector(".cells--row").offsetWidth > 200));
    assert.ok(ok);
    await context.close();
  });

  await browser.close();
  for (const [mark, text] of results) console.log(`${mark === "ok" ? "✓" : "✗"} ${text}`);
  process.exit(results.some(([m]) => m !== "ok") ? 1 : 0);
})();
