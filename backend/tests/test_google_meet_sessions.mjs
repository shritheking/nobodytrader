import { createHmac, randomBytes } from "node:crypto";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const store = new Map();
const sets = new Map();
const locks = new Set();
let googleMeetMode = "ok";
let spaceSeq = 0;
let endConfCalls = [];
let tokenRefreshCalls = 0;

globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  if (u.startsWith("https://kv.local.test")) {
    const cmd = JSON.parse(options.body);
    const [op, key, val] = cmd;
    let result = null;
    if (op === "GET") result = store.has(key) ? store.get(key) : null;
    else if (op === "SET") {
      if (cmd.includes("NX")) {
        if (locks.has(key) || store.has(key)) result = null;
        else { locks.add(key); store.set(key, val); result = "OK"; }
      } else {
        store.set(key, val);
        result = "OK";
      }
    } else if (op === "DEL") {
      locks.delete(key);
      result = store.delete(key) ? 1 : 0;
    } else if (op === "EXPIRE") {
      result = 1;
    } else if (op === "INCR") {
      const n = Number(store.get(key) || 0) + 1;
      store.set(key, String(n));
      result = n;
    } else if (op === "SADD") {
      const s = sets.get(key) || new Set();
      s.add(val);
      sets.set(key, s);
      result = 1;
    } else if (op === "SREM") {
      const s = sets.get(key);
      result = s && s.delete(val) ? 1 : 0;
    } else if (op === "SMEMBERS") {
      result = Array.from(sets.get(key) || []);
    } else if (op === "RPUSH") {
      const arr = JSON.parse(store.get(key) || "[]");
      arr.push(...cmd.slice(2));
      store.set(key, JSON.stringify(arr));
      result = arr.length;
    } else if (op === "LRANGE") {
      const arr = JSON.parse(store.get(key) || "[]");
      result = arr;
    } else if (op === "EVAL") {
      const script = String(cmd[1]);
      if (script.includes("redis.call('GET', KEYS[1]) == ARGV[1]")) {
        if (store.get(cmd[3]) === cmd[4]) {
          store.delete(cmd[3]);
          locks.delete(cmd[3]);
          result = 1;
        } else result = 0;
      } else if (script.includes("redis.call('EXISTS', KEYS[1]) == 1")) {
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
        else {
          store.delete(rsvKey);
          store.set(cntKey, String(Math.max(0, Number(store.get(cntKey) || 0) - 1)));
          sets.get(usersKey)?.delete(uid);
          sets.get(myKey)?.delete(sid);
          result = 1;
        }
      }
    }
    return { ok: true, status: 200, json: async () => ({ result }) };
  }

  if (u === "https://oauth2.googleapis.com/token") {
    tokenRefreshCalls += 1;
    const n = tokenRefreshCalls;
    await new Promise((r) => setTimeout(r, 15));
    return {
      ok: true,
      status: 200,
      json: async () => ({ access_token: `access-tok-${n}`, refresh_token: `rotated-refresh-${n}`, expires_in: 3600 }),
    };
  }

  if (u.startsWith("https://meet.googleapis.com/v2/spaces")) {
    if (u.endsWith(":endActiveConference")) {
      endConfCalls.push(u);
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (googleMeetMode === "error") {
      return { ok: false, status: 500, json: async () => ({ error: { status: "INTERNAL" } }) };
    }
    spaceSeq += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        name: `spaces/gm-space-${spaceSeq}`,
        meetingUri: `https://meet.google.com/aaa-bbbb-cc${spaceSeq}`,
        meetingCode: `aaa-bbbb-cc${spaceSeq}`,
      }),
    };
  }

  throw new Error(`Unexpected fetch URL: ${u}`);
};

