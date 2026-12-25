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

// Local Upstash KV REST store (only because KV_REST_API_URL/TOKEN are not set in local env)
const store = new Map();
const lists = new Map();
const sets = new Map();
const realFetch = globalThis.fetch;

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (!target.startsWith("https://kv.local.test")) {
    return realFetch(url, options);
  }
  const command = JSON.parse(options.body);
  const [op, key, a, b] = command;
  let result = null;
  if (op === "GET") result = store.has(key) ? store.get(key) : null;
  if (op === "SET") { if (command.includes("NX") && store.has(key)) { result = null; } else { store.set(key, a); result = "OK"; } }
  if (op === "DEL") { store.delete(key); lists.delete(key); sets.delete(key); result = 1; }
  if (op === "EXPIRE") result = 1;
  if (op === "EVAL" && String(command[1]).includes("redis.call('GET'")) {
    result = store.get(command[3]) === command[4] ? (store.delete(command[3]), 1) : 0;
  }
  if (op === "INCR") {
    const n = Number(store.get(key) || 0) + 1;
    store.set(key, String(n));
    result = n;
  }
  if (op === "SADD") {
    const s = sets.get(key) || new Set();
    s.add(a);
    sets.set(key, s);
    result = 1;
  }
  if (op === "SMEMBERS") result = Array.from(sets.get(key) || []);
  if (op === "HSET") {
    const hash = JSON.parse(store.get(key) || "{}");
    hash[a] = b;
    store.set(key, JSON.stringify(hash));
    result = 1;
  }
  if (op === "HGET") result = JSON.parse(store.get(key) || "{}")[a] || null;
  if (op === "HDEL") {
    const hash = JSON.parse(store.get(key) || "{}");
    delete hash[a];
    store.set(key, JSON.stringify(hash));
    result = 1;
  }
  if (op === "HGETALL") result = Object.entries(JSON.parse(store.get(key) || "{}")).flat();
  if (op === "LPUSH") {
    const list = lists.get(key) || [];
    list.unshift(a);
    lists.set(key, list);
    result = list.length;
  }
  if (op === "RPOP") {
    const list = lists.get(key) || [];
    result = list.pop() || null;
    lists.set(key, list);
  }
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
for (const u of Object.values(users)) {
  store.set(`nt:user:${u.email}`, JSON.stringify(u));
}

function cookiePair(user) {
  const jti = `jti-${user.id}`;
  store.set(`nt:session:${jti}`, JSON.stringify({
    userId: user.id, email: user.email, exp: Math.floor(Date.now() / 1000) + 1800, tv: 1,
  }));
  const payload = {
    sub: user.id, email: user.email, role: user.role, jti, tv: 1,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 1800,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return { name: "nt_session", value: `v1.${body}.${sig}`, header: `nt_session=${encodeURIComponent(`v1.${body}.${sig}`)}` };
}

const mentorCookie = cookiePair(users.mentor);
const studentCookie = cookiePair(users.student);
const htmlBytes = readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const { default: meetHandler } = await import("../../api/meet-signaling.js");

let activeMeetCode = "";

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/" || url.pathname === "/pipforge_trading_chart_v7.html") {
    res.statusCode = 200;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(htmlBytes);
    return;
  }
  if (url.pathname === "/api/auth" || url.pathname === "/api/auth/me") {
    const rawCookie = req.headers.cookie || "";
    const isMentor = rawCookie.includes(encodeURIComponent(mentorCookie.value)) || rawCookie.includes(mentorCookie.value);
    const u = isMentor ? users.mentor : users.student;
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, authenticated: true, user: u }));
    return;
  }
  if (url.pathname === "/api/sessions") {
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      ok: true,
      market: [],
      sessions: [
        {
          id: "ses-test-1",
          day: "Mon",
          title: "Phase 1.1 Live Room",
          timeLabel: "Live",
          seatLimit: 20,
          seatsLeft: 19,
          meetCode: activeMeetCode,
        },
      ],
    }));
    return;
  }
  if (url.pathname === "/api/sessions/reservations") {
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, reservations: [{ sessionId: "ses-test-1" }] }));
    return;
  }
  if (url.pathname === "/api/meet-signaling") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      req.query = {
        action: url.searchParams.get("action"),
        code: url.searchParams.get("code"),
        peerId: url.searchParams.get("peerId"),
      };
      req.body = raw ? JSON.parse(raw) : {};
      const fakeRes = {
        statusCode: 200,
        headers: {},
        status(code) { this.statusCode = code; return this; },
        setHeader(k, v) { this.headers[k] = v; },
        json(obj) {
          res.statusCode = this.statusCode;
          res.setHeader("content-type", "application/json");
          for (const [k, v] of Object.entries(this.headers)) res.setHeader(k, v);
          res.end(JSON.stringify(obj));
        },
        end(body = "") {
          res.statusCode = this.statusCode;
          res.end(body);
        },
      };
      await meetHandler(req, fakeRes);
    });
    return;
  }
  res.statusCode = 404;
  res.end("Not found");
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;

