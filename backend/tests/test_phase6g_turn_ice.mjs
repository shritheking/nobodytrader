import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const store = new Map(), lists = new Map(), sets = new Map();
const realFetch = globalThis.fetch;

let meteredFetchCount = 0;
let meteredMode = "ok";
let lastMeteredUrl = "";

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("https://kv.local.test")) {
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
  }
  if (target.includes(".metered.live/api/v1/turn/credentials")) {
    meteredFetchCount += 1;
    lastMeteredUrl = target;
    if (meteredMode === "http401") {
      return { ok: false, status: 401, json: async () => ({ error: "unauthorized" }) };
    }
    if (meteredMode === "http403") {
      return { ok: false, status: 403, json: async () => ({ error: "forbidden" }) };
    }
    if (meteredMode === "http500") {
      return { ok: false, status: 500, json: async () => ({ error: "server_error" }) };
    }
    if (meteredMode === "invalidJson") {
      return { ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token"); } };
    }
    if (meteredMode === "malformed") {
      return { ok: true, status: 200, json: async () => ({ notAnArray: true }) };
    }
    if (meteredMode === "badSchemes") {
      return {
        ok: true,
        status: 200,
        json: async () => ([
          { urls: "https://evil.example.com/turn", username: "bad", credential: "bad" },
          { urls: "javascript:alert(1)" },
        ]),
      };
    }
    if (meteredMode === "timeout") {
      return new Promise((_, reject) => {
        if (options.signal) {
          options.signal.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }
      });
    }
    return {
      ok: true,
      status: 200,
      json: async () => ([
        { urls: "stun:stun.relay.metered.ca:80", extraField: "strip-me" },
        { urls: "turn:global.relay.metered.ca:80", username: "u-temp", credential: "p-temp", secretLeak: "should-strip" },
        { urls: ["turns:global.relay.metered.ca:443?transport=tcp"], username: "u-temp", credential: "p-temp" },
        { urls: "http://ignored.example.com" },
      ]),
    };
  }
  return realFetch(url, options);
};

process.env.AUTH_SECRET = "local-test-auth-secret";
process.env.KV_REST_API_URL = "https://kv.local.test";
process.env.KV_REST_API_TOKEN = "local-test-kv-token";
process.env.MENTOR_EMAILS = "mentor@example.com";
process.env.METERED_TURN_TIMEOUT_MS = "200";

const users = {
  mentor: { id: "usr-mentor", email: "mentor@example.com", name: "Mentor Host", role: "mentor", status: "active", tokenVersion: 1 },
  student: { id: "usr-student", email: "student@example.com", name: "Student One", role: "member", status: "active", tokenVersion: 1 },
  unreserved: { id: "usr-other", email: "other@example.com", name: "Other User", role: "member", status: "active", tokenVersion: 1 },
};
for (const u of Object.values(users)) store.set(`nt:user:${u.email}`, JSON.stringify(u));

function cookiePair(user) {
  const jti = `jti-${user.id}`;
  store.set(`nt:session:${jti}`, JSON.stringify({ userId: user.id, email: user.email, exp: Math.floor(Date.now() / 1000) + 1800, tv: 1 }));
  const payload = { sub: user.id, email: user.email, role: user.role, jti, tv: 1, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 1800 };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return `nt_session=${encodeURIComponent(`v1.${body}.${sig}`)}`;
}

const mentorCookie = cookiePair(users.mentor);
const studentCookie = cookiePair(users.student);
const unreservedCookie = cookiePair(users.unreserved);

