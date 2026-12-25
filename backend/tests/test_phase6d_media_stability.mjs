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
  throw new Error("Playwright not found. Set PW_CORE_PATH or install playwright/playwright-core.");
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
      "--enable-usermedia-screen-capturing",
      "--allow-http-screen-capture",
      "--auto-select-desktop-capture-source=Entire screen",
      "--no-sandbox",
    ],
  };
  if (chromePath) launchOpts.executablePath = chromePath;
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
    res.end(JSON.stringify({ ok: true, market: [], sessions: [{ id: "ses-test-6d", day: "Mon", title: "Phase 6D 60s Stability", timeLabel: "Live", seatLimit: 20, seatsLeft: 19, meetCode: activeMeetCode, status: "LIVE" }] })); return;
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
const cr = await (await realFetch(`${baseUrl}/api/meet-signaling?action=create-meeting`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl, Cookie: mentorCookie.header }, body: JSON.stringify({ title: "Phase 6D 60s Stability" }) })).json();
activeMeetCode = cr.meeting.code;
store.set(`nt:ws:rsv:${cr.session.id}:${users.student.id}`, JSON.stringify({ userId: users.student.id, sessionId: cr.session.id }));

const browser = await launchBrowser();
const mentorCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const studentCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await mentorCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
await studentCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
await mentorCtx.addCookies([{ name: mentorCookie.name, value: mentorCookie.value, url: baseUrl }]);
await studentCtx.addCookies([{ name: studentCookie.name, value: studentCookie.value, url: baseUrl }]);

const observerScript = () => {
  const N = window.RTCPeerConnection;
  window.__pcs = [];
  window.RTCPeerConnection = function (...a) { const p = new N(...a); window.__pcs.push(p); return p; };
  window.RTCPeerConnection.prototype = N.prototype;
};
await mentorCtx.addInitScript(observerScript);
await studentCtx.addInitScript(observerScript);

const mPage = await mentorCtx.newPage();
const sPage = await studentCtx.newPage();