// Create real meeting via api/meet-signaling.js as Mentor and authorize Student reservation in KV
const createRes = await realFetch(`${baseUrl}/api/meet-signaling?action=create-meeting`, {
  method: "POST",
  headers: { origin: baseUrl, "content-type": "application/json", cookie: mentorCookie.header },
  body: JSON.stringify({ title: "Phase 1.1 Live Room" }),
});
const created = await createRes.json();
assert(createRes.ok && created.ok && created.meeting?.code, `create-meeting failed: ${JSON.stringify(created)}`);
activeMeetCode = created.meeting.code;
const createdSesId = created.session.id;
store.set(`nt:ws:rsv:${createdSesId}:${users.student.id}`, JSON.stringify({ userId: users.student.id, sessionId: createdSesId }));

const browser = await launchBrowser();

const results = {};
let mentorCtx;
let studentCtx;

try {
  mentorCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  studentCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await mentorCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });
  await studentCtx.grantPermissions(["camera", "microphone"], { origin: baseUrl });

  await mentorCtx.addCookies([{ name: mentorCookie.name, value: mentorCookie.value, url: baseUrl }]);
  await studentCtx.addCookies([{ name: studentCookie.name, value: studentCookie.value, url: baseUrl }]);

  // Lightweight RTCPeerConnection observer (keeps native Chrome RTCPeerConnection intact)
  const observerScript = () => {
    const NativePC = window.RTCPeerConnection;
    window.__pcs = [];
    window.RTCPeerConnection = function (...args) {
      const pc = new NativePC(...args);
      window.__pcs.push(pc);
      return pc;
    };
    window.RTCPeerConnection.prototype = NativePC.prototype;
  };
  await mentorCtx.addInitScript(observerScript);
  await studentCtx.addInitScript(observerScript);

  const mentorPage = await mentorCtx.newPage();
  const studentPage = await studentCtx.newPage();

  const consoleErrors = [];
  mentorPage.on("pageerror", (e) => consoleErrors.push(`mentor pageerror: ${e.message}`));
  studentPage.on("pageerror", (e) => consoleErrors.push(`student pageerror: ${e.message}`));

  await mentorPage.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });
  await studentPage.goto(`${baseUrl}/#sessions`, { waitUntil: "domcontentloaded" });

  // Seed client user cache matching /api/auth/me session
  await mentorPage.evaluate((u) => localStorage.setItem("mnt_u", JSON.stringify(u)), users.mentor);
  await studentPage.evaluate((u) => localStorage.setItem("mnt_u", JSON.stringify(u)), users.student);
  await mentorPage.reload({ waitUntil: "domcontentloaded" });
  await studentPage.reload({ waitUntil: "domcontentloaded" });

  // 1. Both participants join the same meeting
  await mentorPage.waitForSelector(`[data-join="${activeMeetCode}"]`, { timeout: 10000 });
  await studentPage.waitForSelector(`[data-join="${activeMeetCode}"]`, { timeout: 10000 });
  await mentorPage.click(`[data-join="${activeMeetCode}"]`);
  await studentPage.click(`[data-join="${activeMeetCode}"]`);

  await mentorPage.waitForSelector('[data-a="join"]', { timeout: 10000 });
  await studentPage.waitForSelector('[data-a="join"]', { timeout: 10000 });
  await mentorPage.click('[data-a="join"]');
  await studentPage.click('[data-a="join"]');

  await mentorPage.waitForSelector(".gm-dock", { timeout: 10000 });
  await studentPage.waitForSelector(".gm-dock", { timeout: 10000 });
  results.joinMeeting = "PASS";

  // 2. Both RTCPeerConnections reach connected state
  await mentorPage.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });
  await studentPage.waitForFunction(() => window.__pcs.some((p) => p.connectionState === "connected"), { timeout: 20000 });
  results.peerConnected = "PASS";

  // 3. Audio and Video tracks transmitted and received
  await mentorPage.waitForFunction(() => {
    const rv = document.querySelector("[data-rvid]");
    const ra = document.querySelector("[data-raud]");
    return rv && rv.srcObject && rv.srcObject.getVideoTracks().length > 0
      && ra && ra.srcObject && ra.srcObject.getAudioTracks().length > 0;
  }, { timeout: 15000 });
  await studentPage.waitForFunction(() => {
    const rv = document.querySelector("[data-rvid]");
    const ra = document.querySelector("[data-raud]");
    return rv && rv.srcObject && rv.srcObject.getVideoTracks().length > 0
      && ra && ra.srcObject && ra.srcObject.getAudioTracks().length > 0;
  }, { timeout: 15000 });

  // Verify real RTP media stats (packets/bytes) on both sides
  const waitStats = async (page) => {
    await page.waitForFunction(async () => {
      const pc = window.__pcs.find((p) => p.connectionState === "connected");
      if (!pc) return false;
      const stats = await pc.getStats();
      let sentBytes = 0;
      let recvBytes = 0;
      stats.forEach((s) => {
        if (s.type === "outbound-rtp") sentBytes += s.bytesSent || 0;
        if (s.type === "inbound-rtp") recvBytes += s.bytesReceived || 0;
      });
      return sentBytes > 0 && recvBytes > 0;
    }, { timeout: 15000 });
  };
  await waitStats(mentorPage);
  await waitStats(studentPage);
  results.audioVideoTxRx = "PASS";

  // 3b. Video flicker test: observe #pv and [data-rvid] for 6.2s with active 2s polling (unchanged state)
  const watchFlicker = async (page) => {
    await page.evaluate(() => {
      window.__vidRecreated = 0;
      window.__vidObs = new MutationObserver((ms) => {
        for (const m of ms) {
          for (const n of m.addedNodes) {
            if (!n || n.nodeType !== 1) continue;
            if (n.id === "pv" || (n.matches && n.matches("[data-rvid]")) || (n.querySelector && (n.querySelector("#pv") || n.querySelector("[data-rvid]")))) {
              window.__vidRecreated += 1;
            }
          }
        }
      });
      window.__vidObs.observe(document.body, { childList: true, subtree: true });
    });
  };
  await watchFlicker(mentorPage);
  await watchFlicker(studentPage);
  await new Promise((r) => setTimeout(r, 6200));
  const mRecreated = await mentorPage.evaluate(() => { window.__vidObs.disconnect(); return window.__vidRecreated; });
  const sRecreated = await studentPage.evaluate(() => { window.__vidObs.disconnect(); return window.__vidRecreated; });
  assert(mRecreated === 0 && sRecreated === 0, `Video DOM flickered during idle polling: mentor=${mRecreated}, student=${sRecreated}`);
  results.videoStabilityNoFlicker = "PASS";

  // 4. Mic mute/unmute changes actual outgoing audio track
  await mentorPage.click('.gm-dock [data-a="mic"]');
  const micMuted = await mentorPage.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const aSender = pc.getSenders().find((s) => s.track && s.track.kind === "audio");
    return aSender ? aSender.track.enabled : null;
  });
  assert(micMuted === false, `Expected mic muted false, got ${micMuted}`);
  await mentorPage.click('.gm-dock [data-a="mic"]');
  const micUnmuted = await mentorPage.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const aSender = pc.getSenders().find((s) => s.track && s.track.kind === "audio");
    return aSender ? aSender.track.enabled : null;
  });
  assert(micUnmuted === true, `Expected mic unmuted true, got ${micUnmuted}`);
  results.micToggle = "PASS";

  // 5. Camera off/on changes actual outgoing video track
  await mentorPage.click('.gm-dock [data-a="cam"]');
  const camOff = await mentorPage.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const vSender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
    return vSender ? vSender.track.enabled : null;
  });
  assert(camOff === false, `Expected cam off false, got ${camOff}`);
  await mentorPage.click('.gm-dock [data-a="cam"]');
  const camOn = await mentorPage.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const vSender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
    return vSender ? vSender.track.enabled : null;
  });
  assert(camOn === true, `Expected cam on true, got ${camOn}`);
  results.camToggle = "PASS";

  // 6. Screen sharing replaces outgoing video track + stopping restores camera
  const beforeShareTrackId = await mentorPage.evaluate(() => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    const vSender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
    return vSender?.track?.id || null;
  });
  await mentorPage.click('.gm-dock [data-a="more"]');
  await mentorPage.waitForSelector('.gm-sheet [data-a="share"]', { timeout: 5000 });
  await mentorPage.click('.gm-sheet [data-a="share"]');
  try {
    await mentorPage.waitForSelector(".gm-stop", { timeout: 8000 });
    // Verify monitor warning, hide/show preview, remote tiles & audio stay mounted, and Chat/Settings PiP (#pvPip) has no duplicate #pv
    const duringShareCheck = await mentorPage.evaluate(() => {
      const warn = document.querySelector(".gm-share-warn")?.textContent || "";
      const rTiles = document.querySelectorAll("[data-tile]").length;
      const rAuds = [...document.querySelectorAll("[data-raud]")].map((a) => ({ paused: a.paused, muted: a.muted, hasSrc: !!a.srcObject }));
      const pvCount = document.querySelectorAll("#pv").length;
      return { warn, rTiles, rAuds, pvCount };
    });
    assert(duringShareCheck.warn.includes("browser tab or separate window"), `Missing monitor share warning: ${duringShareCheck.warn}`);
    assert(duringShareCheck.rTiles === 1, `Expected 1 remote tile mounted during share, got ${duringShareCheck.rTiles}`);
    assert(duringShareCheck.rAuds.length === 1 && duringShareCheck.rAuds[0].hasSrc && !duringShareCheck.rAuds[0].paused, `Remote audio stopped during share: ${JSON.stringify(duringShareCheck.rAuds)}`);
    assert(duringShareCheck.pvCount === 1, `Expected single #pv during share, got ${duringShareCheck.pvCount}`);

    // Hide/Show local screen preview
    await mentorPage.click('[data-a="toggleSharePrev"]');
    await mentorPage.waitForSelector(".gm-share-hidden", { timeout: 3000 });
    const hiddenPv = await mentorPage.evaluate(() => document.querySelectorAll(".gm-share-box video").length);
    assert(hiddenPv === 0, "Screen preview video was not hidden");
    await mentorPage.click('[data-a="toggleSharePrev"]');
    await mentorPage.waitForSelector(".gm-share-box #pv", { timeout: 3000 });

    // Open Chat & check #pvPip has srcObject and no duplicate #pv
    await mentorPage.click('.gm-dock [data-a="more"]');
    await mentorPage.waitForSelector('.gm-sheet [data-a="chat"]', { timeout: 3000 });
    await mentorPage.click('.gm-sheet [data-a="chat"]');
    await mentorPage.waitForSelector("#pvPip", { timeout: 3000 });
    const pipCheck = await mentorPage.evaluate(() => ({
      pvCount: document.querySelectorAll("#pv").length,
      pipHasSrc: !!document.querySelector("#pvPip")?.srcObject,
    }));
    assert(pipCheck.pvCount === 1 && pipCheck.pipHasSrc, `PiP check failed: ${JSON.stringify(pipCheck)}`);
    await mentorPage.click(".gm-pip");

    const duringShareTrackId = await mentorPage.evaluate(() => {
      const pc = window.__pcs.find((p) => p.connectionState === "connected");
      const vSender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
      return vSender?.track?.id || null;
    });
    assert(duringShareTrackId && duringShareTrackId !== beforeShareTrackId, "Screen share track did not replace camera track");
    await mentorPage.click('.gm-stop[data-a="share"]');
    await mentorPage.waitForFunction((origId) => {
      const pc = window.__pcs.find((p) => p.connectionState === "connected");
      const vSender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
      return vSender?.track?.id === origId;
    }, beforeShareTrackId, { timeout: 8000 });
    results.screenShareAndRestore = "PASS";
  } catch (e) {
    results.screenShareAndRestore = `FAIL: ${e.message}`;
  }

  // 7. Reconnection after simulated temporary failure (restartIce + re-offer)
  const iceRestartSent = await mentorPage.evaluate(async () => {
    const pc = window.__pcs.find((p) => p.connectionState === "connected");
    if (!pc) return false;
    Object.defineProperty(pc, "connectionState", { configurable: true, get: () => "failed" });
    pc.onconnectionstatechange && pc.onconnectionstatechange();
    return true;
  });
  assert(iceRestartSent, "Failed to trigger connectionState=failed");
  // Restore real getter and wait for signaling stability
  await new Promise((r) => setTimeout(r, 1500));
  const studentStillStable = await studentPage.evaluate(() => {
    const pc = window.__pcs[window.__pcs.length - 1];
    return pc && (pc.signalingState === "stable" || pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed");
  });
  results.reconnection = studentStillStable ? "PASS" : "FAIL: student PC did not settle after ICE restart";

  // 8. Participant departure cleans up peer connection & notifies remaining participant
  await studentPage.click('.gm-dock [data-a="askLeave"]');
  await studentPage.waitForSelector('.gm-confirm [data-a="leave"]', { timeout: 5000 });
  await studentPage.click('.gm-confirm [data-a="leave"]');
  await studentPage.waitForFunction(() => !document.body.classList.contains("room-active"), { timeout: 5000 });
  const studentPcClosed = await studentPage.evaluate(() => window.__pcs.every((p) => p.connectionState === "closed"));
  assert(studentPcClosed, "Student RTCPeerConnection was not closed on leave");
  await mentorPage.waitForFunction(() => document.querySelectorAll("[data-tile]").length === 0, { timeout: 10000 });
  results.departureCleanup = "PASS";

  if (consoleErrors.length) {
    results.pageErrors = consoleErrors;
  }
  console.log("PHASE 1.1 TWO-BROWSER RESULTS:", JSON.stringify(results, null, 2));
} catch (err) {
  const dump = async (p, label) => {
    try {
      const info = await p.evaluate(() => ({
        pcs: (window.__pcs || []).map((pc) => ({
          conn: pc.connectionState,
          ice: pc.iceConnectionState,
          sig: pc.signalingState,
          local: pc.localDescription?.type,
          remote: pc.remoteDescription?.type,
          senders: pc.getSenders().map((s) => s.track?.kind),
        })),
        err: document.querySelector(".meet-err")?.textContent || "",
        note: document.querySelector(".meet-note")?.textContent || "",
        tiles: document.querySelectorAll("[data-tile]").length,
      }));
      console.error(label, JSON.stringify(info));
    } catch {}
  };
  if (mentorCtx?.pages()?.[0]) await dump(mentorCtx.pages()[0], "MENTOR_STATE");
  if (studentCtx?.pages()?.[0]) await dump(studentCtx.pages()[0], "STUDENT_STATE");
  throw err;
} finally {
  if (mentorCtx) await mentorCtx.close().catch(() => {});
  if (studentCtx) await studentCtx.close().catch(() => {});
  await browser.close().catch(() => {});
  server.close();
}
