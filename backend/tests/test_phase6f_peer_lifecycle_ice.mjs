import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const require = createRequire(import.meta.url);

function loadPlaywright() {
  const customPath = String(process.env.PW_CORE_PATH || "").trim();
  if (customPath) return require(path.resolve(customPath));
  for (const pkg of ["playwright", "playwright-core"]) {
    try { return require(pkg); } catch {}
  }
  throw new Error("Playwright not found.");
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

const store = new Map(), lists = new Map(), sets = new Map();
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  if (!String(url).startsWith("https://kv.local.test")) return realFetch(url, options);
  const cmd = JSON.parse(options.body);
  const [op, key, a, b] = cmd;
  let result = null;
  if (op === "GET") result = store.has(key) ? store.get(key) : null;
  if (op === "SET") { if (cmd.includes("NX") && store.has(key)) result = null; else { store.set(key, a); result = "OK"; } }
  if (op === "DEL") { store.delete(key); lists.delete(key); sets.delete(key); result = 1; }
  if (op === "EXPIRE") result = 1;
  if (op === "EVAL" && String(cmd[1]).includes("redis.call('GET'")) result = store.get(cmd[3]) === cmd[4] ? (store.delete(cmd[3]), 1) : 0;
  if (op === "INCR") { const n = Number(store.get(key) || 0) + 1; store.set(key, String(n)); result = n; }
  if (op === "SADD") { const s = sets.get(key) || new Set(); s.add(a); sets.set(key, s); result = 1; }
  if (op === "SMEMBERS") result = Array.from(sets.get(key) || []);
  if (op === "HSET") { const h = JSON.parse(store.get(key) || "{}"); h[a] = b; store.set(key, JSON.stringify(h)); result = 1; }
  if (op === "HGET") result = JSON.parse(store.get(key) || "{}")[a] || null;
  if (op === "HDEL") { const h = JSON.parse(store.get(key) || "{}"); delete h[a]; store.set(key, JSON.stringify(h)); result = 1; }
  if (op === "HGETALL") result = Object.entries(JSON.parse(store.get(key) || "{}")).flat();
  if (op === "LPUSH") { const l = lists.get(key) || []; l.unshift(a); lists.set(key, l); result = l.length; }
  if (op === "RPOP") { const l = lists.get(key) || []; result = l.pop() || null; lists.set(key, l); }
  return { ok: true, status: 200, json: async () => ({ result }) };
};

process.env.AUTH_SECRET = "local-test-auth-secret";
process.env.KV_REST_API_URL = "https://kv.local.test";
process.env.KV_REST_API_TOKEN = "local-test-kv-token";
process.env.MENTOR_EMAILS = "mentor@example.com";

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
  return { name: "nt_session", value: `v1.${body}.${sig}`, header: `nt_session=${encodeURIComponent(`v1.${body}.${sig}`)}` };
}

const mentorCookie = cookiePair(users.mentor), studentCookie = cookiePair(users.student);
const htmlBytes = readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const { default: meetHandler } = await import("../../api/meet-signaling.js");