try {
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

  await mPage.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });
  await sPage.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });

  // Verify orientation: remote video unmirrored (none) and upright, local selfie mirrored horizontally only
  const orient = await mPage.evaluate(() => {
    const pv = document.querySelector("#pv");
    const rv = document.querySelector("[data-rvid]");
    return {
      pvTransform: pv ? getComputedStyle(pv).transform : "",
      rvTransform: rv ? getComputedStyle(rv).transform : "",
    };
  });
  assert(orient.rvTransform === "none", `Remote video transform must be none, got ${orient.rvTransform}`);
  assert(orient.pvTransform.includes("-1, 0, 0, 1"), `Local selfie transform should be horizontal mirror only, got ${orient.pvTransform}`);

  // Install continuous MutationObserver for 60s
  for (const p of [mPage, sPage]) {
    await p.evaluate(() => {
      window._stab = { rvidRef: document.querySelector("[data-rvid]"), raudRef: document.querySelector("[data-raud]"), rvidReplaced: 0, raudReplaced: 0, domAudRemoved: 0, domRvidRemoved: 0 };
      const st = document.querySelector("#gmStage");
      new MutationObserver((muts) => {
        for (const m of muts) {
          m.removedNodes.forEach((n) => {
            if (n.nodeType !== 1) return;
            if (n.matches && n.matches("[data-rvid]")) window._stab.domRvidRemoved++;
            if (n.matches && n.matches("[data-raud]")) window._stab.domAudRemoved++;
            if (n.querySelector && n.querySelector("[data-raud]")) window._stab.domAudRemoved++;
          });
        }
      }).observe(st, { childList: true, subtree: true });
    });
  }

  // Run 60 seconds of active classroom usage: mic/cam toggles, chat, settings, screen share start/hide/stop
  for (let sec = 0; sec <= 60; sec += 4) {
    if (sec === 8) { await mPage.click('.gm-dock [data-a="mic"]'); await mPage.click('.gm-dock [data-a="mic"]'); }
    if (sec === 16) {
      await mPage.click('.gm-dock [data-a="more"]');
      await mPage.waitForSelector('.gm-sheet [data-a="chat"]');
      await mPage.click('.gm-sheet [data-a="chat"]');
      await mPage.waitForSelector("#pvPip");
      const pipOk = await mPage.evaluate(() => !!document.querySelector("#pvPip")?.srcObject && document.querySelectorAll("#pv").length === 1);
      assert(pipOk, "PiP missing srcObject or duplicate #pv when Chat open");
      await mPage.click(".gm-pip");
    }
    if (sec === 24) {
      await mPage.click('.gm-dock [data-a="more"]');
      await mPage.waitForSelector('.gm-sheet [data-a="share"]');
      await mPage.click('.gm-sheet [data-a="share"]');
      await mPage.waitForSelector('.gm-stop[data-a="share"]');
      await mPage.click('[data-a="toggleSharePrev"]');
      await mPage.waitForSelector(".gm-share-hidden");
      await mPage.click('[data-a="toggleSharePrev"]');
    }
    if (sec === 36) {
      await mPage.click('.gm-stop[data-a="share"]');
    }
    if (sec === 44) {
      await sPage.click('.gm-dock [data-a="more"]');
      await sPage.waitForSelector('.gm-sheet [data-a="set"]');
      await sPage.click('.gm-sheet [data-a="set"]');
      await sPage.waitForSelector("#pvPip");
      await sPage.click(".gm-pip");
    }
    for (const p of [mPage, sPage]) {
      await p.evaluate(() => {
        const rv = document.querySelector("[data-rvid]");
        const ra = document.querySelector("[data-raud]");
        if (window._stab.rvidRef && rv && rv !== window._stab.rvidRef) { window._stab.rvidReplaced++; window._stab.rvidRef = rv; }
        if (window._stab.raudRef && ra && ra !== window._stab.raudRef) { window._stab.raudReplaced++; window._stab.raudRef = ra; }
      });
    }
    if (sec < 60) await new Promise((r) => setTimeout(r, 4000));
  }

  const getSummary = async (p) => p.evaluate(async () => {
    const pc = window.__pcs.find((x) => x.connectionState === "connected") || window.__pcs[0];
    const st = await pc.getStats();
    let outV = 0, outA = 0, inV = 0, inA = 0, fDec = 0;
    st.forEach((r) => {
      if (r.type === "outbound-rtp" && r.kind === "video") outV += r.bytesSent || 0;
      if (r.type === "outbound-rtp" && r.kind === "audio") outA += r.bytesSent || 0;
      if (r.type === "inbound-rtp" && r.kind === "video") { inV += r.bytesReceived || 0; fDec += r.framesDecoded || 0; }
      if (r.type === "inbound-rtp" && r.kind === "audio") inA += r.bytesReceived || 0;
    });
    const ra = document.querySelector("[data-raud]");
    return {
      stab: window._stab,
      outV, outA, inV, inA, fDec,
      raPaused: ra ? ra.paused : null,
      raMuted: ra ? ra.muted : null,
      raVol: ra ? ra.volume : null,
    };
  });

  const mSum = await getSummary(mPage);
  const sSum = await getSummary(sPage);
  assert(mSum.stab.rvidReplaced === 0 && mSum.stab.raudReplaced === 0 && mSum.stab.domAudRemoved === 0, `Mentor node replacement during 60s: ${JSON.stringify(mSum.stab)}`);
  assert(sSum.stab.rvidReplaced === 0 && sSum.stab.raudReplaced === 0 && sSum.stab.domAudRemoved === 0, `Student node replacement during 60s: ${JSON.stringify(sSum.stab)}`);
  assert(mSum.outV > 0 && mSum.inV > 0 && mSum.outA > 0 && mSum.inA > 0 && mSum.fDec > 100, `Mentor RTP insufficient: ${JSON.stringify(mSum)}`);
  assert(sSum.outV > 0 && sSum.inV > 0 && sSum.outA > 0 && sSum.inA > 0 && sSum.fDec > 100, `Student RTP insufficient: ${JSON.stringify(sSum)}`);
  assert(mSum.raPaused === false && sSum.raPaused === false, "Remote audio was paused at end of 60s test");

  console.log("PHASE 6D 60s STABILITY PASSED:", JSON.stringify({ mentor: mSum, student: sSum }));
} finally {
  await mentorCtx.close().catch(() => {});
  await studentCtx.close().catch(() => {});
  await browser.close().catch(() => {});
  server.close();
}
