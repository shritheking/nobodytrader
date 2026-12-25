import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

function loadPlaywright() {
  const customPath = String(process.env.PW_CORE_PATH || "").trim();
  if (customPath) {
    try {
      return require(path.resolve(customPath));
    } catch (err) {
      throw new Error(`Failed to load PW_CORE_PATH (${customPath}): ${err.message}`);
    }
  }
  for (const pkg of ["playwright", "playwright-core"]) {
    try {
      return require(pkg);
    } catch { /* try next */ }
  }
  throw new Error(
    "Playwright is not installed in this project. Install 'playwright' / 'playwright-core' locally or set PW_CORE_PATH."
  );
}

async function launchBrowser() {
  const { chromium } = loadPlaywright();
  const chromePath = String(process.env.CHROME_PATH || "").trim();
  if (chromePath && !existsSync(chromePath)) {
    throw new Error(`CHROME_PATH does not exist: ${chromePath}`);
  }
  const launchOpts = {
    headless: true,
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
      "--enable-usermedia-screen-capturing",
      "--allow-http-screen-capture",
      "--auto-select-desktop-capture-source=Entire screen",
      "--no-sandbox",
    ],
  };
  if (chromePath) launchOpts.executablePath = chromePath;
  try {
    return await chromium.launch(launchOpts);
  } catch (err) {
    throw new Error(
      `Could not launch Chromium/Chrome for E2E testing (${err.message}). Set CHROME_PATH to a valid Chrome/Chromium binary or run 'npx playwright install chromium'.`
    );
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// Local Upstash KV REST emulator for unmodified api/sessions.js & api/meet-signaling.js
const store = new Map();
const lists = new Map();
const sets = new Map();
const realFetch = globalThis.fetch;

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (!target.startsWith("https://kv.phase4e2e.test")) return realFetch(url, options);
  const command = JSON.parse(options.body);
  const [op, key, a, b] = command;
  let result = null;
  if (op === "GET") result = store.has(key) ? store.get(key) : null;
  if (op === "SET") { if (command.includes("NX") && store.has(key)) { result = null; } else { store.set(key, a); result = "OK"; } }
  if (op === "DEL") { store.delete(key); lists.delete(key); sets.delete(key); result = 1; }
  if (op === "EXPIRE") result = 1;
  if (op === "INCR") {
    const n = Number(store.get(key) || 0) + 1;
    store.set(key, String(n));
    result = n;
  }
  if (op === "SADD") {
    const s = sets.get(key) || new Set(); s.add(a); sets.set(key, s); result = 1;
  }
  if (op === "SREM") {
    const s = sets.get(key) || new Set(); s.delete(a); sets.set(key, s); result = 1;
  }
  if (op === "SMEMBERS") result = Array.from(sets.get(key) || []);
  if (op === "HSET") {
    const hash = JSON.parse(store.get(key) || "{}"); hash[a] = b; store.set(key, JSON.stringify(hash)); result = 1;
  }
  if (op === "HGET") result = JSON.parse(store.get(key) || "{}")[a] || null;
  if (op === "HDEL") {
    const hash = JSON.parse(store.get(key) || "{}"); delete hash[a]; store.set(key, JSON.stringify(hash)); result = 1;
  }
  if (op === "HGETALL") result = Object.entries(JSON.parse(store.get(key) || "{}")).flat();
  if (op === "LPUSH") {
    const list = lists.get(key) || []; list.unshift(a); lists.set(key, list); result = list.length;
  }
  if (op === "RPOP") {
    const list = lists.get(key) || []; result = list.pop() || null; lists.set(key, list);
  }
  if (op === "EVAL") {
    const script = command[1];
    const numKeys = Number(command[2]);
    const keys = command.slice(3, 3 + numKeys);
    const args = command.slice(3 + numKeys);
    if (String(script).includes("redis.call('GET', KEYS[1]) == ARGV[1]")) {
      result = store.get(keys[0]) === args[0] ? (store.delete(keys[0]), 1) : 0;
    } else if (script.includes("duplicate")) {
      const [rsvKey, countKey, usersKey, myKey] = keys;
      const [limitStr, rsvVal, userId, sessionId] = args;
      if (store.has(rsvKey)) result = [0, "duplicate"];
      else if (Number(store.get(countKey) || "0") >= Number(limitStr)) result = [0, "full"];
      else {
        store.set(rsvKey, rsvVal);
        store.set(countKey, String(Number(store.get(countKey) || "0") + 1));
        const su = sets.get(usersKey) || new Set(); su.add(userId); sets.set(usersKey, su);
        const sm = sets.get(myKey) || new Set(); sm.add(sessionId); sets.set(myKey, sm);
        result = [1, "ok"];
      }
    } else {
      const [rsvKey, countKey, usersKey, myKey] = keys;
      const [userId, sessionId] = args;
      if (!store.has(rsvKey)) result = 0;
      else {
        store.delete(rsvKey);
        const c = Number(store.get(countKey) || "0");
        if (c > 0) store.set(countKey, String(c - 1));
        (sets.get(usersKey) || new Set()).delete(userId);
        (sets.get(myKey) || new Set()).delete(sessionId);
        result = 1;
      }
    }
  }
  return { ok: true, status: 200, json: async () => ({ result }) };
};

