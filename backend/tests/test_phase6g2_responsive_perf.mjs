import { createServer } from "node:http";
import { createHmac } from "node:crypto";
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
  throw new Error("Playwright not found.");
}

async function launchBrowser() {
  const { chromium } = loadPlaywright();
  const chromePath = String(process.env.CHROME_PATH || "").trim();
  const launchOpts = {
    headless: true,
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--enable-usermedia-screen-capturing",
      "--allow-http-screen-capture",
      "--auto-select-desktop-capture-source=Entire screen",
      "--no-sandbox",
    ],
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
    res.end(JSON.stringify({ ok: true, market: [], sessions: [{ id: "ses-test-6g2", day: "Mon", title: "Phase 6G.2 UI", timeLabel: "Live", seatLimit: 20, seatsLeft: 19, meetCode: activeMeetCode, status: "LIVE" }] })); return;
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
const cr = await (await realFetch(`${baseUrl}/api/meet-signaling?action=create-meeting`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl, Cookie: mentorCookie.header }, body: JSON.stringify({ title: "Phase 6G.2 UI" }) })).json();
activeMeetCode = cr.meeting.code;
store.set(`nt:ws:rsv:${cr.session.id}:${users.student.id}`, JSON.stringify({ userId: users.student.id, sessionId: cr.session.id }));

