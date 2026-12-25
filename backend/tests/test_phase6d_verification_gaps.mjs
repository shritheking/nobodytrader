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
    res.end(JSON.stringify({ ok: true, market: [], sessions: [{ id: "ses-test-gaps", day: "Mon", title: "Phase 6D Gaps", timeLabel: "Live", seatLimit: 20, seatsLeft: 19, meetCode: activeMeetCode, status: "LIVE" }] })); return;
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
const cr = await (await realFetch(`${baseUrl}/api/meet-signaling?action=create-meeting`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl, Cookie: mentorCookie.header }, body: JSON.stringify({ title: "Phase 6D Gaps" }) })).json();
activeMeetCode = cr.meeting.code;
store.set(`nt:ws:rsv:${cr.session.id}:${users.student.id}`, JSON.stringify({ userId: users.student.id, sessionId: cr.session.id }));

const browser = await launchBrowser();
const results = {};

try {
  // =========================================================================
  // TEST 1 (Autoplay Block) & TEST 3 (Display Surface Variants)
  // =========================================================================
  const mentorCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const studentCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await mentorCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await studentCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await mentorCtx.addCookies([{ name: mentorCookie.name, value: mentorCookie.value, url: baseUrl }]);
  await studentCtx.addCookies([{ name: studentCookie.name, value: studentCookie.value, url: baseUrl }]);

  // PC observer + simulated displaySurface override on mentor
  await mentorCtx.addInitScript(() => {
    const N = window.RTCPeerConnection;
    window.__pcs = [];
    window.RTCPeerConnection = function (...a) { const p = new N(...a); window.__pcs.push(p); return p; };
    window.RTCPeerConnection.prototype = N.prototype;

    window.__mockSurface = "monitor";
    const origGdm = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = async (opts) => {
      const st = await origGdm(opts);
      const vt = st.getVideoTracks()[0];
      if (vt) {
        const origSettings = vt.getSettings ? vt.getSettings.bind(vt) : () => ({});
        vt.getSettings = () => ({ ...origSettings(), displaySurface: window.__mockSurface });
      }
      return st;
    };
  });

  // PC observer + simulated NotAllowedError on HTMLAudioElement.prototype.play on student
  await studentCtx.addInitScript(() => {
    const N = window.RTCPeerConnection;
    window.__pcs = [];
    window.RTCPeerConnection = function (...a) { const p = new N(...a); window.__pcs.push(p); return p; };
    window.RTCPeerConnection.prototype = N.prototype;

    window.__blockAutoplay = true;
    window.__audioPlayAttempts = 0;
    window.__audioPlaySuccess = 0;
    const origPlay = HTMLAudioElement.prototype.play;
    HTMLAudioElement.prototype.play = function () {
      window.__audioPlayAttempts++;
      if (window.__blockAutoplay) {
        const err = new Error("play() failed because the user didn't interact with the document first.");
        err.name = "NotAllowedError";
        return Promise.reject(err);
      }
      window.__audioPlaySuccess++;
      return origPlay.apply(this, arguments);
    };
  });

  const mPage = await mentorCtx.newPage();
  const sPage = await studentCtx.newPage();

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

  // TEST 1 assertions on Student page
  await sPage.waitForSelector('[data-a="unlockAudio"]', { timeout: 10000 });
  const beforeUnlock = await sPage.evaluate(() => {
    const aud = document.querySelector("[data-raud]");
    window.__savedRaudStream = aud ? aud.srcObject : null;
    return {
      btnText: document.querySelector('[data-a="unlockAudio"]')?.textContent || "",
      hasSrc: !!(aud && aud.srcObject),
      attempts: window.__audioPlayAttempts,
    };
  });
  assert(beforeUnlock.btnText.includes("Tap to enable audio"), `Missing unlock button text: ${beforeUnlock.btnText}`);
  assert(beforeUnlock.hasSrc && beforeUnlock.attempts >= 1, `Expected audio stream & play attempt: ${JSON.stringify(beforeUnlock)}`);

  // Allow playback on genuine user click of "Tap to enable audio"
  await sPage.evaluate(() => { window.__blockAutoplay = false; });
  await sPage.click('[data-a="unlockAudio"]');
  await sPage.waitForFunction(() => !document.querySelector('[data-a="unlockAudio"]'), { timeout: 5000 });
  const afterUnlock = await sPage.evaluate(() => {
    const aud = document.querySelector("[data-raud]");
    return {
      sameStream: !!(aud && aud.srcObject === window.__savedRaudStream),
      paused: aud ? aud.paused : null,
      successes: window.__audioPlaySuccess,
    };
  });
  assert(afterUnlock.sameStream && afterUnlock.paused === false && afterUnlock.successes >= 1, `Audio unlock failed: ${JSON.stringify(afterUnlock)}`);
  results.test1_audioAutoplayRecovery = "PASS (simulated NotAllowedError + genuine click recovery)";

  // TEST 3 assertions on Mentor page across monitor, window, browser
  await mPage.evaluate(() => {
    window.__surfObs = { domRvidRemoved: 0, domAudRemoved: 0 };
    const st = document.querySelector("#gmStage");
    new MutationObserver((muts) => {
      for (const m of muts) {
        m.removedNodes.forEach((n) => {
          if (n.nodeType !== 1) return;
          if (n.matches && n.matches("[data-rvid]")) window.__surfObs.domRvidRemoved++;
          if (n.matches && n.matches("[data-raud]")) window.__surfObs.domAudRemoved++;
          if (n.querySelector && n.querySelector("[data-raud]")) window.__surfObs.domAudRemoved++;
        });
      }
    }).observe(st, { childList: true, subtree: true });
  });

  const beforeCamTrackId = await mPage.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    return pc.getSenders().find((s) => s.track && s.track.kind === "video")?.track?.id || null;
  });

  for (const surface of ["monitor", "window", "browser"]) {
    await mPage.evaluate((s) => { window.__mockSurface = s; }, surface);
    await mPage.click('.gm-dock [data-a="more"]');
    await mPage.waitForSelector('.gm-sheet [data-a="share"]', { timeout: 5000 });
    await mPage.click('.gm-sheet [data-a="share"]');
    await mPage.waitForSelector('.gm-stop[data-a="share"]', { timeout: 8000 });

    const warnState = await mPage.evaluate(() => {
      const el = document.querySelector(".gm-share-warn");
      return {
        visible: !!(el && getComputedStyle(el).display !== "none"),
        text: el ? el.textContent : "",
      };
    });
    if (surface === "monitor") {
      assert(warnState.visible && warnState.text.includes("browser tab or separate window"), `Expected monitor warning, got ${JSON.stringify(warnState)}`);
    } else {
      assert(!warnState.visible && warnState.text === "", `Did not expect monitor warning for ${surface}, got ${JSON.stringify(warnState)}`);
    }

    // Hide/show preview in all 3 cases
    await mPage.click('[data-a="toggleSharePrev"]');
    await mPage.waitForSelector(".gm-share-hidden", { timeout: 3000 });
    assert((await mPage.evaluate(() => document.querySelectorAll(".gm-share-box video").length)) === 0, `Preview not hidden for ${surface}`);
    await mPage.click('[data-a="toggleSharePrev"]');
    await mPage.waitForSelector(".gm-share-box #pv", { timeout: 3000 });

    // Stop sharing & verify camera restored
    await mPage.click('.gm-stop[data-a="share"]');
    await mPage.waitForFunction((origId) => {
      const pc = window.__pcs.find((p) => p.connectionState === "connected");
      const vs = pc.getSenders().find((s) => s.track && s.track.kind === "video");
      return vs && vs.track && vs.track.id === origId && !document.querySelector(".gm-share-box");
    }, beforeCamTrackId, { timeout: 8000 });
  }

  const surfObs = await mPage.evaluate(() => window.__surfObs);
  assert(surfObs.domRvidRemoved === 0 && surfObs.domAudRemoved === 0, `Remote nodes removed during surface transitions: ${JSON.stringify(surfObs)}`);
  results.test3_displaySurfaceVariants = "PASS (simulated displaySurface: monitor/window/browser)";

  await mentorCtx.close();
  await studentCtx.close();

  // =========================================================================
  // TEST 2 — CAMERA REACQUISITION (Audio-only start -> Denied retry -> Allowed retry)
  // =========================================================================
  const cr2 = await (await realFetch(`${baseUrl}/api/meet-signaling?action=create-meeting`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl, Cookie: mentorCookie.header }, body: JSON.stringify({ title: "Phase 6D Reacq" }) })).json();
  activeMeetCode = cr2.meeting.code;
  store.set(`nt:ws:rsv:${cr2.session.id}:${users.student.id}`, JSON.stringify({ userId: users.student.id, sessionId: cr2.session.id }));

  const m2Ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const s2Ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await m2Ctx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await s2Ctx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await m2Ctx.addCookies([{ name: mentorCookie.name, value: mentorCookie.value, url: baseUrl }]);
  await s2Ctx.addCookies([{ name: studentCookie.name, value: studentCookie.value, url: baseUrl }]);

  await m2Ctx.addInitScript(() => {
    const N = window.RTCPeerConnection;
    window.__pcs = [];
    window.RTCPeerConnection = function (...a) { const p = new N(...a); window.__pcs.push(p); return p; };
    window.RTCPeerConnection.prototype = N.prototype;
  });

  await s2Ctx.addInitScript(() => {
    const N = window.RTCPeerConnection;
    window.__pcs = [];
    window.RTCPeerConnection = function (...a) { const p = new N(...a); window.__pcs.push(p); return p; };
    window.RTCPeerConnection.prototype = N.prototype;

    window.__denyCam = true;
    window.__camReacqCalls = [];
    const origGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      if (c && c.audio && c.video && window.__denyCam) {
        const e = new Error("Permission denied"); e.name = "NotAllowedError"; throw e;
      }
      if (c && !c.audio && c.video) {
        window.__camReacqCalls.push({ audio: !!c.audio, video: !!c.video });
        if (window.__denyCam) {
          const e = new Error("Permission denied"); e.name = "NotAllowedError"; throw e;
        }
      }
      return origGum(c);
    };
  });

  const m2Page = await m2Ctx.newPage();
  const s2Page = await s2Ctx.newPage();
  for (const [p, u] of [[m2Page, users.mentor], [s2Page, users.student]]) {
    await p.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
    await p.evaluate((usr) => localStorage.setItem("mnt_u", JSON.stringify(usr)), u);
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector(`[data-join="${activeMeetCode}"]`, { timeout: 10000 });
    await p.click(`[data-join="${activeMeetCode}"]`);
    await p.waitForSelector('[data-a="join"]', { timeout: 10000 });
    await p.click('[data-a="join"]');
    await p.waitForSelector(".gm-dock", { timeout: 10000 });
  }

  await m2Page.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });
  await s2Page.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });

  const initialAudioOnly = await s2Page.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const aSender = pc.getSenders().find((s) => s.track && s.track.kind === "audio");
    const vSender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
    const camBtn = document.querySelector('.gm-dock [data-a="cam"]');
    return {
      audioId: aSender?.track?.id || null,
      audioState: aSender?.track?.readyState || null,
      hasVideoSenderTrack: !!vSender,
      camBtnOff: camBtn ? camBtn.classList.contains("off") : false,
      pvCount: document.querySelectorAll("#pv").length,
    };
  });
  assert(initialAudioOnly.audioId && initialAudioOnly.audioState === "live" && !initialAudioOnly.hasVideoSenderTrack, `Expected audio-only start: ${JSON.stringify(initialAudioOnly)}`);
  assert(initialAudioOnly.camBtnOff && initialAudioOnly.pvCount === 0, `Expected camera off & no #pv on audio-only start: ${JSON.stringify(initialAudioOnly)}`);

  // Denied camera click: stays off, no blank #pv
  await s2Page.click('.gm-dock [data-a="cam"]');
  await new Promise((r) => setTimeout(r, 400));
  const afterDeniedClick = await s2Page.evaluate(() => ({
    calls: window.__camReacqCalls.length,
    camBtnOff: document.querySelector('.gm-dock [data-a="cam"]')?.classList.contains("off") || false,
    pvCount: document.querySelectorAll("#pv").length,
  }));
  assert(afterDeniedClick.calls === 1 && afterDeniedClick.camBtnOff && afterDeniedClick.pvCount === 0, `Denied cam click left bad state: ${JSON.stringify(afterDeniedClick)}`);

  // Allowed camera click: reacquires {audio:false, video:true}, preserves mic, mentor receives remote video frames
  await s2Page.evaluate(() => { window.__denyCam = false; });
  await s2Page.click('.gm-dock [data-a="cam"]');
  await s2Page.waitForSelector("#pv", { timeout: 8000 });
  const afterAllowedClick = await s2Page.evaluate((origAudioId) => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const aSender = pc.getSenders().find((s) => s.track && s.track.kind === "audio");
    const vSender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
    return {
      lastCall: window.__camReacqCalls.at(-1),
      sameAudioId: aSender?.track?.id === origAudioId,
      audioLive: aSender?.track?.readyState === "live",
      hasVideoTrack: !!(vSender && vSender.track && vSender.track.readyState === "live"),
      camBtnOn: !(document.querySelector('.gm-dock [data-a="cam"]')?.classList.contains("off")),
    };
  }, initialAudioOnly.audioId);
  assert(afterAllowedClick.lastCall && afterAllowedClick.lastCall.audio === false && afterAllowedClick.lastCall.video === true, `Wrong getUserMedia args: ${JSON.stringify(afterAllowedClick)}`);
  assert(afterAllowedClick.sameAudioId && afterAllowedClick.audioLive, `Mic track changed or died: ${JSON.stringify(afterAllowedClick)}`);
  assert(afterAllowedClick.hasVideoTrack && afterAllowedClick.camBtnOn, `Video track not attached or cam button off: ${JSON.stringify(afterAllowedClick)}`);

  // Wait for Mentor to receive & decode Student's newly reacquired video frames
  await m2Page.waitForFunction(async () => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    if (!pc) return false;
    const st = await pc.getStats();
    let fDec = 0;
    st.forEach((r) => { if (r.type === "inbound-rtp" && r.kind === "video") fDec += r.framesDecoded || 0; });
    return fDec > 5;
  }, { timeout: 15000 });

  results.test2_cameraReacquisition = "PASS (simulated initial denial + real Chrome video reacquisition & remote frames)";

  await m2Ctx.close();
  await s2Ctx.close();

  console.log("PHASE 6D VERIFICATION GAPS RESULTS:", JSON.stringify(results, null, 2));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