let activeMeetCode = "";
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/" || url.pathname === "/pipforge_trading_chart_v7.html") {
    res.statusCode = 200; res.setHeader("content-type", "text/html; charset=utf-8"); res.end(htmlBytes); return;
  }
  if (url.pathname === "/api/auth" || url.pathname === "/api/auth/me") {
    const isMentor = (req.headers.cookie || "").includes(encodeURIComponent(mentorCookie.value));
    res.statusCode = 200; res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, authenticated: true, user: isMentor ? users.mentor : users.student })); return;
  }
  if (url.pathname === "/api/sessions") {
    res.statusCode = 200; res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, market: [], sessions: [{ id: "ses-test-6f", day: "Mon", title: "Phase 6F", timeLabel: "Live", seatLimit: 20, seatsLeft: 19, meetCode: activeMeetCode, status: "LIVE" }] })); return;
  }
  if (url.pathname === "/api/meet-signaling") {
    const chunks = []; req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      req.body = raw ? JSON.parse(raw) : {}; req.query = Object.fromEntries(url.searchParams.entries());
      const vRes = { _s: 200, _h: {}, status(c) { this._s = c; return this; }, setHeader(k, v) { this._h[k] = v; }, end(b = "") { res.statusCode = this._s; for (const [k, v] of Object.entries(this._h)) res.setHeader(k, v); res.end(b); }, json(o) { res.statusCode = this._s; for (const [k, v] of Object.entries(this._h)) res.setHeader(k, v); res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); } };
      await meetHandler(req, vRes);
    });
    return;
  }
  res.statusCode = 404; res.end("not found");
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const api = async (action, cookieHeader, body) => {
  const r = await realFetch(`${baseUrl}/api/meet-signaling?action=${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl, Cookie: cookieHeader },
    body: JSON.stringify(body || {}),
  });
  return { status: r.status, data: await r.json() };
};

try {
  // 1-3: API Peer Ownership & Expiry Tests
  const cr = await api("create-meeting", mentorCookie.header, { title: "Phase 6F API" });
  activeMeetCode = cr.data.meeting.code;
  store.set(`nt:ws:rsv:${cr.data.session.id}:${users.student.id}`, JSON.stringify({ userId: users.student.id, sessionId: cr.data.session.id }));

  const mj = await api("join", mentorCookie.header, { code: activeMeetCode });
  const sj1 = await api("join", studentCookie.header, { code: activeMeetCode });
  assert(mj.status === 200 && sj1.status === 200, "Initial joins failed");

  // Test 2: Another user's peer ID still returns strict 403
  const hijack = await api("poll", studentCookie.header, { code: activeMeetCode, peerId: mj.data.peerId });
  assert(hijack.status === 403 && hijack.data.error === "forbidden" && hijack.data.message.includes("does not belong to you"), `Expected 403 forbidden for foreign peerId, got ${JSON.stringify(hijack)}`);

  // Test 3: Duplicate join returns peer_replaced (409) for old peer, then clears marker
  const sj2 = await api("join", studentCookie.header, { code: activeMeetCode });
  assert(sj2.status === 200 && sj2.data.peerId !== sj1.data.peerId, "Duplicate join failed");
  const oldPoll = await api("poll", studentCookie.header, { code: activeMeetCode, peerId: sj1.data.peerId });
  assert(oldPoll.status === 409 && oldPoll.data.error === "peer_replaced", `Expected 409 peer_replaced for evicted peer, got ${JSON.stringify(oldPoll)}`);

  // Test 1: Expired peer (deleted from presence hash without eviction marker) returns peer_expired (410)
  const pres = JSON.parse(store.get(`nt:meet:presence:${activeMeetCode}`));
  delete pres[sj2.data.peerId];
  store.set(`nt:meet:presence:${activeMeetCode}`, JSON.stringify(pres));
  const expPoll = await api("poll", studentCookie.header, { code: activeMeetCode, peerId: sj2.data.peerId });
  assert(expPoll.status === 410 && expPoll.data.error === "peer_expired", `Expected 410 peer_expired for missing peer, got ${JSON.stringify(expPoll)}`);

  // Test 6: ICE restart bounded retries & cooldown in createMeetRtc
  const startIdx = htmlBytes.indexOf("function createMeetRtc(opts){");
  const endIdx = htmlBytes.indexOf("window._createMeetRtc=createMeetRtc;");
  const fnCode = `(function(){\n${htmlBytes.slice(startIdx, endIdx)}\nreturn createMeetRtc;\n})()`;
  const createMeetRtc = new vm.Script(fnCode).runInThisContext();

  const offers = [];
  class FakePC {
    constructor() {
      this.connectionState = "new";
      this.iceConnectionState = "new";
      this.signalingState = "stable";
      this.restartIceCalled = 0;
    }
    addTransceiver() { return { sender: {}, receiver: {} }; }
    restartIce() { this.restartIceCalled++; }
    async createOffer(opts) { return { type: "offer", sdp: opts?.iceRestart ? "restart" : "init" }; }
    async setLocalDescription(d) { this.localDescription = d; }
    close() { this.connectionState = "closed"; }
  }

  const rtc = createMeetRtc({
    RTCPeerConnection: FakePC,
    RTCSessionDescription: function (d) { return d; },
    RTCIceCandidate: function (c) { return c; },
    meetCall: async (act, p) => { if (act === "signal" && p.type === "offer") offers.push(p); return { r: { ok: true }, d: { ok: true } }; },
    getCode: () => "c",
    getPeerId: () => "peer-a",
    maxIceRestarts: 3,
    iceRestartCooldownMs: 30,
  });
  await rtc.syncPeers([{ peerId: "peer-a" }, { peerId: "peer-b" }]);
  const entry = rtc.getPcMap().get("peer-b");
  assert(offers.length === 1, "Expected initial offer");
  // Emit two simultaneous failures -> only 1 restart offer sent during cooldown
  entry.pc.connectionState = "failed";
  entry.pc.onconnectionstatechange();
  entry.pc.onconnectionstatechange();
  await new Promise((r) => setTimeout(r, 10));
  assert(entry.pc.restartIceCalled === 1 && offers.length === 2, `Expected 1 restart during cooldown, got ${entry.pc.restartIceCalled}`);
  // After cooldown -> retries #2 and #3, then stops at maxIceRestarts=3
  await new Promise((r) => setTimeout(r, 40));
  entry.pc.onconnectionstatechange();
  await new Promise((r) => setTimeout(r, 40));
  entry.pc.onconnectionstatechange();
  await new Promise((r) => setTimeout(r, 40));
  entry.pc.onconnectionstatechange();
  await new Promise((r) => setTimeout(r, 10));
  assert(entry.pc.restartIceCalled === 3 && offers.length === 4, `Expected bounded 3 restarts, got ${entry.pc.restartIceCalled}`);
  rtc.closeAll();

  // Tests 4, 5, 7: Chrome browser auto-rejoin on peer_expired + no infinite loop on peer_replaced + no duplicate PCs
  const browser = await launchBrowser();
  const mCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const sCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await mCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await sCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await mCtx.addCookies([{ name: mentorCookie.name, value: mentorCookie.value, url: baseUrl }]);
  await sCtx.addCookies([{ name: studentCookie.name, value: studentCookie.value, url: baseUrl }]);

  const init = () => {
    const N = window.RTCPeerConnection;
    window.__pcs = [];
    window.RTCPeerConnection = function (...a) { const p = new N(...a); window.__pcs.push(p); return p; };
    window.RTCPeerConnection.prototype = N.prototype;
  };
  await mCtx.addInitScript(init);
  await sCtx.addInitScript(init);

  const mPage = await mCtx.newPage();
  const sPage = await sCtx.newPage();
  for (const [p, u] of [[mPage, users.mentor], [sPage, users.student]]) {
    await p.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
    await p.evaluate((usr) => localStorage.setItem("mnt_u", JSON.stringify(usr)), u);
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector(`[data-join="${activeMeetCode}"]`, { timeout: 10000 });
    await p.click(`[data-join="${activeMeetCode}"]`);
    await p.waitForSelector('[data-a="join"]', { timeout: 10000 });
    await p.click('[data-a="join"]');
    await p.waitForSelector(".gm-dock", { timeout: 10000 });
  }
  await sPage.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });

  // Expire Student's peer record in Redis while Student stays open -> Student auto-rejoins & reconnects without duplicate open PCs
  const presMap = JSON.parse(store.get(`nt:meet:presence:${activeMeetCode}`));
  for (const [pid, rawP] of Object.entries(presMap)) {
    if (JSON.parse(rawP).userId === users.student.id) delete presMap[pid];
  }
  store.set(`nt:meet:presence:${activeMeetCode}`, JSON.stringify(presMap));

  // Wait for auto-rejoin (within ~2.5s poll) -> new connected PC, old PC closed (only 1 non-closed PC)
  await sPage.waitForFunction(() => {
    const open = (window.__pcs || []).filter((p) => p.connectionState !== "closed");
    return window.__pcs.length >= 2 && open.length === 1 && open[0].connectionState === "connected";
  }, null, { timeout: 15000 });

  // Now simulate duplicate join for Student -> Student page receives peer_replaced and stops cleanly (no rejoin loop)
  const dupJoin = await api("join", studentCookie.header, { code: activeMeetCode });
  assert(dupJoin.status === 200, "Duplicate API join failed");
  await sPage.waitForSelector(".meet-err", { timeout: 10000 });
  const errMsg = await sPage.textContent(".meet-err");
  assert(errMsg.includes("another tab or device"), `Expected peer_replaced message, got ${errMsg}`);
  const pcCountAtStop = await sPage.evaluate(() => window.__pcs.length);
  await new Promise((r) => setTimeout(r, 2500));
  const pcCountAfter = await sPage.evaluate(() => window.__pcs.length);
  assert(pcCountAfter === pcCountAtStop, "Unexpected rejoin attempt after peer_replaced");

  await mCtx.close();
  await sCtx.close();
  await browser.close();

  console.log("PHASE 6F PEER LIFECYCLE & ICE TESTS PASSED (7/7 scenarios)");
} finally {
  server.close();
}
