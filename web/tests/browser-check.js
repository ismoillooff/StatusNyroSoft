// Browser regression check for status.edutester.uz on the synthetic fixtures (never production).
//
//   PW_CORE=/path/to/node_modules/playwright-core CHROME=/path/to/chrome \
//     node StatusEduTester.uz/tests/browser-check.js [screenshot-dir]
//
// Needs playwright-core and a Chromium binary; neither is a project dependency, so point
// PW_CORE and CHROME at a local copy. The page is served from disk through request
// interception, with the production CSP header. Prints one line per check, exits 1 on failure.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PW_CORE || "playwright-core");

const SITE = path.resolve(__dirname, "..");
const FIXTURES = path.join(__dirname, "fixtures");
const INDEX = JSON.parse(fs.readFileSync(path.join(FIXTURES, "index.json"), "utf8"));
const OUT = process.argv[2] || null;
const ORIGIN = "https://status.test";
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const EXPECT = {
  empty: "no_data", new_monitoring: "operational", normal: "operational", degraded: "degraded", outage: "partial_outage",
  major: "major_outage", partial_unknown: "partial_unknown", maintenance: "maintenance", stale: "stale", xss: "partial_outage",
};

let failures = 0;
const check = (ok, label, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${label}${extra ? ` — ${extra}` : ""}`); if (!ok) failures += 1; };

async function open(browser, scenario, { width = 1280, scheme = "light", lang = "uz", hash = "", reducedMotion = "no-preference", statusOverride } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, reducedMotion, hasTouch: width < 700 });
  const page = await context.newPage();
  const problems = [];
  page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("dialog", (d) => { problems.push(`dialog: ${d.message()}`); d.dismiss(); });
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", (e) => console.error(`CSP ${e.violatedDirective} ${e.blockedURI}`)));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/status.json") {
      if (statusOverride) return statusOverride(route);
      return route.fulfill({ status: 200, contentType: "application/json", body: fs.readFileSync(path.join(FIXTURES, `${scenario}.json`)) });
    }
    const file = path.join(SITE, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname));
    if (!file.startsWith(SITE) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ status: 200, body: fs.readFileSync(file), headers: { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "content-security-policy": CSP } });
  });
  await page.clock.install({ time: new Date(INDEX[scenario]) });
  await page.goto(`${ORIGIN}/?lang=${lang}${hash}`);
  await page.waitForSelector("body[data-overall]:not([data-overall='loading'])", { state: "attached" });
  await page.waitForTimeout(150);
  return { page, context, problems };
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });

  // 1. every scenario: banner state, no errors, no overflow (desktop and 320 px)
  for (const scenario of Object.keys(INDEX)) {
    for (const width of [1280, 320]) {
      const { page, context, problems } = await open(browser, scenario, { width });
      const state = await page.getAttribute("body", "data-overall");
      check(state === EXPECT[scenario], `${scenario} @${width}: overall ${state}`);
      const warned = await page.isVisible("#notice");
      const wantWarning = ["stale", "no_data"].includes(EXPECT[scenario]);
      check(warned === wantWarning, `${scenario} @${width}: warning line ${wantWarning ? "shown" : "absent"}`);
      check(!(await page.$("#banner")) && !(await page.$("text=Hozir faol hodisa yo'q")), `${scenario} @${width}: no banner, no "no active incident" line`);
      check(!problems.length, `${scenario} @${width}: console/CSP clean`, problems.join(" | "));
      const extra = await overflow(page);
      check(extra <= 0, `${scenario} @${width}: no horizontal scroll`, extra > 0 ? `${extra}px` : "");
      for (const lang of width === 1280 ? ["uz", "ru"] : []) {
        if (lang === "ru") await page.click("[data-lang='ru']");
        const raw = await page.evaluate(() => [...document.querySelectorAll("[data-i18n]")].filter((el) => el.textContent === el.dataset.i18n)
          .map((el) => el.dataset.i18n).concat((document.body.innerText.match(/\b(?:tab|banner|detail|svc|kpi|probe|slot|legend|period|kind|stat|line|fact|open|m)\.[a-zA-Z0-9]+/g) || [])));
        check(!raw.length, `${scenario} ${lang}: no raw text keys`, raw.join(", "));
      }
      await context.close();
    }
  }

  // 2. screenshots across widths, themes and languages
  if (OUT) fs.mkdirSync(OUT, { recursive: true });
  for (const [width, scheme, lang] of [[1440, "light", "uz"], [1280, "dark", "ru"], [768, "light", "ru"], [390, "dark", "uz"], [320, "light", "uz"]]) {
    for (const tab of ["holat", "tarix", "malumot"]) {
      const { page, context, problems } = await open(browser, "outage", { width, scheme, lang, hash: `#${tab}` });
      if (tab === "holat") await page.click(".svc >> nth=3");
      if (tab === "tarix") { await page.click("[data-key='period-30d']"); await page.waitForTimeout(50); }
      const extra = await overflow(page);
      check(extra <= 0 && !problems.length, `${tab} @${width} ${scheme} ${lang}: renders`, [extra > 0 ? `${extra}px overflow` : "", ...problems].filter(Boolean).join(" | "));
      if (OUT) await page.screenshot({ path: path.join(OUT, `${tab}-${width}-${scheme}-${lang}.png`), fullPage: true });
      await context.close();
    }
  }

  // 3. tabs: address, Back/Forward, unknown hash, keyboard, hidden panels hold no focus
  {
    const { page, context } = await open(browser, "normal", { hash: "#nonsense" });
    check(await page.isVisible("#panel-holat") && !(await page.isVisible("#panel-tarix")), "unknown hash falls back to Holat");
    await page.click("#tab-tarix");
    // hashchange fires after the click resolves; wait for it instead of racing it
    await page.waitForFunction(() => location.hash === "#tarix" && !document.getElementById("panel-tarix").hidden, null, { timeout: 3000 }).catch(() => {});
    check(await page.isVisible("#panel-tarix") && page.url().endsWith("#tarix"), "tab click sets #tarix");
    await page.click("#tab-malumot");
    await page.goBack();
    check(page.url().endsWith("#tarix") && await page.isVisible("#panel-tarix"), "Back returns to Tarix");
    await page.goForward();
    check(await page.isVisible("#panel-malumot"), "Forward returns to Ma'lumot");
    await page.reload();
    await page.waitForSelector("body[data-overall]:not([data-overall='loading'])", { state: "attached" });
    check(await page.isVisible("#panel-malumot"), "reload keeps the tab");
    await page.focus("#tab-malumot");
    await page.keyboard.press("ArrowLeft");
    check(page.url().endsWith("#tarix") && await page.evaluate(() => document.activeElement.id) === "tab-tarix", "arrow keys move between tabs");
    const hiddenFocusable = await page.evaluate(() => [...document.querySelectorAll("[role=tabpanel][hidden] a, [role=tabpanel][hidden] button")]
      .filter((el) => el.offsetParent !== null).length);
    check(hiddenFocusable === 0, "hidden panels expose no focusable elements");
    const selected = await page.$$eval("[role=tab]", (tabs) => tabs.map((t) => `${t.id}:${t.getAttribute("aria-selected")}:${t.tabIndex}`));
    check(selected.join() === "tab-holat:false:-1,tab-tarix:true:0,tab-malumot:false:-1", "aria-selected and roving tabindex", selected.join());
    await context.close();
  }

  // 4. a refresh keeps the open service, filters, tab and focus
  {
    const { page, context } = await open(browser, "outage");
    await page.focus("[data-key='svc-api']");
    await page.keyboard.press("Enter");
    await page.evaluate(() => { location.hash = "tarix"; });
    await page.click("[data-key='period-7d']");
    await page.selectOption("[data-key='service-filter']", "api");
    await page.evaluate(() => { location.hash = "holat"; });
    await page.focus("[data-key='svc-api']");
    const scroll = await page.evaluate(() => window.scrollY);
    await page.clock.runFor(61_000); // one poll
    await page.waitForTimeout(150);
    check(await page.getAttribute("[data-key='svc-api']", "aria-expanded") === "true", "open service survives a refresh");
    check(await page.evaluate(() => document.activeElement.dataset.key) === "svc-api", "focus survives a refresh");
    check(Math.abs((await page.evaluate(() => window.scrollY)) - scroll) < 4, "scroll survives a refresh");
    await page.evaluate(() => { location.hash = "tarix"; });
    check(await page.getAttribute("[data-key='period-7d']", "aria-pressed") === "true"
      && await page.$eval("[data-key='service-filter']", (s) => s.value) === "api", "filters survive a refresh");
    await context.close();
  }

  // 5. failures: fetch error keeps data but never confirms green; broken JSON; partial payload
  {
    let fail = false;
    const { page, context } = await open(browser, "normal", { statusOverride: (route) => (fail
      ? route.fulfill({ status: 503, body: "" })
      : route.fulfill({ status: 200, contentType: "application/json", body: fs.readFileSync(path.join(FIXTURES, "normal.json")) })) });
    fail = true;
    await page.clock.runFor(61_000);
    await page.waitForTimeout(150);
    check(await page.getAttribute("body", "data-overall") === "fetch_failed", "failed refresh is not green");
    check(await page.isVisible(".svc"), "last data stays visible after a failed refresh");
    await context.close();
    const broken = await open(browser, "normal", { statusOverride: (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{not json" }) });
    check(await broken.page.getAttribute("body", "data-overall") === "error", "broken JSON shows an error, not green");
    await broken.context.close();
    const partial = await open(browser, "normal", { statusOverride: (route) => route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ overall: "operational", last_check_at: INDEX.normal, components: [{ id: "api", status: "weird" }] }) }) });
    check(await partial.page.getAttribute("body", "data-overall") === "partial_unknown" && !partial.problems.length, "partial payload with an unknown status is not green");
    await partial.context.close();
  }

  // 6. hostile incident text stays text
  {
    const { page, context, problems } = await open(browser, "xss");
    const injected = await page.evaluate(() => document.querySelectorAll("img[src='x'], #incidents script, #incidents b").length);
    const shown = await page.textContent("#incidents");
    check(injected === 0 && shown.includes("<img src=x") && !problems.some((p) => p.startsWith("dialog")), "incident HTML is shown as text");
    await context.close();
  }

  // 7. deep link opens the incident in Tarix; tooltips by keyboard and tap stay on screen
  {
    const doc = JSON.parse(fs.readFileSync(path.join(FIXTURES, "outage.json"), "utf8"));
    const past = doc.incidents.history[0];
    const { page, context } = await open(browser, "outage", { hash: `#incident-${past.id}` });
    check(await page.isVisible("#panel-tarix") && await page.$eval(`[data-incident='${past.id}']`, (d) => d.open), "#incident-<id> opens it in Tarix");
    await page.focus("[data-key='days-api-90d']").catch(() => {});
    await context.close();
    const phone = await open(browser, "outage", { width: 390, hash: "#tarix" });
    await phone.page.click("[data-key='period-7d']");
    const cells = await phone.page.$("[data-key='days-api-7d']");
    await cells.scrollIntoViewIfNeeded();
    const box = await cells.boundingBox();
    await phone.page.touchscreen.tap(box.x + box.width - 2, box.y + box.height / 2);
    const tip = await phone.page.$eval("#tip", (el) => { const r = el.getBoundingClientRect(); return { hidden: el.hidden, left: r.left, right: r.right, vw: innerWidth }; });
    check(!tip.hidden && tip.left >= 0 && tip.right <= tip.vw, "tap shows a tooltip inside the screen", JSON.stringify(tip));
    await phone.page.focus("[data-key='days-api-7d']");
    await phone.page.keyboard.press("ArrowLeft");
    check(!(await phone.page.$eval("#tip", (el) => el.hidden)), "arrow keys move the tooltip");
    await phone.context.close();
  }

  // 8. reduced motion
  {
    const { page, context } = await open(browser, "normal", { reducedMotion: "reduce" });
    const duration = await page.$eval(".svc__chev", (el) => getComputedStyle(el).transitionDuration);
    check(duration === "0.001s", "reduced motion shortens transitions", duration);
    await context.close();
  }

  await browser.close();
  console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