process.env.AUTH_SECRET = "test-auth-secret-gm3";
process.env.KV_REST_API_URL = "https://kv.local.test";
process.env.KV_REST_API_TOKEN = "test-kv-token";
process.env.APP_BASE_URL = "https://nobodytrader.test";
process.env.ALLOWED_ORIGINS = "https://nobodytrader.test";
process.env.MENTOR_EMAILS = "mentor1@example.com,mentor2@example.com";
process.env.GOOGLE_CLIENT_ID = "test-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
process.env.GOOGLE_OAUTH_REDIRECT_URI = "https://nobodytrader.test/api/google-meet?action=callback";
process.env.GOOGLE_TOKEN_ENC_KEY = randomBytes(32).toString("hex");

const users = {
  mentor1: { id: "usr-m1", email: "mentor1@example.com", name: "Mentor One", role: "mentor", status: "active", tokenVersion: 1 },
  mentor2: { id: "usr-m2", email: "mentor2@example.com", name: "Mentor Two", role: "mentor", status: "active", tokenVersion: 1 },
  student: { id: "usr-s1", email: "student@example.com", name: "Student One", role: "member", status: "active", tokenVersion: 1 },
};
for (const u of Object.values(users)) store.set(`nt:user:${u.email}`, JSON.stringify(u));

function makeCookie(user) {
  const jti = `jti-${user.id}`;
  store.set(`nt:session:${jti}`, JSON.stringify({ userId: user.id, email: user.email, exp: Math.floor(Date.now() / 1000) + 1800, tv: 1 }));
  const payload = { sub: user.id, email: user.email, role: user.role, jti, tv: 1, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 1800 };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return `nt_session=${encodeURIComponent(`v1.${body}.${sig}`)}`;
}

const m1Cookie = makeCookie(users.mentor1);
const m2Cookie = makeCookie(users.mentor2);
const sCookie = makeCookie(users.student);

const gmeetMod = await import("../../api/google-meet.js");
const { default: sessionsHandler } = await import("../../api/sessions.js");

async function callSessions({ method = "GET", url = "/api/sessions", query = {}, body, cookie = "" }) {
  const req = {
    method,
    url,
    query,
    body,
    headers: { host: "nobodytrader.test", origin: "https://nobodytrader.test", ...(cookie ? { cookie } : {}) },
  };
  let status = 200;
  let jsonBody = null;
  const res = {
    status(c) { status = c; return this; },
    setHeader() {},
    json(o) { jsonBody = o; return this; },
    end() { return this; },
  };
  await sessionsHandler(req, res);
  return { status, body: jsonBody };
}

async function callGmeet({ method = "GET", action, body, cookie = "" }) {
  const req = {
    method,
    url: `/api/google-meet?action=${action}`,
    query: { action },
    body,
    headers: { host: "nobodytrader.test", origin: "https://nobodytrader.test", ...(cookie ? { cookie } : {}) },
  };
  let status = 200;
  let jsonBody = null;
  const res = {
    status(c) { status = c; return this; },
    setHeader() {},
    json(o) { jsonBody = o; return this; },
    end() { return this; },
  };
  await gmeetMod.default(req, res);
  return { status, body: jsonBody };
}

// Seed mentor1 Google OAuth connection
store.set(`nt:gmeet:oauth:${users.mentor1.id}`, JSON.stringify({
  userId: users.mentor1.id,
  encryptedRefreshToken: gmeetMod.encryptToken("seed-refresh-token"),
  scope: gmeetMod.GOOGLE_MEET_SCOPE,
  connectedAt: new Date().toISOString(),
}));

// 1. Existing historical seed sessions remain preserved as nobody_meet without inventing Google Meet URLs
const listAnon = await callSessions({ method: "GET" });
assert(listAnon.status === 200 && listAnon.body.sessions.length >= 4, "Seed sessions missing");
assert(listAnon.body.sessions.every((s) => s.meetingProvider === "nobody_meet" && !s.googleMeetUri && !s.meetCode), "Public sessions must hide URLs and preserve historical provider");

