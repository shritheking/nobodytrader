import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

function loadPlaywright() {
  const customPath = String(process.env.PW_CORE_PATH || "").trim();
  if (customPath) return require(path.resolve(customPath));
  for (const pkg of ["playwright", "playwright-core"]) {
    try { return require(pkg); } catch {}
  }
  throw new Error("Playwright not found. Set PW_CORE_PATH or install playwright-core.");
}

async function launchBrowser() {
  const { chromium } = loadPlaywright();
  const chromePath = String(process.env.CHROME_PATH || "").trim();
  const launchOpts = { headless: true, args: ["--no-sandbox"] };
  if (chromePath && existsSync(chromePath)) launchOpts.executablePath = chromePath;
  return chromium.launch(launchOpts);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const store = new Map(), sets = new Map(), lists = new Map();
let spaceSeq = 0;

globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  if (u.startsWith("https://kv.local.test")) {
    const cmd = JSON.parse(options.body);
    const [op, key, val] = cmd;
    let result = null;
    if (op === "GET") result = store.has(key) ? store.get(key) : null;
    else if (op === "SET") { if (cmd.includes("NX") && store.has(key)) result = null; else { store.set(key, val); result = "OK"; } }
    else if (op === "DEL") result = store.delete(key) ? 1 : 0;
    else if (op === "EXISTS") result = store.has(key) ? 1 : 0;
    else if (op === "INCR") { const n = Number(store.get(key) || 0) + 1; store.set(key, String(n)); result = n; }
    else if (op === "EXPIRE") result = 1;
    else if (op === "SADD") { const s = sets.get(key) || new Set(); s.add(val); sets.set(key, s); result = 1; }
    else if (op === "SREM") { const s = sets.get(key); result = s && s.delete(val) ? 1 : 0; }
    else if (op === "SMEMBERS") result = Array.from(sets.get(key) || []);
    else if (op === "RPUSH") { const l = lists.get(key) || []; l.push(...cmd.slice(2)); lists.set(key, l); result = l.length; }
    else if (op === "LRANGE") { const l = lists.get(key) || []; const st = Number(cmd[2]), en = Number(cmd[3]); result = l.slice(st, en === -1 ? undefined : en + 1); }
    else if (op === "EVAL") {
      const sc = String(cmd[1]);
      if (sc.includes("redis.call('GET', KEYS[1]) == ARGV[1]")) result = store.get(cmd[3]) === cmd[4] ? (store.delete(cmd[3]), 1) : 0;
      else if (sc.includes("duplicate")) {
        if (store.has(cmd[3])) result = [0, "duplicate"];
        else {
          store.set(cmd[3], cmd[8]);
          store.set(cmd[4], String(Number(store.get(cmd[4]) || 0) + 1));
          const s1 = sets.get(cmd[5]) || new Set(); s1.add(cmd[9]); sets.set(cmd[5], s1);
          const s2 = sets.get(cmd[6]) || new Set(); s2.add(cmd[10]); sets.set(cmd[6], s2);
          result = [1, "ok"];
        }
      }
    }
    return { ok: true, status: 200, json: async () => ({ result }) };
  }
  if (u === "https://oauth2.googleapis.com/token") {
    const d = { access_token: "at", expires_in: 3600 };
    return { ok: true, status: 200, text: async () => JSON.stringify(d), json: async () => d };
  }
  if (u.startsWith("https://meet.googleapis.com/v2/spaces")) {
    spaceSeq += 1;
    const d = { name: `spaces/space-${spaceSeq}`, meetingUri: `https://meet.google.com/abc-defg-hij`, meetingCode: "abc-defg-hij" };
    return { ok: true, status: 200, text: async () => JSON.stringify(d), json: async () => d };
  }
  throw new Error(`Unexpected fetch: ${u}`);
};

process.env.AUTH_SECRET = "phase7-test-secret";
process.env.KV_REST_API_URL = "https://kv.local.test";
process.env.KV_REST_API_TOKEN = "local-token";
process.env.MENTOR_EMAILS = "mentor@phase7.test";
process.env.GOOGLE_CLIENT_ID = "cid";
process.env.GOOGLE_CLIENT_SECRET = "csec";
process.env.GOOGLE_OAUTH_REDIRECT_URI = "http://127.0.0.1/api/google-meet?action=callback";
process.env.GOOGLE_TOKEN_ENC_KEY = randomBytes(32).toString("hex");

const auth = (await import("../../api/auth.js")).default;
const sessions = (await import("../../api/sessions.js")).default;
const gmeetMod = await import("../../api/google-meet.js");
const gmeet = gmeetMod.default;

const htmlPath = path.resolve("pipforge_trading_chart_v7.html");
const htmlBody = readFileSync(htmlPath, "utf8");

function wrapRes(res) {
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => {
    if (!res.headersSent) res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(obj));
    return res;
  };
  return res;
}

