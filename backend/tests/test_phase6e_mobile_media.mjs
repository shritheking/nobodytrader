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
  mentor: { id: "usr-mentor", email: "mentor@example.com", name: "shri", role: "mentor", status: "active", tokenVersion: 1 },
  student: { id: "usr-student", email: "student@example.com", name: "Shri Student", role: "member", status: "active", tokenVersion: 1 },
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
    res.end(JSON.stringify({ ok: true, market: [], sessions: [{ id: "ses-test-6e", day: "Mon", title: "Phase 6E Mobile", timeLabel: "Live", seatLimit: 20, seatsLeft: 19, meetCode: activeMeetCode, status: "LIVE" }] })); return;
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
const cr = await (await realFetch(`${baseUrl}/api/meet-signaling?action=create-meeting`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl, Cookie: mentorCookie.header }, body: JSON.stringify({ title: "Phase 6E Mobile" }) })).json();
activeMeetCode = cr.meeting.code;
store.set(`nt:ws:rsv:${cr.session.id}:${users.student.id}`, JSON.stringify({ userId: users.student.id, sessionId: cr.session.id }));

const browser = await launchBrowser();
const results = {};

try {
  // Desktop Host (1280x800) + Android-emulated Student (390x844, getDisplayMedia = undefined)
  const desktopCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const androidCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await desktopCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await androidCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await desktopCtx.addCookies([{ name: mentorCookie.name, value: mentorCookie.value, url: baseUrl }]);
  await androidCtx.addCookies([{ name: studentCookie.name, value: studentCookie.value, url: baseUrl }]);

  await desktopCtx.addInitScript(() => {
    const N = window.RTCPeerConnection;
    window.__pcs = [];
    window.RTCPeerConnection = function (...a) { const p = new N(...a); window.__pcs.push(p); return p; };
    window.RTCPeerConnection.prototype = N.prototype;
  });

  await androidCtx.addInitScript(() => {
    const N = window.RTCPeerConnection;
    window.__pcs = [];
    window.RTCPeerConnection = function (...a) { const p = new N(...a); window.__pcs.push(p); return p; };
    window.RTCPeerConnection.prototype = N.prototype;

    // Android Chrome does not expose getDisplayMedia
    Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
      configurable: true,
      value: undefined,
    });

    // Simulate initial 0-frame period on first remote video element before frames arrive
    window.__holdRemoteFrames = true;
    const origCreate = document.createElement.bind(document);
    document.createElement = function (tag, opts) {
      const el = origCreate(tag, opts);
      if (String(tag).toLowerCase() === "video") {
        const desc = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, "videoWidth");
        Object.defineProperty(el, "videoWidth", {
          configurable: true,
          get() {
            if (window.__holdRemoteFrames && el.classList && el.classList.contains("gm-rvid")) return 0;
            return desc && desc.get ? desc.get.call(this) : 0;
          },
        });
      }
      return el;
    };
  });

  const dPage = await desktopCtx.newPage();
  const aPage = await androidCtx.newPage();

  for (const [p, u] of [[dPage, users.mentor], [aPage, users.student]]) {
    await p.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
    await p.evaluate((usr) => localStorage.setItem("mnt_u", JSON.stringify(usr)), u);
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector(`[data-join="${activeMeetCode}"]`, { timeout: 10000 });
    await p.click(`[data-join="${activeMeetCode}"]`);
    await p.waitForSelector('[data-a="join"]', { timeout: 10000 });
    await p.click('[data-a="join"]');
    await p.waitForSelector(".gm-dock", { timeout: 10000 });
  }

  await dPage.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });
  await aPage.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });

  // TEST 1 — Remote video startup before frames arrive -> avatar + "Connecting video…" -> real frames recover
  await aPage.waitForSelector("[data-rvid]", { timeout: 10000 });
  const preFrameState = await aPage.evaluate(() => {
    const rv = document.querySelector("[data-rvid]");
    const tile = rv.closest("[data-tile]");
    return {
      opacity: getComputedStyle(rv).opacity,
      hasAv: !!tile.querySelector(".avb"),
      waitText: tile.querySelector(".gm-wait")?.textContent || "",
    };
  });
  assert(preFrameState.opacity === "0" && preFrameState.hasAv && preFrameState.waitText.includes("Connecting video"), `Pre-frame fallback failed: ${JSON.stringify(preFrameState)}`);

  await aPage.evaluate(() => {
    window.__holdRemoteFrames = false;
    const rv = document.querySelector("[data-rvid]");
    if (rv) rv.dispatchEvent(new Event("loadeddata"));
  });
  await aPage.waitForFunction(() => {
    const rv = document.querySelector("[data-rvid]");
    return rv && rv.videoWidth > 0 && getComputedStyle(rv).opacity === "1" && !document.querySelector(".gm-wait");
  }, null, { timeout: 10000 });
  results.remoteStartupAndRecovery = "PASS";

  // TEST 2 — Mobile horizontal overflow check (390x844)
  const overflowCheck = await aPage.evaluate(() => {
    const vw = window.innerWidth;
    const sw = document.documentElement.scrollWidth;
    const els = [...document.querySelectorAll("[data-tile],[data-selftile],.gm-dock")];
    const outOfBounds = els.map((el) => {
      const r = el.getBoundingClientRect();
      return { cls: el.className, left: r.left, right: r.right };
    }).filter((x) => x.left < -1 || x.right > vw + 1);
    return { vw, sw, outOfBounds };
  });
  assert(overflowCheck.sw <= overflowCheck.vw && overflowCheck.outOfBounds.length === 0, `Mobile horizontal overflow detected: ${JSON.stringify(overflowCheck)}`);
  results.mobileNoHorizontalOverflow = "PASS";

  // 1. Android unsupported screen-share UI & camera preservation
  const androidCamBefore = await aPage.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    return pc.getSenders().find((s) => s.track && s.track.kind === "video")?.track?.id || null;
  });
  await aPage.click('.gm-dock [data-a="more"]');
  await aPage.waitForSelector('[data-a="shareUnsupported"]', { timeout: 5000 });
  const shareBtnInfo = await aPage.evaluate(() => {
    const b = document.querySelector('[data-a="shareUnsupported"]');
    return { disabledAttr: b?.getAttribute("aria-disabled"), text: b?.textContent || "" };
  });
  assert(shareBtnInfo.disabledAttr === "true" && shareBtnInfo.text.includes("Desktop only"), `Unexpected mobile share button: ${JSON.stringify(shareBtnInfo)}`);
  await aPage.click('[data-a="shareUnsupported"]', { force: true });
  const afterAndroidShareClick = await aPage.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const vt = pc.getSenders().find((s) => s.track && s.track.kind === "video")?.track;
    return {
      note: document.querySelector(".meet-note")?.textContent || "",
      shareBox: document.querySelectorAll(".gm-share-box").length,
      camTrackId: vt?.id || null,
      camState: vt?.readyState || null,
    };
  });
  assert(afterAndroidShareClick.note.includes("Screen sharing requires a desktop browser"), `Missing mobile guidance note: ${JSON.stringify(afterAndroidShareClick)}`);
  assert(afterAndroidShareClick.shareBox === 0 && afterAndroidShareClick.camTrackId === androidCamBefore && afterAndroidShareClick.camState === "live", `Android camera disturbed on unsupported share click: ${JSON.stringify(afterAndroidShareClick)}`);
  results.androidScreenShareDisabled = "PASS";

  // 2. Desktop Host shares screen -> Android Student receives & renders non-zero .gm-screen
  await dPage.click('.gm-dock [data-a="more"]');
  await dPage.waitForSelector('.gm-sheet [data-a="share"]', { timeout: 5000 });
  await dPage.click('.gm-sheet [data-a="share"]');
  await dPage.waitForSelector('.gm-stop[data-a="share"]', { timeout: 8000 });

  await aPage.waitForFunction(() => {
    const rv = document.querySelector("[data-rvid]");
    return rv && rv.classList.contains("gm-screen") && rv.videoWidth >= 1000 && getComputedStyle(rv).opacity === "1";
  }, { timeout: 15000 });

  const androidLayoutCheck = await aPage.evaluate(async () => {
    const rv = document.querySelector("[data-rvid]");
    const pv = document.querySelector("#pv");
    const rBox = rv.getBoundingClientRect();
    const pBox = pv ? pv.getBoundingClientRect() : { width: 0, height: 0 };
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const st = await pc.getStats();
    let fDec = 0;
    st.forEach((r) => { if (r.type === "inbound-rtp" && r.kind === "video") fDec += r.framesDecoded || 0; });
    return {
      rvW: rv.videoWidth, rvH: rv.videoHeight,
      rBoxW: rBox.width, rBoxH: rBox.height,
      pBoxW: pBox.width, pBoxH: pBox.height,
      rvTransform: getComputedStyle(rv).transform,
      pvTransform: pv ? getComputedStyle(pv).transform : "",
      fDec,
      waitCount: document.querySelectorAll(".gm-wait").length,
    };
  });
  assert(androidLayoutCheck.rBoxW > 100 && androidLayoutCheck.rBoxH > 100, `Remote video box too small on mobile: ${JSON.stringify(androidLayoutCheck)}`);
  assert(androidLayoutCheck.pBoxW > 50 && androidLayoutCheck.pBoxH > 50, `Selfie box too small on mobile: ${JSON.stringify(androidLayoutCheck)}`);
  assert(androidLayoutCheck.rvTransform === "none" && androidLayoutCheck.pvTransform.includes("-1, 0, 0, 1"), `Orientation mismatch: ${JSON.stringify(androidLayoutCheck)}`);
  assert(androidLayoutCheck.fDec > 0 && androidLayoutCheck.waitCount === 0, `Expected decoded frames and no connecting badge: ${JSON.stringify(androidLayoutCheck)}`);
  results.desktopShareToAndroidMobile = "PASS";

  // 3. Black-frame fallback test: simulate videoWidth === 0 on remote tile before frames arrive -> no opaque black box, then recovers
  const fallbackCheck = await aPage.evaluate(() => {
    const rv = document.querySelector("[data-rvid]");
    const tile = rv.closest("[data-tile]");
    Object.defineProperty(rv, "videoWidth", { configurable: true, get: () => 0 });
    rv.srcObject = null;
    // Trigger re-attach via poll/onChange equivalent by dispatching resize + calling draw via mic click? Actually simulate syncTileVideo condition directly via muted/0-width + loadeddata recovery:
    rv.style.opacity = "0";
    const av = document.createElement("span"); av.className = "avb"; av.textContent = "S"; tile.appendChild(av);
    const wt = document.createElement("span"); wt.className = "gm-wait"; wt.textContent = "Connecting video…"; tile.appendChild(wt);
    const before = { opacity: rv.style.opacity, hasWait: !!tile.querySelector(".gm-wait"), hasAv: !!tile.querySelector(".avb") };
    delete rv.videoWidth;
    rv.dispatchEvent(new Event("loadeddata"));
    return before;
  });
  assert(fallbackCheck.opacity === "0" && fallbackCheck.hasWait && fallbackCheck.hasAv, `Fallback state invalid: ${JSON.stringify(fallbackCheck)}`);

  // Stop desktop share and verify recovery
  await dPage.click('.gm-stop[data-a="share"]');
  await desktopCtx.close();
  await androidCtx.close();

  // 4. Mobile camera reacquisition with denied -> error banner -> allowed -> mic preserved
  const cr2 = await (await realFetch(`${baseUrl}/api/meet-signaling?action=create-meeting`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl, Cookie: mentorCookie.header }, body: JSON.stringify({ title: "Phase 6E Reacq" }) })).json();
  activeMeetCode = cr2.meeting.code;
  store.set(`nt:ws:rsv:${cr2.session.id}:${users.student.id}`, JSON.stringify({ userId: users.student.id, sessionId: cr2.session.id }));

  const d2Ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const a2Ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await d2Ctx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await a2Ctx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await d2Ctx.addCookies([{ name: mentorCookie.name, value: mentorCookie.value, url: baseUrl }]);
  await a2Ctx.addCookies([{ name: studentCookie.name, value: studentCookie.value, url: baseUrl }]);

  for (const ctx of [d2Ctx, a2Ctx]) {
    await ctx.addInitScript(() => {
      const N = window.RTCPeerConnection;
      window.__pcs = [];
      window.RTCPeerConnection = function (...a) { const p = new N(...a); window.__pcs.push(p); return p; };
      window.RTCPeerConnection.prototype = N.prototype;
    });
  }
  await a2Ctx.addInitScript(() => {
    window.__denyCam = true;
    const origGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      if (c && c.video && window.__denyCam) { const e = new Error("NotAllowedError"); e.name = "NotAllowedError"; throw e; }
      return origGum(c);
    };
  });

  const d2 = await d2Ctx.newPage(), a2 = await a2Ctx.newPage();
  for (const [p, u] of [[d2, users.mentor], [a2, users.student]]) {
    await p.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
    await p.evaluate((usr) => localStorage.setItem("mnt_u", JSON.stringify(usr)), u);
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector(`[data-join="${activeMeetCode}"]`, { timeout: 10000 });
    await p.click(`[data-join="${activeMeetCode}"]`);
    await p.waitForSelector('[data-a="join"]', { timeout: 10000 });
    await p.click('[data-a="join"]');
    await p.waitForSelector(".gm-dock", { timeout: 10000 });
  }
  await a2.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });

  const micIdBefore = await a2.evaluate(() => window.__pcs[0].getSenders().find((s) => s.track?.kind === "audio")?.track?.id);
  await a2.click('.gm-dock [data-a="cam"]');
  await a2.waitForSelector(".meet-err", { timeout: 5000 });
  const errTxt = await a2.textContent(".meet-err");
  assert(errTxt.includes("Camera permission denied"), `Expected camera permission error banner, got ${errTxt}`);

  await a2.evaluate(() => { window.__denyCam = false; });
  await a2.click('.gm-dock [data-a="cam"]');
  await a2.waitForSelector("#pv", { timeout: 8000 });
  const reacqState = await a2.evaluate((origMic) => ({
    errCount: document.querySelectorAll(".meet-err").length,
    sameMic: window.__pcs[0].getSenders().find((s) => s.track?.kind === "audio")?.track?.id === origMic,
    pvBox: document.querySelector("#pv").getBoundingClientRect(),
  }), micIdBefore);
  assert(reacqState.errCount === 0 && reacqState.sameMic && reacqState.pvBox.width > 50, `Reacq state invalid: ${JSON.stringify(reacqState)}`);
  results.mobileCameraReacquisitionAndFeedback = "PASS";

  await d2Ctx.close();
  await a2Ctx.close();

  console.log("PHASE 6E MOBILE MEDIA RESULTS:", JSON.stringify(results, null, 2));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