// 2. Reject nobody_meet for new sessions and default omitted provider to google_meet
const nmRejected = await callSessions({
  method: "POST",
  cookie: m1Cookie,
  body: { title: "Legacy Provider Attempt", meetingProvider: "nobody_meet", startTime: "2027-01-10T10:00:00Z", durationMinutes: 60, seatLimit: 10 },
});
assert(nmRejected.status === 422 && nmRejected.body.error === "invalid_provider", `Expected 422 invalid_provider, got ${nmRejected.status}`);

const disconnectedMentor = await callSessions({
  method: "POST",
  cookie: m2Cookie,
  body: { title: "Disconnected Mentor Class", startTime: "2027-01-10T10:00:00Z", durationMinutes: 60, seatLimit: 10 },
});
assert(disconnectedMentor.status === 400 && disconnectedMentor.body.error === "not_connected", `Expected 400 not_connected for disconnected mentor, got ${disconnectedMentor.status}`);

const defaultGmCreate = await callSessions({
  method: "POST",
  cookie: m1Cookie,
  body: { title: "Default Google Meet Class", startTime: "2027-01-10T10:00:00Z", durationMinutes: 60, seatLimit: 10 },
});
assert(defaultGmCreate.status === 201 && defaultGmCreate.body.session.meetingProvider === "google_meet" && defaultGmCreate.body.session.googleMeetUri.startsWith("https://meet.google.com/"), "Omitted meetingProvider must default to google_meet");

// 3. Google API failure does NOT create broken session
googleMeetMode = "error";
const beforeCount = (await callSessions({ method: "GET", cookie: m1Cookie })).body.sessions.length;
const gmFail = await callSessions({
  method: "POST",
  cookie: m1Cookie,
  body: { title: "Broken GM Class", meetingProvider: "google_meet", startTime: "2027-01-10T11:00:00Z" },
});
assert(gmFail.status === 502, `Expected 502 on Google API failure, got ${gmFail.status}`);
const afterCount = (await callSessions({ method: "GET", cookie: m1Cookie })).body.sessions.length;
assert(afterCount === beforeCount, "Broken session was persisted despite Google Meet API failure");
googleMeetMode = "ok";

// 4. Google Meet session creation succeeds for connected mentor1
const gmCreate = await callSessions({
  method: "POST",
  cookie: m1Cookie,
  body: { title: "Google Meet Class", meetingProvider: "google_meet", startTime: "2027-01-10T12:00:00Z", seatLimit: 5 },
});
assert(gmCreate.status === 201 && gmCreate.body.session.meetingProvider === "google_meet", "Google Meet session creation failed");
assert(gmCreate.body.session.googleMeetUri.startsWith("https://meet.google.com/"), "Missing googleMeetUri on create");
const gmId = gmCreate.body.session.id;

// 5. Public API, unreserved student, and cross-mentor cannot see googleMeetUri
const anonOne = await callSessions({ method: "GET", url: `/api/sessions/${gmId}`, query: { kind: "one", id: gmId } });
assert(anonOne.status === 200 && !anonOne.body.session.googleMeetUri && !anonOne.body.session.googleMeetSpaceName, "Anonymous GET exposed Google Meet URL");

const stuUnres = await callSessions({ method: "GET", url: `/api/sessions/${gmId}`, query: { kind: "one", id: gmId }, cookie: sCookie });
assert(stuUnres.status === 200 && !stuUnres.body.session.googleMeetUri, "Unreserved student saw Google Meet URL");

const m2One = await callSessions({ method: "GET", url: `/api/sessions/${gmId}`, query: { kind: "one", id: gmId }, cookie: m2Cookie });
assert(m2One.status === 200 && !m2One.body.session.googleMeetUri && !m2One.body.session.googleMeetSpaceName, "Cross-mentor saw Google Meet URL");

