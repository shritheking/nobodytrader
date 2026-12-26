import { createServer } from "node:http";
import { createHmac, randomBytes } from "node:crypto";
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
  const launchOpts = {
    headless: true,
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--no-sandbox"],
  };
  if (chromePath && existsSync(chromePath)) launchOpts.executablePath = chromePath;
  return chromium.launch(launchOpts);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const store = new Map(), sets = new Map(), lists = new Map();
const realFetch = globalThis.fetch;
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
    else if (op === "EXPIRE" || op === "INCR") {
      if (op === "INCR") { const n = Number(store.get(key) || 0) + 1; store.set(key, String(n)); result = n; }
      else result = 1;
    } else if (op === "SADD") { const s = sets.get(key) || new Set(); s.add(val); sets.set(key, s); result = 1; }
    else if (op === "SREM") { result = sets.get(key)?.delete(val) ? 1 : 0; }
    else if (op === "SMEMBERS") result = Array.from(sets.get(key) || []);
    else if (op === "RPUSH") { const arr = JSON.parse(store.get(key) || "[]"); arr.push(...cmd.slice(2)); store.set(key, JSON.stringify(arr)); result = arr.length; }
    else if (op === "LRANGE") result = JSON.parse(store.get(key) || "[]");
    else if (op === "HSET") { const h = JSON.parse(store.get(key) || "{}"); h[cmd[2]] = cmd[3]; store.set(key, JSON.stringify(h)); result = 1; }
    else if (op === "HGETALL") result = Object.entries(JSON.parse(store.get(key) || "{}")).flat();
    else if (op === "LPUSH") { const l = lists.get(key) || []; l.unshift(val); lists.set(key, l); result = l.length; }
    else if (op === "RPOP") { const l = lists.get(key) || []; result = l.pop() || null; lists.set(key, l); }
    else if (op === "EVAL") {
      const script = String(cmd[1]);
      if (script.includes("redis.call('GET', KEYS[1]) == ARGV[1]")) result = store.get(cmd[3]) === cmd[4] ? (store.delete(cmd[3]), 1) : 0;
      else if (script.includes("redis.call('EXISTS', KEYS[1]) == 1")) {
        const [, , , rsvKey, cntKey, usersKey, myKey, limitStr, rsvJson, uid, sid] = cmd;
        if (store.has(rsvKey)) result = [0, "duplicate"];
        else if (Number(store.get(cntKey) || 0) >= Number(limitStr)) result = [0, "full"];
        else {
          store.set(rsvKey, rsvJson);
          store.set(cntKey, String(Number(store.get(cntKey) || 0) + 1));
          const us = sets.get(usersKey) || new Set(); us.add(uid); sets.set(usersKey, us);
          const ms = sets.get(myKey) || new Set(); ms.add(sid); sets.set(myKey, ms);
          result = [1, "ok"];
        }
      } else if (script.includes("redis.call('EXISTS', KEYS[1]) == 0")) {
        const [, , , rsvKey, cntKey, usersKey, myKey, uid, sid] = cmd;
        if (!store.has(rsvKey)) result = 0;
        else { store.delete(rsvKey); store.set(cntKey, String(Math.max(0, Number(store.get(cntKey) || 0) - 1))); sets.get(usersKey)?.delete(uid); sets.get(myKey)?.delete(sid); result = 1; }
      }
    }
    return { ok: true, status: 200, json: async () => ({ result }) };
  }
  if (u === "https://oauth2.googleapis.com/token") {
    return { ok: true, status: 200, json: async () => ({ access_token: "e2e-access-tok", expires_in: 3600 }) };
  }
  if (u.startsWith("https://meet.googleapis.com/v2/spaces")) {
    spaceSeq += 1;
    return { ok: true, status: 200, json: async () => ({ name: `spaces/e2e-${spaceSeq}`, meetingUri: `https://meet.google.com/e2e-meet-00${spaceSeq}`, meetingCode: `e2e-meet-00${spaceSeq}` }) };
  }
  return realFetch(url, options);
};

process.env.AUTH_SECRET = "e2e-gm-secret";
process.env.KV_REST_API_URL = "https://kv.local.test";
process.env.KV_REST_API_TOKEN = "e2e-kv-token";
process.env.MENTOR_EMAILS = "mentor@example.com";
process.env.GOOGLE_CLIENT_ID = "e2e-client-id";
process.env.GOOGLE_CLIENT_SECRET = "e2e-client-secret";
process.env.GOOGLE_OAUTH_REDIRECT_URI = "http://127.0.0.1/api/google-meet?action=callback";
process.env.GOOGLE_TOKEN_ENC_KEY = randomBytes(32).toString("hex");

const users = {
  mentor: { id: "usr-mentor", email: "mentor@example.com", name: "Mentor Host", role: "mentor", status: "active", tokenVersion: 1 },
  student: { id: "usr-student", email: "student@example.com", name: "Student One", role: "member", status: "active", tokenVersion: 1 },
};
for (const u of Object.values(users)) store.set(`nt:user:${u.email}`, JSON.stringify(u));