const { default: meetHandler } = await import("../../api/meet-signaling.js");

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    req.body = raw ? JSON.parse(raw) : {};
    req.query = Object.fromEntries(url.searchParams.entries());
    const vRes = {
      _s: 200, _h: {},
      status(c) { this._s = c; return this; },
      setHeader(k, v) { this._h[k] = v; },
      end(b = "") { res.statusCode = this._s; for (const [k, v] of Object.entries(this._h)) res.setHeader(k, v); res.end(b); },
      json(o) { res.statusCode = this._s; for (const [k, v] of Object.entries(this._h)) res.setHeader(k, v); res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); },
    };
    await meetHandler(req, vRes);
  });
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const callApi = async (method, query, cookie, body) => {
  const r = await realFetch(`${baseUrl}/api/meet-signaling?${query}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: baseUrl,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(method === "POST" ? { body: JSON.stringify(body || {}) } : {}),
  });
  const text = await r.text();
  return { status: r.status, text, data: JSON.parse(text) };
};

try {
  // Create meeting & reserve student
  const cr = await callApi("POST", "action=create-meeting", mentorCookie, { title: "Phase 6G TURN" });
  assert((cr.status === 200 || cr.status === 201) && cr.data.ok, `create-meeting failed: ${cr.status} ${cr.text}`);
  const code = cr.data.meeting.code;
  store.set(`nt:ws:rsv:${cr.data.session.id}:${users.student.id}`, JSON.stringify({ userId: users.student.id, sessionId: cr.data.session.id }));

  // 1. Missing Metered env vars -> STUN-only fallback, no Metered fetch
  delete process.env.METERED_APP_NAME;
  delete process.env.METERED_TURN_API_KEY;
  const jMissing = await callApi("POST", "action=join", studentCookie, { code });
  assert(jMissing.status === 200 && jMissing.data.iceServers.length === 1 && jMissing.data.iceServers[0].urls.includes("stun:stun.l.google.com:19302"), "Missing env STUN fallback failed");
  assert(jMissing.data.iceDiag && jMissing.data.iceDiag.meteredConfigured === false && jMissing.data.iceDiag.errorCategory === "missing_env", `Unexpected missing_env diag: ${JSON.stringify(jMissing.data.iceDiag)}`);
  assert(meteredFetchCount === 0, "Should not fetch Metered without env vars");

  // 2. Static TURN fallback compatibility
  process.env.TURN_URLS = "turn:static.example.com:3478";
  process.env.TURN_USERNAME = "static-u";
  process.env.TURN_CREDENTIAL = "static-p";
  const jStatic = await callApi("POST", "action=join", studentCookie, { code });
  assert(jStatic.status === 200 && jStatic.data.iceServers.length === 2 && jStatic.data.iceServers[1].urls[0] === "turn:static.example.com:3478", "Static TURN compatibility failed");
  delete process.env.TURN_URLS;
  delete process.env.TURN_USERNAME;
  delete process.env.TURN_CREDENTIAL;

  // 3. Metered success + combined STUN/TURN + sanitization + no API key leak + cache hit
  process.env.METERED_APP_NAME = "nobodytrader-test";
  process.env.METERED_TURN_API_KEY = "super-secret-metered-key-123";
  meteredMode = "ok";
  const jMetered = await callApi("POST", "action=join", mentorCookie, { code });
  assert(jMetered.status === 200 && jMetered.data.ok, "Metered join failed");
  assert(!jMetered.text.includes("super-secret-metered-key-123"), "API key leaked in join response!");
  assert(lastMeteredUrl === "https://nobodytrader-test.metered.live/api/v1/turn/credentials?apiKey=super-secret-metered-key-123", `Unexpected Metered URL: ${lastMeteredUrl}`);
  const iceList = jMetered.data.iceServers;
  assert(jMetered.data.iceDiag && jMetered.data.iceDiag.fetchSucceeded === true && jMetered.data.iceDiag.turnUrlCount === 2 && jMetered.data.iceDiag.stunUrlCount === 3 && jMetered.data.iceDiag.credentialsPresent === true && jMetered.data.iceDiag.errorCategory === "ok", `Unexpected Metered diag: ${JSON.stringify(jMetered.data.iceDiag)}`);
  const diagText = JSON.stringify(jMetered.data.iceDiag);
  assert(!diagText.includes("nobodytrader-test") && !diagText.includes("u-temp") && !diagText.includes("p-temp") && !diagText.includes("metered.ca"), `Sensitive data leaked in iceDiag: ${diagText}`);
  assert(iceList[0].urls.includes("stun:stun.l.google.com:19302"), "Google STUN missing");
  assert(iceList.some((s) => s.urls === "turn:global.relay.metered.ca:80" && s.username === "u-temp" && s.credential === "p-temp" && !("secretLeak" in s)), "Metered TURN entry not sanitized properly");
  assert(!iceList.some((s) => String(s.urls).includes("http://")), "Disallowed http scheme was not stripped");
  assert(meteredFetchCount === 1, `Expected 1 Metered fetch, got ${meteredFetchCount}`);

  // Cache behavior: authorized ice-config within 60s hits cache (no second fetch)
  const iceCfgCached = await callApi("GET", `action=ice-config&code=${encodeURIComponent(code)}`, studentCookie);
  assert(iceCfgCached.status === 200 && iceCfgCached.data.iceServers.length === 4, `Expected cached 4 ICE entries, got ${iceCfgCached.data.iceServers.length}`);
  assert(!iceCfgCached.text.includes("super-secret-metered-key-123"), "API key leaked in ice-config response!");
  assert(meteredFetchCount === 1, `Cache miss occurred unexpectedly: ${meteredFetchCount}`);

  // 4. Error resilience (HTTP 401/403/500, invalid JSON, malformed, bad schemes, timeout) -> safe STUN fallback & exact errorCategory
  const errCases = [
    ["http401", "http_401"],
    ["http403", "http_403"],
    ["http500", "http_5xx"],
    ["invalidJson", "invalid_json"],
    ["malformed", "malformed_response"],
    ["badSchemes", "empty_response"],
    ["timeout", "timeout"],
  ];
  for (const [mode, expectedCat] of errCases) {
    process.env.METERED_TURN_API_KEY = `secret-key-${mode}`; // rotate key to bypass 60s cache
    meteredMode = mode;
    const res = await callApi("GET", `action=ice-config&code=${encodeURIComponent(code)}`, studentCookie);
    assert(res.status === 200 && res.data.iceServers.length === 1 && res.data.iceServers[0].urls.includes("stun:stun.l.google.com:19302"), `Fallback failed for ${mode}: ${res.text}`);
    assert(res.data.iceDiag && res.data.iceDiag.fetchSucceeded === false && res.data.iceDiag.errorCategory === expectedCat, `Expected ${expectedCat} for ${mode}, got ${JSON.stringify(res.data.iceDiag)}`);
    assert(!res.text.includes(`secret-key-${mode}`), `API key leaked on ${mode}`);
  }

  // Invalid appName rejected safely
  process.env.METERED_APP_NAME = "bad.app/name";
  const countBeforeBadApp = meteredFetchCount;
  const badAppRes = await callApi("GET", `action=ice-config&code=${encodeURIComponent(code)}`, studentCookie);
  assert(badAppRes.status === 200 && meteredFetchCount === countBeforeBadApp && badAppRes.data.iceDiag.errorCategory === "invalid_app_name", "Invalid appName should not call fetch");
  process.env.METERED_APP_NAME = "nobodytrader-test";

  // 5. Authorization checks on ice-config
  const anonIce = await callApi("GET", `action=ice-config&code=${encodeURIComponent(code)}`, null);
  assert(anonIce.status === 401, `Expected 401 for anon ice-config, got ${anonIce.status}`);
  const missingCodeIce = await callApi("GET", "action=ice-config", studentCookie);
  assert(missingCodeIce.status === 400 && missingCodeIce.data.error === "missing_code", `Expected 400 missing_code, got ${missingCodeIce.status}`);
  const unreservedIce = await callApi("GET", `action=ice-config&code=${encodeURIComponent(code)}`, unreservedCookie);
  assert(unreservedIce.status === 403, `Expected 403 for unreserved ice-config, got ${unreservedIce.status}`);

  // Banned participant rejected
  store.set(`nt:meet:banned:${code}:${users.student.id}`, "1");
  const bannedIce = await callApi("GET", `action=ice-config&code=${encodeURIComponent(code)}`, studentCookie);
  assert(bannedIce.status === 403 && bannedIce.data.error === "removed", `Expected 403 removed for banned user, got ${bannedIce.status}`);

  // 6. Frontend getStatsSummary relay candidate parsing
  const htmlBytes = readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
  const startIdx = htmlBytes.indexOf("function createMeetRtc(opts){");
  const endIdx = htmlBytes.indexOf("window._createMeetRtc=createMeetRtc;");
  const createMeetRtc = new vm.Script(`(function(){\n${htmlBytes.slice(startIdx, endIdx)}\nreturn createMeetRtc;\n})()`).runInThisContext();
  class RelayStatsPC {
    constructor() { this.connectionState = "connected"; this.iceConnectionState = "connected"; this.signalingState = "stable"; }
    addTransceiver() { return { sender: {}, receiver: {} }; }
    async createOffer() { return { type: "offer", sdp: "v=0" }; }
    async setLocalDescription(d) { this.localDescription = d; }
    async getStats() {
      return new Map([
        ["lc1", { id: "lc1", type: "local-candidate", candidateType: "relay" }],
        ["rc1", { id: "rc1", type: "remote-candidate", candidateType: "srflx" }],
        ["tr1", { id: "tr1", type: "transport", selectedCandidatePairId: "cp1" }],
        ["cp1", { id: "cp1", type: "candidate-pair", state: "succeeded", localCandidateId: "lc1", remoteCandidateId: "rc1" }],
        ["ov1", { id: "ov1", type: "outbound-rtp", kind: "video", framesEncoded: 42 }],
        ["iv1", { id: "iv1", type: "inbound-rtp", kind: "video", framesDecoded: 38 }],
        ["oa1", { id: "oa1", type: "outbound-rtp", kind: "audio", packetsSent: 120 }],
        ["ia1", { id: "ia1", type: "inbound-rtp", kind: "audio", packetsReceived: 115 }],
      ]);
    }
    close() {}
  }
  const rtc = createMeetRtc({
    RTCPeerConnection: RelayStatsPC,
    RTCSessionDescription: function (d) { return d; },
    RTCIceCandidate: function (c) { return c; },
    meetCall: async () => ({ r: { ok: true }, d: { ok: true } }),
    getCode: () => "c",
    getPeerId: () => "peer-a",
  });
  await rtc.syncPeers([{ peerId: "peer-a" }, { peerId: "peer-b" }]);
  const summary = await rtc.getStatsSummary();
  assert(summary.length === 1 && summary[0].relaySelected === true && summary[0].localCandidateType === "relay" && summary[0].remoteCandidateType === "srflx", `Relay summary mismatch: ${JSON.stringify(summary)}`);
  assert(summary[0].framesEncoded === 42 && summary[0].framesDecoded === 38 && summary[0].audioPacketsSent === 120 && summary[0].audioPacketsReceived === 115, `RTP counters mismatch: ${JSON.stringify(summary)}`);
  rtc.closeAll();

  console.log("PHASE 6G TURN ICE TESTS PASSED (16/16 scenarios)");
} finally {
  server.close();
}