// 6. Cross-mentor & provider-change rejection on PATCH
const m2Patch = await callSessions({ method: "PATCH", url: `/api/sessions/${gmId}`, query: { kind: "one", id: gmId }, cookie: m2Cookie, body: { title: "Hijack" } });
assert(m2Patch.status === 403, "Cross-mentor PATCH must be rejected");

const provChange = await callSessions({ method: "PATCH", url: `/api/sessions/${gmId}`, query: { kind: "one", id: gmId }, cookie: m1Cookie, body: { meetingProvider: "nobody_meet" } });
assert(provChange.status === 422 && provChange.body.error === "provider_immutable", "Provider change after creation must be rejected");

// 7. Student reserves seat -> sees googleMeetUri in session and My Reservations
const rsv = await callSessions({ method: "POST", url: `/api/sessions/${gmId}/reserve`, query: { kind: "reserve", id: gmId }, cookie: sCookie });
assert(rsv.status === 201, "Student reservation failed");

const stuRes = await callSessions({ method: "GET", url: `/api/sessions/${gmId}`, query: { kind: "one", id: gmId }, cookie: sCookie });
assert(stuRes.body.session.googleMeetUri === gmCreate.body.session.googleMeetUri, "Reserved student did not receive Google Meet URL");

const myRsv = await callSessions({ method: "GET", url: "/api/sessions/reservations", query: { kind: "mine" }, cookie: sCookie });
assert(myRsv.body.reservations.some((r) => r.sessionId === gmId && r.googleMeetUri === gmCreate.body.session.googleMeetUri), "My reservations missing Google Meet URL");

// 8. Cancellation ends Google Meet active conference and hides URL
const cancelRes = await callSessions({ method: "PATCH", url: `/api/sessions/${gmId}`, query: { kind: "one", id: gmId }, cookie: m1Cookie, body: { status: "CANCELLED" } });
assert(cancelRes.status === 200 && cancelRes.body.session.status === "CANCELLED", "Cancel failed");
assert(endConfCalls.some((u) => u.includes(`${gmCreate.body.session.googleMeetSpaceName}:endActiveConference`)), "Expected endActiveConference call on cancel");

const stuAfterCancel = await callSessions({ method: "GET", url: `/api/sessions/${gmId}`, query: { kind: "one", id: gmId }, cookie: sCookie });
assert(!stuAfterCancel.body.session.googleMeetUri, "Cancelled session must hide Google Meet URL");

// 9. Concurrent token refresh serialization preserves rotated refresh token
const [c1, c2] = await Promise.all([
  gmeetMod.createMeetSpaceForUser(users.mentor1.id),
  gmeetMod.createMeetSpaceForUser(users.mentor1.id),
]);
assert(c1.ok && c2.ok, "Concurrent createMeetSpaceForUser failed");
const finalOauth = JSON.parse(store.get(`nt:gmeet:oauth:${users.mentor1.id}`));
assert(gmeetMod.decryptToken(finalOauth.encryptedRefreshToken) === `rotated-refresh-${tokenRefreshCalls}`, "Concurrent refresh lost latest rotated refresh token");

// 10. Rate limiting on connect (20/15m) and create-space (30/15m)
let connectLimited = false;
for (let i = 0; i < 22; i++) {
  const cr = await callGmeet({ method: "POST", action: "connect", cookie: m1Cookie });
  if (cr.status === 429 && cr.body.error === "rate_limited") { connectLimited = true; break; }
}
assert(connectLimited, "Expected 429 rate_limited on repeated connect calls");

let spaceLimited = false;
for (let i = 0; i < 32; i++) {
  const sr = await callGmeet({ method: "POST", action: "create-space", cookie: m1Cookie, body: {} });
  if (sr.status === 429 && sr.body.error === "rate_limited") { spaceLimited = true; break; }
}
assert(spaceLimited, "Expected 429 rate_limited on repeated create-space calls");

console.log("GOOGLE MEET SESSION INTEGRATION TESTS PASSED (10/10 scenarios)");