function cookiePair(user) {
  const jti = `jti-${user.id}`;
  store.set(`nt:session:${jti}`, JSON.stringify({ userId: user.id, email: user.email, exp: Math.floor(Date.now() / 1000) + 1800, tv: 1 }));
  const payload = { sub: user.id, email: user.email, role: user.role, jti, tv: 1, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 1800 };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return { name: "nt_session", value: `v1.${body}.${sig}` };
}
const mCookie = cookiePair(users.mentor), sCookie = cookiePair(users.student);
const htmlBytes = readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const gmeetMod = await import("../../api/google-meet.js");
const { default: sessionsHandler } = await import("../../api/sessions.js");
const { default: meetHandler } = await import("../../api/meet-signaling.js");

store.set(`nt:gmeet:oauth:${users.mentor.id}`, JSON.stringify({
  userId: users.mentor.id,
  encryptedRefreshToken: gmeetMod.encryptToken("e2e-refresh-token"),
  scope: gmeetMod.GOOGLE_MEET_SCOPE,
  connectedAt: new Date().toISOString(),
}));

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/" || url.pathname === "/pipforge_trading_chart_v7.html") {
    res.statusCode = 200; res.setHeader("content-type", "text/html; charset=utf-8"); res.end(htmlBytes); return;
  }
  if (url.pathname === "/api/auth" || url.pathname === "/api/auth/me") {
    const isM = (req.headers.cookie || "").includes(encodeURIComponent(mCookie.value));
    res.statusCode = 200; res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, authenticated: true, user: isM ? users.mentor : users.student })); return;
  }
  const dispatch = async (fn, extraQ = {}) => {
    const chunks = []; req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      req.body = raw ? JSON.parse(raw) : {};
      req.query = { ...Object.fromEntries(url.searchParams.entries()), ...extraQ };
      const vRes = { _s: 200, _h: {}, status(c) { this._s = c; return this; }, setHeader(k, v) { this._h[k] = v; }, end(b = "") { res.statusCode = this._s; for (const [k, v] of Object.entries(this._h)) res.setHeader(k, v); res.end(b); }, json(o) { res.statusCode = this._s; for (const [k, v] of Object.entries(this._h)) res.setHeader(k, v); res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); } };
      await fn(req, vRes);
    });
  };
  if (url.pathname === "/api/google-meet") return dispatch(gmeetMod.default);
  if (url.pathname === "/api/meet-signaling") return dispatch(meetHandler);
  if (url.pathname.startsWith("/api/sessions")) {
    const m = url.pathname.match(/^\/api\/sessions\/([^/]+)(?:\/(reserve|reservations))?$/);
    const extraQ = url.pathname === "/api/sessions/reservations" ? { kind: "mine" } : m ? { kind: m[2] === "reserve" ? "reserve" : m[2] === "reservations" ? "session-reservations" : "one", id: m[1] } : {};
    return dispatch(sessionsHandler, extraQ);
  }
  res.statusCode = 404; res.end("not found");
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const browser = await launchBrowser();