let server, browser;
try {
  server = createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    req.query = Object.fromEntries(u.searchParams.entries());
    const wrapped = wrapRes(res);
    if (u.pathname === "/" || u.pathname === "/pipforge_trading_chart_v7.html") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(htmlBody);
      return;
    }
    if (u.pathname.startsWith("/api/auth/")) {
      req.query.action = u.pathname.split("/").pop();
      return auth(req, wrapped);
    }
    if (u.pathname.startsWith("/api/google-meet")) return gmeet(req, wrapped);
    if (u.pathname.startsWith("/api/sessions")) {
      const mRsv = u.pathname.match(/^\/api\/sessions\/([^/]+)\/reserve$/);
      const mRsvs = u.pathname.match(/^\/api\/sessions\/([^/]+)\/reservations$/);
      const mOne = u.pathname.match(/^\/api\/sessions\/([^/]+)$/);
      if (mRsv) { req.query.kind = "reserve"; req.query.id = decodeURIComponent(mRsv[1]); }
      else if (mRsvs) { req.query.kind = "session-reservations"; req.query.id = decodeURIComponent(mRsvs[1]); }
      else if (mOne && mOne[1] !== "reservations" && mOne[1] !== "market") { req.query.kind = "one"; req.query.id = decodeURIComponent(mOne[1]); }
      return sessions(req, wrapped);
    }
    res.statusCode = 404;
    res.end("not found");
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  process.env.ALLOWED_ORIGINS = baseUrl;

  // 1. Verify X-Server-Timing and Cache-Control headers on backend endpoints
  {
    let hdrs = {};
    const mRes = { statusCode: 200, status(c){ this.statusCode = c; return this; }, setHeader(k, v){ hdrs[k.toLowerCase()] = v; }, json(){ return this; }, end(){ return this; } };
    await sessions({ method: "GET", url: "/api/sessions?kind=market", query: { kind: "market" }, headers: { host: "127.0.0.1" } }, mRes);
    assert(String(hdrs["x-server-timing"] || "").startsWith("total;dur="), "Missing X-Server-Timing on sessions market");
    assert(String(hdrs["cache-control"] || "").includes("max-age=30"), "Missing Cache-Control on sessions market");
  }

  browser = await launchBrowser();

  // 2. Test Login loading spinner + duplicate submit guard + failure restore
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);

  let loginCalls = 0;
  let releaseLogin;
  await page.route("**/api/auth/login", async (route) => {
    loginCalls += 1;
    await new Promise((r) => { releaseLogin = r; });
    await route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ ok: false, message: "Invalid email or password." }) });
  });

  await page.goto(`${baseUrl}/#signin`, { waitUntil: "domcontentloaded" });
  await page.fill("#ae", "mentor@phase7.test");
  await page.fill("#ap", "wrongpassword");
  await page.click("#as");
  await page.evaluate(() => document.getElementById("as")?.click()); // duplicate click while disabled
  await page.waitForSelector('#as[aria-busy="true"]');
  const loginBusyText = await page.textContent("#as");
  assert(loginBusyText.includes("Signing in..."), `Expected Signing in..., got ${loginBusyText}`);
  assert((await page.locator("#as .nt-spin").count()) === 1, "Expected spinner inside login button");
  assert(loginCalls === 1, `Duplicate login submit not prevented: ${loginCalls}`);
  releaseLogin();
  await page.waitForFunction(() => document.querySelector("#aerr")?.textContent?.includes("Invalid email or password."));
  assert(!(await page.isDisabled("#as")), "Login button should re-enable after failure");

  // 3. Test Signup loading spinner + duplicate submit guard + real signup
  let signupCalls = 0;
  let releaseSignup;
  await page.route("**/api/auth/signup", async (route) => {
    signupCalls += 1;
    await new Promise((r) => { releaseSignup = r; });
    await route.continue();
  });
  await page.goto(`${baseUrl}/#signup`, { waitUntil: "domcontentloaded" });
  await page.fill("#an", "Mentor Phase7");
  await page.fill("#ae", "mentor@phase7.test");
  await page.fill("#ap", "StrongPass123!");
  await page.click("#as");
  await page.evaluate(() => document.getElementById("as")?.click());
  await page.waitForSelector('#as[aria-busy="true"]');
  const suBusyText = await page.textContent("#as");
  assert(suBusyText.includes("Creating account..."), `Expected Creating account..., got ${suBusyText}`);
  assert(signupCalls === 1, `Duplicate signup submit not prevented: ${signupCalls}`);
  releaseSignup();
  await page.waitForFunction(() => location.hash === "#profile");

  // Connect Google Meet for mentor in KV
  const mentorUser = JSON.parse(store.get("nt:user:mentor@phase7.test"));
  store.set(`nt:gmeet:oauth:${mentorUser.id}`, JSON.stringify({
    userId: mentorUser.id,
    encryptedRefreshToken: gmeetMod.encryptToken("rt-phase7"),
    scope: gmeetMod.GOOGLE_MEET_SCOPE,
    connectedAt: new Date().toISOString(),
  }));

  // 4. Test Mentor Console & Student Session List skeletons before response, then error Retry, then loaded
  let failSessionsOnce = true;
  let releaseSessions;
  await page.route("**/api/sessions", async (route) => {
    if (route.request().method() === "GET") {
      if (failSessionsOnce) {
        await new Promise((r) => { releaseSessions = r; });
        failSessionsOnce = false;
        return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, message: "Temporary Redis error" }) });
      }
    }
    await route.continue();
  });

  await page.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#liveSessionsGrid .nt-skel-card");
  const mcSkelCount = await page.locator("#mentorSessionsWrap .nt-skel").count();
  assert(mcSkelCount > 0, "Mentor Console should render skeleton placeholders before data loads");
  releaseSessions();
  await page.waitForFunction(() => document.querySelector("#liveSessionsGrid")?.textContent?.includes("Temporary Redis error"));
  await page.click('#liveSessionsGrid button:has-text("Retry")');
  await page.waitForSelector("#mcNewBtn");

  // 5. Test Google Meet creation loading state + duplicate prevention
  let createCalls = 0;
  let releaseCreate;
  await page.route("**/api/sessions", async (route) => {
    if (route.request().method() === "POST") {
      createCalls += 1;
      await new Promise((r) => { releaseCreate = r; });
    }
    await route.continue();
  });
  await page.click("#mcNewBtn");
  await page.fill("#mcTitle", "Phase 7 Loading Class");
  await page.fill("#mcDate", "2026-12-30");
  await page.fill("#mcTime", "14:00");
  await page.click('#mcForm button[type="submit"]');
  await page.evaluate(() => document.querySelector('#mcForm button[type="submit"]')?.click());
  await page.waitForSelector('#mcForm button[type="submit"][aria-busy="true"]');
  const createBusyText = await page.textContent('#mcForm button[type="submit"]');
  assert(createBusyText.includes("Creating Google Meet..."), `Expected Creating Google Meet..., got ${createBusyText}`);
  assert(createCalls === 1, `Duplicate Meet creation not prevented: ${createCalls}`);
  releaseCreate();
  await page.waitForFunction(() => !document.querySelector('#mcForm button[type="submit"][aria-busy="true"]'));
  const mcErrTxt = await page.locator("#mcErr").textContent().catch(() => "");
  if (mcErrTxt && mcErrTxt.trim()) throw new Error(`Create session failed in UI: ${mcErrTxt}`);
  await page.waitForFunction(() => document.querySelector("#liveSessionsGrid")?.textContent?.includes("Phase 7 Loading Class"), null, { timeout: 8000 });

  // 6. Test Student reservation button loading state + mobile 390x844 no horizontal overflow
  const stuCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const stuPage = await stuCtx.newPage();
  stuPage.setDefaultTimeout(8000);
  await stuPage.goto(`${baseUrl}/#signup`, { waitUntil: "domcontentloaded" });
  await stuPage.fill("#an", "Student Phase7");
  await stuPage.fill("#ae", "student@phase7.test");
  await stuPage.fill("#ap", "StrongPass123!");
  await stuPage.click("#as");
  await stuPage.waitForFunction(() => location.hash === "#profile");

  let rsvCalls = 0;
  let releaseRsv;
  await stuPage.route("**/api/sessions/*/reserve", async (route) => {
    rsvCalls += 1;
    await new Promise((r) => { releaseRsv = r; });
    await route.continue();
  });
  await stuPage.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
  await stuPage.waitForSelector('[data-reserve]');
  const overflow = await stuPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert(!overflow, "Mobile 390x844 #sessions must not have horizontal overflow");

  const targetSid = await stuPage.locator('[data-reserve]:not([disabled])').first().getAttribute("data-reserve");
  assert(targetSid, "Expected an enabled reserve button");
  await stuPage.locator(`[data-reserve="${targetSid}"]`).click();
  await stuPage.evaluate((id) => document.querySelector(`[data-reserve="${id}"]`)?.click(), targetSid);
  await stuPage.waitForSelector('[data-reserve][aria-busy="true"]');
  const rsvBusyText = await stuPage.locator('[data-reserve][aria-busy="true"]').textContent();
  assert(rsvBusyText.includes("Reserving seat..."), `Expected Reserving seat..., got ${rsvBusyText}`);
  assert(rsvCalls === 1, `Duplicate reserve submit not prevented: ${rsvCalls}`);
  releaseRsv();
  await stuPage.waitForFunction(() => Array.from(document.querySelectorAll("[data-reserve]")).some((b) => b.textContent.includes("Cancel reservation")));

  // 7. Test apiFetch timeout handling directly in page context
  const timeoutRes = await stuPage.evaluate(async () => {
    const orig = window.fetch;
    window.fetch = (u, opts) => new Promise((_, reject) => {
      opts.signal.addEventListener("abort", () => {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
    const out = await apiFetch("/api/sessions", {}, 30);
    window.fetch = orig;
    return out;
  });
  assert(timeoutRes.aborted === true && timeoutRes.message.includes("Request timed out"), `Unexpected timeout result: ${JSON.stringify(timeoutRes)}`);

  console.log("PHASE 7 LOADING & PERFORMANCE E2E TESTS PASSED (7/7 scenarios)");
} finally {
  if (browser) await browser.close();
  if (server) { server.closeAllConnections?.(); server.close(); }
}