const browser = await launchBrowser();
try {
  const dCtx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await dCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await mCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await dCtx.addCookies([{ name: mentorCookie.name, value: mentorCookie.value, url: baseUrl }]);
  await mCtx.addCookies([{ name: studentCookie.name, value: studentCookie.value, url: baseUrl }]);

  const initPc = () => {
    const N = window.RTCPeerConnection;
    window.__pcs = [];
    window.RTCPeerConnection = function (...a) { const p = new N(...a); window.__pcs.push(p); return p; };
    window.RTCPeerConnection.prototype = N.prototype;
  };
  await dCtx.addInitScript(initPc);
  await mCtx.addInitScript(initPc);
  await mCtx.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", { configurable: true, value: undefined });
  });

  const dPage = await dCtx.newPage();
  const mPage = await mCtx.newPage();
  for (const [p, u] of [[dPage, users.mentor], [mPage, users.student]]) {
    await p.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
    await p.evaluate((usr) => localStorage.setItem("mnt_u", JSON.stringify(usr)), u);
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector(`[data-join="${activeMeetCode}"]`, { timeout: 10000 });
    await p.click(`[data-join="${activeMeetCode}"]`);
    await p.waitForSelector('[data-a="join"]', { timeout: 10000 });
    await p.click('[data-a="join"]');
    await p.waitForSelector(".gm-dock", { timeout: 10000 });
  }

  await dPage.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), null, { timeout: 20000 });
  await mPage.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), null, { timeout: 20000 });

  // 1. Mobile viewports 360x800, 390x844, 412x915: no overflow, balanced 2-person tiles, dock below body, >=44px touch buttons
  for (const vp of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 412, height: 915 }]) {
    await mPage.setViewportSize(vp);
    await new Promise((r) => setTimeout(r, 150));
    const layout = await mPage.evaluate(() => {
      const vw = window.innerWidth;
      const sw = document.documentElement.scrollWidth;
      const stage = document.querySelector("#gmStage");
      const tiles = [...stage.querySelectorAll("[data-tile],[data-selftile]")].map((t) => t.getBoundingClientRect());
      const dock = document.querySelector(".gm-dock")?.getBoundingClientRect();
      const body = document.querySelector(".gm-body")?.getBoundingClientRect();
      const btns = [...document.querySelectorAll(".gm-btn")].map((b) => b.getBoundingClientRect());
      return { vw, sw, count: stage.dataset.count, tiles, dock, body, btns };
    });
    assert(layout.sw <= layout.vw, `Mobile overflow at ${vp.width}x${vp.height}: ${layout.sw} > ${layout.vw}`);
    assert(layout.count === "2" && layout.tiles.length === 2, `Expected 2 tiles, got ${layout.tiles.length}`);
    assert(Math.abs(layout.tiles[0].height - layout.tiles[1].height) < 30, `Uneven mobile tiles at ${vp.width}: ${JSON.stringify(layout.tiles)}`);
    assert(layout.dock.top >= layout.body.bottom - 2, `Dock overlaps video area at ${vp.width}`);
    assert(layout.btns.every((b) => b.width >= 44 && b.height >= 44), `Touch target <44px at ${vp.width}`);
  }

  // 2. Desktop viewports 1366x768 and 1920x1080: no overflow, balanced 2-col layout, dock below body
  for (const vp of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
    await dPage.setViewportSize(vp);
    await new Promise((r) => setTimeout(r, 150));
    const dLayout = await dPage.evaluate(() => {
      const vw = window.innerWidth;
      const sw = document.documentElement.scrollWidth;
      const tiles = [...document.querySelectorAll("#gmStage [data-tile], #gmStage [data-selftile]")].map((t) => t.getBoundingClientRect());
      const dock = document.querySelector(".gm-dock")?.getBoundingClientRect();
      const body = document.querySelector(".gm-body")?.getBoundingClientRect();
      return { vw, sw, tiles, dock, body };
    });
    assert(dLayout.sw <= dLayout.vw, `Desktop overflow at ${vp.width}x${vp.height}`);
    assert(dLayout.tiles.length === 2 && Math.abs(dLayout.tiles[0].height - dLayout.tiles[1].height) < 5, `Uneven desktop tiles at ${vp.width}`);
    assert(dLayout.dock.top >= dLayout.body.bottom - 2, `Desktop dock overlaps body at ${vp.width}`);
  }

  // 3. Stale connection warning correction & collapsed diagnostics toggle
  await mPage.evaluate(() => {
    const pc = window.__pcs[0];
    Object.defineProperty(pc, "connectionState", { configurable: true, get: () => "disconnected" });
    pc.onconnectionstatechange();
  });
  await mPage.waitForSelector('[data-a="toggleDiag"]', { timeout: 5000 });
  const collapsedDiag = await mPage.evaluate(() => ({
    note: document.querySelector(".meet-note")?.textContent || "",
    diagVisible: document.querySelectorAll(".meet-diag").length,
  }));
  assert(collapsedDiag.note.includes("interrupted") && collapsedDiag.diagVisible === 0, `Diagnostics should be collapsed by default: ${JSON.stringify(collapsedDiag)}`);

  await mPage.click('[data-a="toggleDiag"]');
  await mPage.waitForSelector(".meet-diag", { timeout: 3000 });
  await mPage.click('[data-a="toggleDiag"]');
  await mPage.waitForFunction(() => document.querySelectorAll(".meet-diag").length === 0, null, { timeout: 3000 });

  // Simulate recovery back to connected -> stale "interrupted" note clears!
  await mPage.evaluate(() => {
    const pc = window.__pcs[0];
    Object.defineProperty(pc, "connectionState", { configurable: true, get: () => "connected" });
    pc.onconnectionstatechange();
  });
  await mPage.waitForFunction(() => !document.querySelector(".meet-note"), null, { timeout: 5000 });

  // 4. Desktop screen share + Mobile receiving + Audio/Cam toggles
  await dPage.click('.gm-dock [data-a="more"]');
  await dPage.waitForSelector('.gm-sheet [data-a="share"]', { timeout: 5000 });
  await dPage.click('.gm-sheet [data-a="share"]');
  await dPage.waitForSelector('.gm-stop[data-a="share"]', { timeout: 8000 });
  await mPage.waitForFunction(() => document.querySelector("#gmStage")?.dataset.sharing === "1", null, { timeout: 8000 });

  await mPage.click('.gm-dock [data-a="mic"]');
  await mPage.click('.gm-dock [data-a="mic"]');
  await mPage.click('.gm-dock [data-a="cam"]');
  await mPage.click('.gm-dock [data-a="cam"]');
  await dPage.click('.gm-stop[data-a="share"]');

  await dCtx.close();
  await mCtx.close();
  console.log("PHASE 6G.2 RESPONSIVE & PERF TESTS PASSED (7/7 scenarios)");
} finally {
  await browser.close().catch(() => {});
  server.close();
}