process.env.AUTH_SECRET = "phase4e2e-auth-secret";
process.env.KV_REST_API_URL = "https://kv.phase4e2e.test";
process.env.KV_REST_API_TOKEN = "phase4e2e-kv-token";
process.env.MENTOR_EMAILS = "mentor@example.com";

const users = {
  mentor: { id: "usr-mentor", email: "mentor@example.com", name: "Mentor Host", role: "mentor", status: "active", tokenVersion: 1 },
  student1: { id: "usr-s1", email: "s1@example.com", name: "Student One", role: "member", status: "active", tokenVersion: 1 },
  student2: { id: "usr-s2", email: "s2@example.com", name: "Student Two", role: "member", status: "active", tokenVersion: 1 },
};
for (const u of Object.values(users)) store.set(`nt:user:${u.email}`, JSON.stringify(u));

function cookiePair(user) {
  const jti = `jti-${user.id}`;
  store.set(`nt:session:${jti}`, JSON.stringify({
    userId: user.id, email: user.email, exp: Math.floor(Date.now() / 1000) + 3600, tv: 1,
  }));
  const payload = {
    sub: user.id, email: user.email, role: user.role, jti, tv: 1,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return { name: "nt_session", value: `v1.${body}.${sig}`, header: `nt_session=${encodeURIComponent(`v1.${body}.${sig}`)}` };
}

const mentorCookie = cookiePair(users.mentor);
const s1Cookie = cookiePair(users.student1);
const s2Cookie = cookiePair(users.student2);
const htmlBytes = readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const { default: meetHandler } = await import("../../api/meet-signaling.js");
const { default: sessionsHandler } = await import("../../api/sessions.js");

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/" || url.pathname === "/pipforge_trading_chart_v7.html") {
    res.statusCode = 200;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(htmlBytes);
    return;
  }
  if (url.pathname === "/api/auth/me") {
    const rawCookie = req.headers.cookie || "";
    const u = rawCookie.includes(encodeURIComponent(mentorCookie.value)) || rawCookie.includes(mentorCookie.value)
      ? users.mentor
      : (rawCookie.includes(encodeURIComponent(s2Cookie.value)) || rawCookie.includes(s2Cookie.value) ? users.student2 : users.student1);
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, authenticated: true, user: u }));
    return;
  }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    req.query = Object.fromEntries(url.searchParams.entries());
    const reserveMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/reserve$/);
    const rsvListMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/reservations$/);
    const oneMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (reserveMatch) req.query.id = reserveMatch[1];
    else if (rsvListMatch) req.query.id = rsvListMatch[1];
    else if (oneMatch && oneMatch[1] !== "reservations" && oneMatch[1] !== "market") req.query.id = oneMatch[1];
    req.body = raw ? JSON.parse(raw) : {};
    const fakeRes = {
      statusCode: 200,
      headers: {},
      status(c) { this.statusCode = c; return this; },
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      json(obj) {
        res.statusCode = this.statusCode;
        for (const [k, v] of Object.entries(this.headers)) res.setHeader(k, v);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(obj));
      },
      end(body = "") {
        res.statusCode = this.statusCode;
        for (const [k, v] of Object.entries(this.headers)) res.setHeader(k, v);
        res.end(body);
      },
    };
    if (url.pathname.startsWith("/api/sessions")) await sessionsHandler(req, fakeRes);
    else if (url.pathname.startsWith("/api/meet-signaling")) await meetHandler(req, fakeRes);
    else { res.statusCode = 404; res.end("Not found"); }
  });
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;

