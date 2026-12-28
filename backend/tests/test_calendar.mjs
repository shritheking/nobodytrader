import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";

const { default: calHandler, __resetCalendarCacheForTests } = await import("../../api/calendar.js");

function makeRes() {
  return {
    _s: 200, _h: {}, _body: null,
    status(c) { this._s = c; return this; },
    setHeader(k, v) { this._h[k.toLowerCase()] = v; },
    end(b = "") { this._body = b; return this; },
    json(o) { this._body = o; return this; },
  };
}

// 1. Validation: bad date format & reversed range
{
  __resetCalendarCacheForTests();
  const r1 = makeRes();
  await calHandler({ method: "GET", url: "/api/calendar?from=2026/12/01", headers: {} }, r1);
  assert(r1._s === 400 && r1._body.error === "invalid_date", "Expected 400 invalid_date");

  const r2 = makeRes();
  await calHandler({ method: "GET", url: "/api/calendar?from=2026-12-20&to=2026-12-10", headers: {} }, r2);
  assert(r2._s === 400 && r2._body.error === "invalid_range", "Expected 400 invalid_range");
}

// 2. Primary ForexFactory mapping, dedupe, invalid-date filtering & cache HIT
const origFetch = globalThis.fetch;
const todayIso = new Date().toISOString().slice(0, 10) + "T12:30:00.000Z";
let ffMode = "ok";
let tvMode = "ok";
globalThis.fetch = async (url) => {
  const s = String(url);
  if (s.includes("faireconomy.media")) {
    if (ffMode === "429") return new Response("rate limited", { status: 429 });
    if (ffMode === "fail") throw new Error("network down");
    return new Response(JSON.stringify([
      { title: "US CPI y/y", country: "USD", date: todayIso, impact: "High", actual: "2.5%", forecast: "2.4%", previous: "2.6%" },
      { title: "US CPI y/y", country: "USD", date: todayIso, impact: "High", actual: "2.5%", forecast: "2.4%", previous: "2.6%" },
      { title: "Bad Date Event", country: "EUR", date: "not-a-date", impact: "Low" },
      { title: "BoJ Rate Decision", country: "JPY", date: todayIso, impact: "Medium", actual: "", forecast: "0.25%", previous: "0.25%" },
    ]), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (s.includes("economic-calendar.tradingview.com")) {
    if (tvMode === "fail") return new Response("error", { status: 503 });
    return new Response(JSON.stringify({
      result: [
        { title: "ECB Statement", currency: "EUR", date: todayIso, importance: 1, actual: 3.0, unit: "%", forecast: 3.0, previous: 3.25 },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return origFetch(url);
};

try {
  __resetCalendarCacheForTests();
  const rMiss = makeRes();
  await calHandler({ method: "GET", url: "/api/calendar", headers: {} }, rMiss);
  assert(rMiss._s === 200 && rMiss._body.ok && rMiss._body.source === "forexfactory", "Expected FF 200");
  assert(rMiss._h["x-calendar-cache"] === "MISS", "Expected MISS");
  assert(rMiss._body.stale === false, "Fresh response must have stale:false");
  assert(rMiss._body.events.length === 2, `Expected deduped/valid 2 events, got ${rMiss._body.events.length}`);

  // Cache HIT
  const rHit = makeRes();
  await calHandler({ method: "GET", url: "/api/calendar", headers: {} }, rHit);
  assert(rHit._s === 200 && rHit._h["x-calendar-cache"] === "HIT", "Expected HIT");

  // Both providers fail WITH cache -> explicit STALE warning (never masquerade as fresh)
  ffMode = "fail"; tvMode = "fail";
  const rStale = makeRes();
  await calHandler({ method: "GET", url: "/api/calendar?refresh=1", headers: {} }, rStale);
  assert(rStale._s === 200 && rStale._body.stale === true && rStale._h["x-calendar-cache"] === "STALE", "Expected STALE fallback");
  assert(Boolean(rStale._body.warning), "Expected stale warning message");

  // Both providers fail WITHOUT cache -> HTTP 503 sanitized error
  __resetCalendarCacheForTests();
  const r503 = makeRes();
  await calHandler({ method: "GET", url: "/api/calendar", headers: {} }, r503);
  assert(r503._s === 503 && r503._body.ok === false && r503._body.error === "provider_unavailable", "Expected 503 provider_unavailable");

  // Primary 429 -> TradingView fallback succeeds
  ffMode = "429"; tvMode = "ok";
  const rFb = makeRes();
  await calHandler({ method: "GET", url: "/api/calendar", headers: {} }, rFb);
  assert(rFb._s === 200 && rFb._body.ok && rFb._body.source === "tradingview-fallback", "Expected TradingView fallback");
  assert(rFb._body.events[0].title === "ECB Statement" && rFb._body.events[0].impact === "High", "TV mapping mismatch");
  console.log("CALENDAR BACKEND TESTS PASSED (6/6 scenarios)");

  // Browser E2E (runs only when PW_CORE_PATH is provided, e.g. via run_e2e.mjs)
  if (process.env.PW_CORE_PATH) {
    const require = createRequire(import.meta.url);
    const { chromium } = require(process.env.PW_CORE_PATH);
    ffMode = "ok";
    __resetCalendarCacheForTests();
    const htmlBytes = fs.readFileSync(path.resolve("pipforge_trading_chart_v7.html"));
    const srv = http.createServer(async (req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/" || u.pathname === "/index.html") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(htmlBytes); return; }
      if (u.pathname === "/api/calendar") {
        const vr = makeRes();
        await calHandler(req, vr);
        res.writeHead(vr._s, { "content-type": "application/json", ...vr._h });
        res.end(JSON.stringify(vr._body));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, authenticated: false }));
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.goto(`${baseUrl}/#calendar`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.body.innerText.includes("US CPI y/y") && document.getElementById("calStatusBadge")?.classList.contains("live"), null, { timeout: 10000 });

      // Dynamic summary cards update with filters & date changes
      assert((await page.textContent("#calStatTotal")).trim() === "2", "Expected Total=2 before filter");
      assert((await page.textContent("#calStatHi")).trim() === "1", "Expected High=1 before filter");
      await page.click('[data-i="3"]');
      await page.click('[data-cc="USD"]');
      await page.fill("#cq", "CPI");
      assert((await page.locator(".cal-row").count()) === 1, "Expected 1 matching High/USD/CPI row");
      assert((await page.textContent("#calStatTotal")).trim() === "1", "Expected Total=1 after filter");
      assert((await page.textContent("#calStatHi")).trim() === "1", "Expected High=1 after filter");

      // Empty state typography check (no oversized text)
      await page.fill("#cq", "NO_MATCH_XYZ");
      await page.waitForSelector(".cal-empty b", { timeout: 5000 });
      const emptyFs = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".cal-empty b")).fontSize));
      assert(emptyFs <= 15, `Empty state font too large: ${emptyFs}px`);

      // Reset restores counts & rows
      await page.click("#calReset");
      await page.waitForFunction(() => document.querySelectorAll(".cal-row").length === 2, null, { timeout: 5000 });
      assert((await page.textContent("#calStatTotal")).trim() === "2", "Expected Total=2 after reset");

      // Weekend date (2026-12-26 is Saturday) -> Market status shows Weekend
      await page.fill("#cdate", "2026-12-26");
      await page.dispatchEvent("#cdate", "change");
      await page.waitForFunction(() => document.getElementById("calStatMkt")?.textContent?.trim() === "Weekend", null, { timeout: 5000 });
      assert((await page.textContent("#calStatTotal")).trim() === "0", "Expected Total=0 on weekend");

      // Weekday with zero events (2026-12-29 is Tuesday) -> No releases (NOT Holiday)
      await page.fill("#cdate", "2026-12-29");
      await page.dispatchEvent("#cdate", "change");
      await page.waitForFunction(() => document.getElementById("calStatMkt")?.textContent?.trim() === "No releases", null, { timeout: 5000 });

      // All 7 viewports horizontal overflow check
      for (const [w, h] of [[360, 800], [390, 844], [430, 932], [768, 1024], [1280, 800], [1440, 900], [1920, 1080]]) {
        await page.setViewportSize({ width: w, height: h });
        await new Promise((r) => setTimeout(r, 80));
        const ov = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
        assert(!ov, `Calendar overflow at ${w}x${h}`);
      }

      // Open asset detail modal on #chart/#symbols -> verify scrollable to Technicals
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${baseUrl}/#symbols`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".si[data-sy]", { timeout: 10000 });
      await page.click(".si[data-sy]");
      await page.waitForSelector("#sh.open .ast-wrap", { timeout: 5000 });
      const canReachTech = await page.evaluate(() => {
        const pn = document.querySelector("#sh .pn");
        const btn = document.getElementById("astMoreTech");
        if (!pn || !btn) return false;
        pn.scrollTop = pn.scrollHeight;
        const pr = pn.getBoundingClientRect();
        const br = btn.getBoundingClientRect();
        return br.bottom <= pr.bottom + 2 && br.top >= pr.top - 2;
      });
      assert(canReachTech, "More technicals button must be reachable inside scrollable #sh .pn");

      // Global ticker (#tk) tests on #home: weekend/holiday/future high-impact/stale/error
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${baseUrl}/#home`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#tk.on .tl", { timeout: 5000 });
      const tkLbl = (await page.textContent("#tk .tl")).trim();
      assert(["High impact", "Weekend", "Market holiday"].includes(tkLbl), `Unexpected ticker label: ${tkLbl}`);
      const tkOv = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
      assert(!tkOv, "Horizontal overflow on #home with ticker");

      // Mobile ticker overflow check
      await page.setViewportSize({ width: 390, height: 844 });
      const tkMobOv = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
      assert(!tkMobOv, "Horizontal overflow on mobile #home with ticker");

      console.log("CALENDAR, TICKER & ASSET MODAL E2E TESTS PASSED (all 7 viewports + scroll)");
    } finally {
      await browser.close();
      srv.close();
    }
  }
} finally {
  globalThis.fetch = origFetch;
}