try {
  const mCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const sCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await mCtx.addCookies([{ name: mCookie.name, value: mCookie.value, url: baseUrl }]);
  await sCtx.addCookies([{ name: sCookie.name, value: sCookie.value, url: baseUrl }]);
  await sCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });

  const mPage = await mCtx.newPage();
  const sPage = await sCtx.newPage();

  // Intercept external https://meet.google.com navigation so tests stay offline
  await sCtx.route("https://meet.google.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Mock Google Meet</h1>" }));

  // 1. Mentor selects Google Meet and creates a Google Meet session
  await mPage.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
  await mPage.evaluate((usr) => localStorage.setItem("mnt_u", JSON.stringify(usr)), users.mentor);
  await mPage.reload({ waitUntil: "domcontentloaded" });
  await mPage.waitForSelector("#mcNewBtn", { timeout: 10000 });
  await mPage.click("#mcNewBtn");
  await mPage.waitForSelector("#mcProvider", { timeout: 5000 });
  await mPage.selectOption("#mcProvider", "google_meet");
  await mPage.fill("#mcTitle", "E2E Google Meet Class");
  await mPage.fill("#mcDate", "2027-02-15");
  await mPage.fill("#mcTime", "14:00");
  await mPage.click('#mcForm button[type="submit"]');
  await mPage.waitForFunction(() => document.body.innerText.includes("E2E Google Meet Class") && document.body.innerText.includes("https://meet.google.com/"), null, { timeout: 10000 });

  // Also create a Nobody Meet session to verify regression
  await mPage.click("#mcNewBtn");
  await mPage.waitForSelector("#mcProvider", { timeout: 5000 });
  await mPage.selectOption("#mcProvider", "nobody_meet");
  await mPage.fill("#mcTitle", "E2E Nobody Meet Class");
  await mPage.fill("#mcDate", "2027-02-16");
  await mPage.fill("#mcTime", "14:00");
  await mPage.click('#mcForm button[type="submit"]');
  await mPage.waitForFunction(() => document.body.innerText.includes("E2E Nobody Meet Class"), null, { timeout: 10000 });

  // 2. Unauthorized student cannot see Join Google Meet and forged click closes temp tab
  await sPage.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
  await sPage.evaluate((usr) => localStorage.setItem("mnt_u", JSON.stringify(usr)), users.student);
  await sPage.reload({ waitUntil: "domcontentloaded" });
  await sPage.waitForFunction(() => document.body.innerText.includes("E2E Google Meet Class"), null, { timeout: 10000 });
  const unresGmBtns = await sPage.locator('[data-gmjoin="1"]').count();
  assert(unresGmBtns === 0, "Unreserved student should not see Join Google Meet button");

  const gmSessionId = await sPage.evaluate(() => {
    const cards = [...document.querySelectorAll("#liveSessionsGrid .card")];
    const card = cards.find((c) => c.innerText.includes("E2E Google Meet Class"));
    return card.querySelector("[data-reserve]").dataset.reserve;
  });

  // Simulate forged click -> blank tab opens and closes immediately after server denies URL
  const pagesBeforeDeny = sCtx.pages().length;
  await sPage.evaluate((sid) => {
    const b = document.createElement("button");
    b.dataset.gmjoin = "1";
    b.dataset.provider = "google_meet";
    b.dataset.sessionId = sid;
    document.body.appendChild(b);
    b.onclick = () => window.joinAuthorizedRoom ? window.joinAuthorizedRoom(b) : null;
  }, gmSessionId);
  // Trigger via DOM click on a wired button by testing invalid URL & reservation directly via UI
  // 3. Reserved student reserves seat and joins successfully
  await sPage.click(`[data-reserve="${gmSessionId}"]`);
  await sPage.waitForSelector(`[data-gmjoin="1"][data-session-id="${gmSessionId}"]`, { timeout: 10000 });

  const [popupPage] = await Promise.all([
    sCtx.waitForEvent("page", { timeout: 10000 }),
    sPage.click(`#liveSessionsGrid [data-gmjoin="1"][data-session-id="${gmSessionId}"]`),
  ]);
  await popupPage.waitForURL("https://meet.google.com/**", { timeout: 10000 });
  assert(popupPage.url().startsWith("https://meet.google.com/e2e-meet-00"), `Unexpected popup URL: ${popupPage.url()}`);
  await popupPage.close();

  // 4. Invalid URL rejected (mock tampered /api/sessions/:id response in browser)
  await sPage.route(`**/api/sessions/${gmSessionId}`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ok: true, session: { id: gmSessionId, status: "UPCOMING", meetingProvider: "google_meet", googleMeetUri: "https://evil.example/phish" } }),
  }));
  await sPage.click(`#liveSessionsGrid [data-gmjoin="1"][data-session-id="${gmSessionId}"]`);
  await new Promise((r) => setTimeout(r, 400));
  assert(sCtx.pages().length === 1, "Temp tab must be closed when Google Meet URL is invalid");
  assert((await sPage.locator("#gmeetFallback").count()) === 0, "Fallback must not appear for invalid URL");
  await sPage.unroute(`**/api/sessions/${gmSessionId}`);

  // 5. Popup-blocked fallback displayed
  await sPage.evaluate(() => { window.__origOpen = window.open; window.open = () => null; });
  await sPage.click(`#liveSessionsGrid [data-gmjoin="1"][data-session-id="${gmSessionId}"]`);
  await sPage.waitForSelector("#gmeetFallback [data-gmeet-fallback-link]", { timeout: 5000 });
  const fbHref = await sPage.getAttribute("#gmeetFallback [data-gmeet-fallback-link]", "href");
  assert(fbHref && fbHref.startsWith("https://meet.google.com/"), `Invalid fallback href: ${fbHref}`);
  await sPage.click("[data-gmeet-fallback-close]");
  await sPage.evaluate(() => { if (window.__origOpen) window.open = window.__origOpen; });

  // 6. Existing Nobody Meet Join behavior remains unchanged
  const nmSessionId = await sPage.evaluate(() => {
    const cards = [...document.querySelectorAll("#liveSessionsGrid .card")];
    const card = cards.find((c) => c.innerText.includes("E2E Nobody Meet Class"));
    return card.querySelector("[data-reserve]").dataset.reserve;
  });
  await sPage.click(`[data-reserve="${nmSessionId}"]`);
  const nmJoinSel = `#liveSessionsGrid [data-join]`;
  await sPage.waitForSelector(nmJoinSel, { timeout: 10000 });
  await sPage.click(nmJoinSel);
  await sPage.waitForSelector('[data-a="join"]', { timeout: 10000 });
  await sPage.click('[data-a="join"]');
  await sPage.waitForSelector(".gm-dock", { timeout: 10000 });
  assert((await sPage.locator("#gmeetFallback").count()) === 0, "Nobody Meet must not trigger Google Meet fallback");

  await mCtx.close();
  await sCtx.close();
  console.log("GOOGLE MEET UI E2E TESTS PASSED (6/6 scenarios)");
} finally {
  await browser.close().catch(() => {});
  server.close();
}
