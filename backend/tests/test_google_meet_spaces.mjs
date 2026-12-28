import { createHmac, randomBytes } from "node:crypto";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const store = new Map();
const sets = new Map();
let revokeCalls = [];
let tokenCalls = [];
let meetCalls = [];
let nextTokenMode = "ok";
let nextMeetMode = "ok";
let nextRevokeOk = true;

globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  if (u.startsWith("https://kv.local.test")) {
    const cmd = JSON.parse(options.body);
    const [op, key, val] = cmd;
    let result = null;
    if (op === "GET") result = store.has(key) ? store.get(key) : null;
    else if (op === "SET") { store.set(key, val); result = "OK"; }
    else if (op === "DEL") { result = store.delete(key) ? 1 : 0; }
    else if (op === "SADD") {
      const s = sets.get(key) || new Set();
      s.add(val);
      sets.set(key, s);
      result = 1;
    } else if (op === "SMEMBERS") {
      result = Array.from(sets.get(key) || []);
    } else if (op === "EVAL" && String(cmd[1]).includes("redis.call('GET'")) {
      const k = cmd[3];
      result = store.has(k) ? store.get(k) : null;
      if (result !== null) store.delete(k);
    }
    return { ok: true, status: 200, json: async () => ({ result }) };
  }

  if (u === "https://oauth2.googleapis.com/token") {
    tokenCalls.push(String(options.body || ""));
    if (nextTokenMode === "invalid_grant") {
      return { ok: false, status: 400, json: async () => ({ error: "invalid_grant" }) };
    }
    if (nextTokenMode === "timeout") {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    if (nextTokenMode === "rotate") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: "fresh-access-tok-2", refresh_token: "rotated-refresh-tok-2", expires_in: 3600 }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ access_token: "fresh-access-tok-1", expires_in: 3600 }),
    };
  }

  if (u === "https://oauth2.googleapis.com/revoke") {
    revokeCalls.push(String(options.body || ""));
    if (!nextRevokeOk) throw new Error("network down");
    return { ok: true, status: 200, json: async () => ({}) };
  }

  if (u.startsWith("https://meet.googleapis.com/v2/spaces")) {
    meetCalls.push({ url: u, method: options.method || "GET", auth: options.headers?.Authorization || "", body: options.body || "" });
    if (nextMeetMode === "timeout") {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    if (nextMeetMode === "error") {
      return { ok: false, status: 500, json: async () => ({ error: { status: "INTERNAL" } }) };
    }
    if (u.endsWith(":endActiveConference")) {
      if (nextMeetMode === "no_active") {
        return { ok: false, status: 404, json: async () => ({ error: { status: "NOT_FOUND" } }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if ((options.method || "GET") === "POST") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          name: "spaces/abc-space-123",
          meetingUri: "https://meet.google.com/abc-defg-hij",
          meetingCode: "abc-defg-hij",
          config: { accessType: "TRUSTED" },
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        name: "spaces/abc-space-123",
        meetingUri: "https://meet.google.com/abc-defg-hij",
        meetingCode: "abc-defg-hij",
        config: { accessType: "TRUSTED" },
        activeConference: { name: "spaces/abc-space-123/activeConference" },
      }),
    };
  }

  throw new Error(`Unexpected fetch URL: ${u}`);
};

process.env.AUTH_SECRET = "test-auth-secret-gm2";
process.env.ADMIN_KEY = "test-admin-key-gm2";
process.env.KV_REST_API_URL = "https://kv.local.test";
process.env.KV_REST_API_TOKEN = "test-kv-token";
process.env.APP_BASE_URL = "https://nobodytrader.test";
process.env.ALLOWED_ORIGINS = "https://nobodytrader.test";
process.env.MENTOR_EMAILS = "mentor1@example.com,mentor2@example.com";
process.env.ADMIN_EMAILS = "admin@example.com";
process.env.GOOGLE_CLIENT_ID = "test-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
process.env.GOOGLE_OAUTH_REDIRECT_URI = "https://nobodytrader.test/api/google-meet?action=callback";
process.env.GOOGLE_TOKEN_ENC_KEY = randomBytes(32).toString("base64");

const users = {
  mentor1: { id: "usr-m1", email: "mentor1@example.com", name: "Mentor One", role: "mentor", status: "active", tokenVersion: 1 },
  mentor2: { id: "usr-m2", email: "mentor2@example.com", name: "Mentor Two", role: "mentor", status: "active", tokenVersion: 1 },
  admin: { id: "usr-adm", email: "admin@example.com", name: "Admin User", role: "admin", status: "active", tokenVersion: 1 },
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
const admCookie = makeCookie(users.admin);
const sCookie = makeCookie(users.student);

const mod = await import("../../api/google-meet.js");
const handler = mod.default;

async function callApi({ method = "GET", action, query = {}, body, cookie = "", headers = {} }) {
  const req = {
    method,
    url: `/api/google-meet?action=${action}`,
    query: { action, ...query },
    body,
    headers: {
      host: "nobodytrader.test",
      origin: "https://nobodytrader.test",
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
  };
  let status = 200;
  let jsonBody = null;
  const res = {
    status(c) { status = c; return this; },
    setHeader() {},
    json(o) { jsonBody = o; return this; },
    end() { return this; },
  };
  await handler(req, res);
  return { status, body: jsonBody };
}

// 1. x-admin-key without real user session must be rejected
const adminKeyOnly = await callApi({ method: "GET", action: "status", headers: { "x-admin-key": process.env.ADMIN_KEY } });
assert(adminKeyOnly.status === 401, `Expected 401 when using x-admin-key without user session, got ${adminKeyOnly.status}`);

// 2. Strict base64 key round-trip
const encB64 = mod.encryptToken("initial-refresh-tok");
assert(mod.decryptToken(encB64) === "initial-refresh-tok", "Base64 key encryption/decryption failed");

// Seed mentor1 encrypted refresh token
store.set(`nt:gmeet:oauth:${users.mentor1.id}`, JSON.stringify({
  userId: users.mentor1.id,
  encryptedRefreshToken: encB64,
  scope: mod.GOOGLE_MEET_SCOPE,
  connectedAt: new Date().toISOString(),
}));

// 3. Student cannot create space
const studentCreate = await callApi({ method: "POST", action: "create-space", cookie: sCookie, body: {} });
assert(studentCreate.status === 403, `Expected 403 for student create-space, got ${studentCreate.status}`);

// 4. Mentor1 creates space -> refreshes token, calls Meet API, stores metadata, rotates refresh token
nextTokenMode = "rotate";
const created = await callApi({ method: "POST", action: "create-space", cookie: m1Cookie, body: { accessType: "TRUSTED" } });
assert(created.status === 201 && created.body.ok === true, `Space creation failed: ${JSON.stringify(created)}`);
assert(created.body.space.spaceName === "spaces/abc-space-123", "Unexpected spaceName");
assert(created.body.space.meetingUri === "https://meet.google.com/abc-defg-hij", "Unexpected meetingUri");
assert(!JSON.stringify(created.body).includes("fresh-access-tok"), "Access token leaked in response");
assert(!JSON.stringify(created.body).includes("rotated-refresh-tok"), "Refresh token leaked in response");
assert(meetCalls[0].auth === "Bearer fresh-access-tok-2", "Expected Bearer access token on Meet API call");

const storedOauth = JSON.parse(store.get(`nt:gmeet:oauth:${users.mentor1.id}`));
assert(mod.decryptToken(storedOauth.encryptedRefreshToken) === "rotated-refresh-tok-2", "Rotated refresh token not saved encrypted");

nextTokenMode = "ok";

// 5. Space retrieval authorization (owner & admin allowed, other mentor & student forbidden)
const m2Get = await callApi({ method: "GET", action: "get-space", query: { name: "spaces/abc-space-123" }, cookie: m2Cookie });
assert(m2Get.status === 403, `Expected 403 for non-owner mentor, got ${m2Get.status}`);

const sGet = await callApi({ method: "GET", action: "get-space", query: { name: "spaces/abc-space-123" }, cookie: sCookie });
assert(sGet.status === 403, `Expected 403 for student, got ${sGet.status}`);

const m1Get = await callApi({ method: "GET", action: "get-space", query: { name: "spaces/abc-space-123" }, cookie: m1Cookie });
assert(m1Get.status === 200 && m1Get.body.space.activeConference === "spaces/abc-space-123/activeConference", "Owner get-space failed");

const admGet = await callApi({ method: "GET", action: "get-space", query: { name: "spaces/abc-space-123" }, cookie: admCookie });
assert(admGet.status === 200 && admGet.body.space.meetingUri === "https://meet.google.com/abc-defg-hij", "Admin get-space failed");

// 6. End active conference (authorized + graceful no_active)
const m2End = await callApi({ method: "POST", action: "end-conference", cookie: m2Cookie, body: { spaceName: "spaces/abc-space-123" } });
assert(m2End.status === 403, "Non-owner mentor must not end conference");

const endOk = await callApi({ method: "POST", action: "end-conference", cookie: m1Cookie, body: { spaceName: "spaces/abc-space-123" } });
assert(endOk.status === 200 && endOk.body.conferenceEnded === true && endOk.body.space.status === "ended", "End conference failed");

nextMeetMode = "no_active";
const endNoActive = await callApi({ method: "POST", action: "end-conference", cookie: m1Cookie, body: { spaceName: "spaces/abc-space-123" } });
assert(endNoActive.status === 200 && endNoActive.body.conferenceEnded === false && endNoActive.body.space.status === "ended", "Expected graceful handling when no conference active");
nextMeetMode = "ok";

// 7. Google API failure, timeout, and invalid_grant
nextMeetMode = "error";
const apiErr = await callApi({ method: "POST", action: "create-space", cookie: m1Cookie, body: {} });
assert(apiErr.status === 502 && apiErr.body.error === "google_meet_api_error", `Expected 502 on Google API error, got ${apiErr.status}`);

nextMeetMode = "timeout";
const apiTimeout = await callApi({ method: "POST", action: "create-space", cookie: m1Cookie, body: {} });
assert(apiTimeout.status === 504 && apiTimeout.body.error === "timeout", `Expected 504 on Google API timeout, got ${apiTimeout.status}`);
nextMeetMode = "ok";

nextTokenMode = "invalid_grant";
const expiredGrant = await callApi({ method: "POST", action: "create-space", cookie: m1Cookie, body: {} });
assert(expiredGrant.status === 401 && expiredGrant.body.error === "oauth_expired", `Expected 401 oauth_expired, got ${expiredGrant.status}`);
nextTokenMode = "ok";

// 8. Disconnect performs best-effort revocation and deletes Redis record even if revoke fails
const discOk = await callApi({ method: "POST", action: "disconnect", cookie: m1Cookie });
assert(discOk.status === 200 && discOk.body.revoked === true && !store.has(`nt:gmeet:oauth:${users.mentor1.id}`), "Disconnect should revoke and delete token");
assert(revokeCalls.some((b) => b.includes("rotated-refresh-tok-2")), "Expected revoke call with decrypted refresh token");

// Best-effort revoke failure still deletes local token
store.set(`nt:gmeet:oauth:${users.mentor1.id}`, JSON.stringify({ userId: users.mentor1.id, encryptedRefreshToken: encB64 }));
nextRevokeOk = false;
const discFailRevoke = await callApi({ method: "POST", action: "disconnect", cookie: m1Cookie });
assert(discFailRevoke.status === 200 && discFailRevoke.body.revoked === false && !store.has(`nt:gmeet:oauth:${users.mentor1.id}`), "Disconnect must still delete local token if Google revoke fails");

console.log("GOOGLE MEET SPACE TESTS PASSED (8/8 scenarios)");