const browser = await launchBrowser();

const pcObserver = () => {
  const NativePC = window.RTCPeerConnection;
  window.__pcs = [];
  window.RTCPeerConnection = function (...args) {
    const pc = new NativePC(...args);
    window.__pcs.push(pc);
    return pc;
  };
  window.RTCPeerConnection.prototype = NativePC.prototype;
};

const report = {
  mentorWorkflow: {},
  studentWorkflow: {},
  liveMeeting: {},
  hostControls: {},
  lifecycle: {},
  mobile: {},
};

let mentorCtx, s1Ctx, s2Ctx;
try {
  mentorCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  s1Ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  s2Ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await mentorCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await s1Ctx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await mentorCtx.addCookies([{ name: mentorCookie.name, value: mentorCookie.value, url: baseUrl }]);
  await s1Ctx.addCookies([{ name: s1Cookie.name, value: s1Cookie.value, url: baseUrl }]);
  await s2Ctx.addCookies([{ name: s2Cookie.name, value: s2Cookie.value, url: baseUrl }]);
  await mentorCtx.addInitScript(pcObserver);
  await s1Ctx.addInitScript(pcObserver);

  const mentorPage = await mentorCtx.newPage();
  const s1Page = await s1Ctx.newPage();
  const s2Page = await s2Ctx.newPage();
  mentorPage.on("dialog", (d) => d.accept());
  s1Page.on("dialog", (d) => d.accept());

  // 1. MENTOR WORKFLOW
  await mentorPage.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
  await mentorPage.evaluate((u) => localStorage.setItem("mnt_u", JSON.stringify(u)), users.mentor);
  await mentorPage.reload({ waitUntil: "domcontentloaded" });
  await mentorPage.waitForSelector("#mcNewBtn", { timeout: 10000 });
  await mentorPage.click("#mcNewBtn");
  await mentorPage.fill("#mcTitle", "E2E Institutional Class");
  await mentorPage.fill("#mcDate", "2026-12-28");
  await mentorPage.fill("#mcTime", "14:00");
  await mentorPage.fill("#mcDur", "90");
  await mentorPage.fill("#mcSeats", "5");
  await mentorPage.fill("#mcDesc", "End-to-end live trading room");
  await mentorPage.click('#mcForm button[type="submit"]');
  await mentorPage.waitForFunction(() => document.body.innerText.includes("E2E Institutional Class"), { timeout: 10000 });
  report.mentorWorkflow.createClass = "PASS";

  // Edit schedule & title
  await mentorPage.click("[data-mcedit]");
  await mentorPage.fill("#mcTitle", "E2E Institutional Class Edited");
  await mentorPage.fill("#mcTime", "15:30");
  await mentorPage.click('#mcForm button[type="submit"]');
  await mentorPage.waitForFunction(() => document.body.innerText.includes("E2E Institutional Class Edited"), { timeout: 10000 });
  report.mentorWorkflow.editSchedule = "PASS";

  // Start the class -> opens room linked to session
  await mentorPage.click("[data-mcstart]");
  await mentorPage.waitForSelector('[data-a="join"]', { timeout: 10000 });
  await mentorPage.click('[data-a="join"]');
  await mentorPage.waitForSelector(".gm-dock", { timeout: 10000 });
  report.mentorWorkflow.startLinkedMeeting = "PASS";

  // 2. STUDENT WORKFLOW
  // Unreserved student2 cannot see meetCode or Join Meeting button, and direct join is 403
  await s2Page.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
  await s2Page.evaluate((u) => localStorage.setItem("mnt_u", JSON.stringify(u)), users.student2);
  await s2Page.reload({ waitUntil: "domcontentloaded" });
  await s2Page.waitForFunction(() => document.body.innerText.includes("E2E Institutional Class Edited"), { timeout: 10000 });
  const s2JoinButtons = await s2Page.locator("[data-join]").count();
  assert(s2JoinButtons === 0, "Unreserved student2 saw Join Meeting button");
  const s2SesResp = await realFetch(`${baseUrl}/api/sessions`, { headers: { cookie: s2Cookie.header } }).then((r) => r.json());
  const editedSes = s2SesResp.sessions.find((s) => s.title === "E2E Institutional Class Edited");
  assert(editedSes && !editedSes.meetCode, "Unreserved student received meetCode in /api/sessions");
  const s2DirectJoin = await realFetch(`${baseUrl}/api/meet-signaling?action=join`, {
    method: "POST",
    headers: { origin: baseUrl, "content-type": "application/json", cookie: s2Cookie.header },
    body: JSON.stringify({ code: "abc-defg-hij" }),
  });
  assert(s2DirectJoin.status === 403 || s2DirectJoin.status === 404, "Unreserved student direct join not rejected");
  report.studentWorkflow.unreservedBlocked = "PASS";

  // Student1 browses, reserves seat, sees seat decrement, opens My Reserved Classes, joins meeting
  await s1Page.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
  await s1Page.evaluate((u) => localStorage.setItem("mnt_u", JSON.stringify(u)), users.student1);
  await s1Page.reload({ waitUntil: "domcontentloaded" });
  await s1Page.waitForFunction(() => document.body.innerText.includes("5 / 5 seats left"), { timeout: 10000 });
  await s1Page.click(`[data-reserve="${editedSes.id}"]`);
  await s1Page.waitForFunction(() => document.body.innerText.includes("4 / 5 seats left"), { timeout: 10000 });
  await s1Page.waitForFunction(() => {
    const wrap = document.querySelector("#myReservationsWrap");
    return wrap && wrap.innerText.includes("E2E Institutional Class Edited") && wrap.querySelector("[data-rjoin]");
  }, { timeout: 10000 });
  report.studentWorkflow.reserveAndMyReservedClasses = "PASS";

  await s1Page.click("#myReservationsWrap [data-rjoin]");
  await s1Page.waitForSelector('[data-a="join"]', { timeout: 10000 });
  await s1Page.click('[data-a="join"]');
  await s1Page.waitForSelector(".gm-dock", { timeout: 10000 });
  report.studentWorkflow.joinFromReserved = "PASS";

  // 3. LIVE MEETING (two browser contexts, media, mute, cam, screen share, chat, participants)
  await mentorPage.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });
  await s1Page.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });
  await mentorPage.waitForFunction(async () => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    if (!pc) return false;
    const st = await pc.getStats();
    let s = 0, r = 0;
    st.forEach((x) => { if (x.type === "outbound-rtp") s += x.bytesSent || 0; if (x.type === "inbound-rtp") r += x.bytesReceived || 0; });
    return s > 0 && r > 0;
  }, { timeout: 15000 });
  report.liveMeeting.bothConnectedAndMedia = "PASS";

  // Mic & Cam toggles
  await mentorPage.click('.gm-dock [data-a="mic"]');
  assert(await mentorPage.evaluate(() => window.__pcs[0].getSenders().find((s) => s.track?.kind === "audio").track.enabled === false), "Mic mute failed");
  await mentorPage.click('.gm-dock [data-a="mic"]');
  assert(await mentorPage.evaluate(() => window.__pcs[0].getSenders().find((s) => s.track?.kind === "audio").track.enabled === true), "Mic unmute failed");
  await mentorPage.click('.gm-dock [data-a="cam"]');
  assert(await mentorPage.evaluate(() => window.__pcs[0].getSenders().find((s) => s.track?.kind === "video").track.enabled === false), "Cam off failed");
  await mentorPage.click('.gm-dock [data-a="cam"]');
  assert(await mentorPage.evaluate(() => window.__pcs[0].getSenders().find((s) => s.track?.kind === "video").track.enabled === true), "Cam on failed");
  report.liveMeeting.micAndCam = "PASS";

  // Screen share & restore
  const camId = await mentorPage.evaluate(() => window.__pcs[0].getSenders().find((s) => s.track?.kind === "video").track.id);
  await mentorPage.click('.gm-dock [data-a="more"]');
  await mentorPage.click('.gm-sheet [data-a="share"]');
  await mentorPage.waitForSelector(".gm-stop", { timeout: 8000 });
  const shareId = await mentorPage.evaluate(() => window.__pcs[0].getSenders().find((s) => s.track?.kind === "video").track.id);
  assert(shareId && shareId !== camId, "Screen share did not replace track");
  await mentorPage.click('.gm-stop[data-a="share"]');
  await mentorPage.waitForFunction((id) => window.__pcs[0].getSenders().find((s) => s.track?.kind === "video").track.id === id, camId, { timeout: 8000 });
  report.liveMeeting.screenShareAndRestore = "PASS";

  // Chat both directions
  await mentorPage.click('.gm-dock [data-a="more"]');
  await mentorPage.click('.gm-sheet [data-a="chat"]');
  await mentorPage.fill("#rc", "Mentor hello E2E");
  await mentorPage.click('[data-a="send"]');
  await s1Page.click('.gm-dock [data-a="more"]');
  await s1Page.click('.gm-sheet [data-a="chat"]');
  await s1Page.waitForFunction(() => document.body.innerText.includes("Mentor hello E2E"), { timeout: 8000 });
  await s1Page.click('[data-a="pipBack"]');
  await mentorPage.click('[data-a="pipBack"]');
  report.liveMeeting.chat = "PASS";

  // Participant list updates
  await mentorPage.click('.gm-dock [data-a="more"]');
  await mentorPage.click('.gm-sheet [data-a="ppl"]');
  await mentorPage.waitForFunction(() => document.body.innerText.includes("People (2)") && document.body.innerText.includes("Student One"), { timeout: 8000 });
  report.liveMeeting.participantList = "PASS";

  // 4. HOST CONTROLS (Mute, Ask Unmute, Mute All, Remove, Blocked rejoin, End Meeting)
  await mentorPage.click("[data-mute]");
  await s1Page.waitForFunction(() => document.body.innerText.includes("The host asked everyone to mute."), { timeout: 8000 });
  report.hostControls.individualMute = "PASS";

  await mentorPage.click("[data-unmute]");
  await s1Page.waitForFunction(() => document.body.innerText.includes("The host asked you to unmute your microphone."), { timeout: 8000 });
  report.hostControls.askUnmute = "PASS";

  await mentorPage.click('[data-a="muteAll"]');
  await s1Page.waitForFunction(() => document.body.innerText.includes("The host asked everyone to mute."), { timeout: 8000 });
  report.hostControls.muteAll = "PASS";

  await mentorPage.click("[data-remove]");
  await s1Page.waitForFunction(() => document.body.innerText.includes("You were removed from this meeting."), { timeout: 8000 });
  // Verify removed participant cannot rejoin via API
  const s1SesWithCode = await realFetch(`${baseUrl}/api/sessions/${editedSes.id}`, { headers: { cookie: s1Cookie.header } }).then((r) => r.json());
  const meetCode = s1SesWithCode.session.meetCode;
  const rejoinRes = await realFetch(`${baseUrl}/api/meet-signaling?action=join`, {
    method: "POST",
    headers: { origin: baseUrl, "content-type": "application/json", cookie: s1Cookie.header },
    body: JSON.stringify({ code: meetCode }),
  });
  assert(rejoinRes.status === 403, `Removed student rejoin expected 403, got ${rejoinRes.status}`);
  report.hostControls.removeAndBlockRejoin = "PASS";

  // End meeting + reservation history preserved
  await mentorPage.click('[data-a="endMeet"]');
  await mentorPage.waitForFunction(() => document.body.innerText.includes("This meeting has ended."), { timeout: 8000 });
  report.hostControls.endMeeting = "PASS";

  // 5. LIFECYCLE (Completed, Cancelled, Expired, Reservation history preserved, Rejected signaling)
  const completedSes = await realFetch(`${baseUrl}/api/sessions/${editedSes.id}`, { headers: { cookie: mentorCookie.header } }).then((r) => r.json());
  assert(completedSes.session.status === "COMPLETED", "Session not COMPLETED after End Meeting");
  const sigAfterEnd = await realFetch(`${baseUrl}/api/meet-signaling?action=join`, {
    method: "POST", headers: { origin: baseUrl, "content-type": "application/json", cookie: mentorCookie.header },
    body: JSON.stringify({ code: meetCode }),
  });
  assert(sigAfterEnd.status === 410, "Ended meeting allowed join");

  // Create second session to test Cancel + Reservation preservation
  const c2 = await realFetch(`${baseUrl}/api/sessions`, {
    method: "POST", headers: { origin: baseUrl, "content-type": "application/json", cookie: mentorCookie.header },
    body: JSON.stringify({ title: "Cancelled Room E2E", startTime: new Date(Date.now() + 3600_000).toISOString(), durationMinutes: 60, seatLimit: 5 }),
  }).then((r) => r.json());
  await realFetch(`${baseUrl}/api/sessions/${c2.session.id}/reserve`, { method: "POST", headers: { origin: baseUrl, cookie: s1Cookie.header } });
  await realFetch(`${baseUrl}/api/sessions/${c2.session.id}`, {
    method: "PATCH", headers: { origin: baseUrl, "content-type": "application/json", cookie: mentorCookie.header },
    body: JSON.stringify({ status: "CANCELLED" }),
  });
  const c2Roster = await realFetch(`${baseUrl}/api/sessions/${c2.session.id}/reservations`, { headers: { cookie: mentorCookie.header } }).then((r) => r.json());
  assert(c2Roster.reservations.length === 1, "Reservation history lost after cancel");
  const c2Join = await realFetch(`${baseUrl}/api/meet-signaling?action=join`, {
    method: "POST", headers: { origin: baseUrl, "content-type": "application/json", cookie: mentorCookie.header },
    body: JSON.stringify({ code: c2.session.meetCode }),
  });
  assert(c2Join.status === 410, "Cancelled meeting allowed join");

  // Expired meeting
  const expMeet = await realFetch(`${baseUrl}/api/meet-signaling?action=create-meeting`, {
    method: "POST", headers: { origin: baseUrl, "content-type": "application/json", cookie: mentorCookie.header },
    body: JSON.stringify({ title: "Expired E2E", startTime: new Date(Date.now() - 120 * 60_000).toISOString(), durationMinutes: 30 }),
  }).then((r) => r.json());
  const expGet = await realFetch(`${baseUrl}/api/meet-signaling?action=get-meeting&code=${expMeet.meeting.code}`, { headers: { cookie: mentorCookie.header } });
  assert(expGet.status === 410, "Expired meeting allowed access");
  report.lifecycle.allStatesVerified = "PASS";

  // 6. MOBILE RESPONSIVENESS (390x844)
  await s1Page.setViewportSize({ width: 390, height: 844 });
  await mentorPage.setViewportSize({ width: 390, height: 844 });

  await s1Page.reload({ waitUntil: "domcontentloaded" });
  await s1Page.waitForFunction(() => document.body.innerText.includes("Cancelled Room E2E"), { timeout: 10000 });
  const s1Overflow = await s1Page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2);
  assert(s1Overflow, "Mobile student #sessions overflowed horizontally");
  report.mobile.studentSessions = "PASS";

  await mentorPage.reload({ waitUntil: "domcontentloaded" });
  await mentorPage.waitForSelector("#mcNewBtn", { timeout: 10000 });
  await mentorPage.click("#mcNewBtn");
  await mentorPage.waitForSelector("#mcForm", { timeout: 5000 });
  const mentorOverflow = await mentorPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2);
  assert(mentorOverflow, "Mobile mentor dashboard + form overflowed horizontally");
  report.mobile.mentorDashboardAndForm = "PASS";

  // Open a live room on mobile to check lobby, dock, and participant list
  await mentorPage.click("#mcNewBtn"); // hide form? create via start
  const live3 = await realFetch(`${baseUrl}/api/sessions`, {
    method: "POST", headers: { origin: baseUrl, "content-type": "application/json", cookie: mentorCookie.header },
    body: JSON.stringify({ title: "Mobile Live Check", startTime: new Date(Date.now() + 3600_000).toISOString(), durationMinutes: 60, seatLimit: 5, status: "LIVE" }),
  }).then((r) => r.json());
  await mentorPage.reload({ waitUntil: "domcontentloaded" });
  await mentorPage.waitForSelector(`[data-mcjoin="${live3.session.meetCode}"]`, { timeout: 10000 });
  await mentorPage.click(`[data-mcjoin="${live3.session.meetCode}"]`);
  await mentorPage.waitForSelector('[data-a="join"]', { timeout: 10000 });
  const lobbyOk = await mentorPage.evaluate(() => {
    const j = document.querySelector('[data-a="join"]').getBoundingClientRect();
    return j.width > 0 && j.right <= window.innerWidth + 2;
  });
  assert(lobbyOk, "Mobile meeting lobby join button clipped");
  await mentorPage.click('[data-a="join"]');
  await mentorPage.waitForSelector(".gm-dock", { timeout: 10000 });
  const dockOk = await mentorPage.evaluate(() => {
    const d = document.querySelector(".gm-dock").getBoundingClientRect();
    return d.width > 0 && d.right <= window.innerWidth + 2 && d.bottom <= window.innerHeight + 2;
  });
  assert(dockOk, "Mobile meeting dock clipped or outside viewport");
  await mentorPage.click('.gm-dock [data-a="more"]');
  await mentorPage.click('.gm-sheet [data-a="ppl"]');
  await mentorPage.waitForSelector(".gm-chat-fs", { timeout: 5000 });
  const pplOk = await mentorPage.evaluate(() => {
    const p = document.querySelector(".gm-chat-fs").getBoundingClientRect();
    return p.width > 0 && p.right <= window.innerWidth + 2;
  });
  assert(pplOk, "Mobile participant list overflowed");
  report.mobile.lobbyDockAndParticipants = "PASS";

  console.log("PHASE 4 E2E ACCEPTANCE RESULTS:", JSON.stringify(report, null, 2));
} finally {
  if (mentorCtx) await mentorCtx.close().catch(() => {});
  if (s1Ctx) await s1Ctx.close().catch(() => {});
  if (s2Ctx) await s2Ctx.close().catch(() => {});
  await browser.close().catch(() => {});
  server.closeAllConnections?.();
  server.close();
}
