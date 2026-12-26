import { createHmac, randomBytes } from "node:crypto";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const store = new Map();
const ttlMap = new Map();
let tokenExchangeCalls = [];
let mockTokenResponse = {
  ok: true,
  status: 200,
  body: {
    access_token: "mock-google-access-token",
    refresh_token: "mock-google-refresh-token-12345",
    expires_in: 3600,
    scope: "https://www.googleapis.com/auth/meetings.space.created",
    token_type: "Bearer",
  },
};

globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  if (u.startsWith("https://kv.local.test")) {
    const cmd = JSON.parse(options.body);
    const [op, key, val, exFlag, exSec] = cmd;
    let result = null;
    if (op === "GET") result = store.has(key) ? store.get(key) : null;
    else if (op === "SET") {
      store.set(key, val);
      if (exFlag === "EX") ttlMap.set(key, Number(exSec));
      result = "OK";
    } else if (op === "DEL") {
      result = store.delete(key) ? 1 : 0;
    } else if (op === "EVAL" && String(cmd[1]).includes("redis.call('GET'")) {
      const k = cmd[3];
      result = store.has(k) ? store.get(k) : null;
      if (result !== null) store.delete(k);
    }
    return { ok: true, status: 200, json: async () => ({ result }) };
  }
  if (u === "https://oauth2.googleapis.com/token") {
    tokenExchangeCalls.push({ url: u, body: String(options.body || "") });
    return {
      ok: mockTokenResponse.ok,
      status: mockTokenResponse.status,
      json: async () => mockTokenResponse.body,
    };
  }
  if (u === "https://oauth2.googleapis.com/revoke") {
    return { ok: true, status: 200, json: async () => ({}) };
  }
  throw new Error(`Unexpected fetch URL in test: ${u}`);
};

process.env.AUTH_SECRET = "test-auth-secret-for-gm1";
process.env.KV_REST_API_URL = "https://kv.local.test";
process.env.KV_REST_API_TOKEN = "test-kv-token";
process.env.APP_BASE_URL = "https://nobodytrader.test";
process.env.ALLOWED_ORIGINS = "https://nobodytrader.test";
process.env.MENTOR_EMAILS = "mentor1@example.com,mentor2@example.com";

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

const mod = await import("../../api/google-meet.js");
const handler = mod.default;

async function callApi({ method = "GET", action, query = {}, cookie = "", origin = "https://nobodytrader.test" }) {
  const req = {
    method,
    url: `/api/google-meet?action=${action}`,
    query: { action, ...query },
    headers: {
      host: "nobodytrader.test",
      ...(cookie ? { cookie } : {}),
      ...(origin ? { origin } : {}),
    },
  };
  let status = 200;
  const headers = {};
  let jsonBody = null;
  let ended = false;
  const res = {
    status(c) { status = c; return this; },
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    json(o) { jsonBody = o; ended = true; return this; },
    end() { ended = true; return this; },
  };
  await handler(req, res);
  assert(ended, "Response did not end");
  return { status, headers, body: jsonBody };
}

// 1. Missing environment variables
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;
delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
delete process.env.GOOGLE_TOKEN_ENC_KEY;

const stMissing = await callApi({ method: "GET", action: "status", cookie: m1Cookie });
assert(stMissing.status === 200 && stMissing.body.configured === false, "Expected configured=false when env missing");
assert(stMissing.body.missing.length === 4, `Expected 4 missing env vars, got ${JSON.stringify(stMissing.body.missing)}`);

const connMissing = await callApi({ method: "POST", action: "connect", cookie: m1Cookie });
assert(connMissing.status === 503 && connMissing.body.error === "not_configured", "Expected 503 not_configured on connect");

// Configure test-only dummy OAuth env vars
process.env.GOOGLE_CLIENT_ID = "test-google-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-google-client-secret";
process.env.GOOGLE_OAUTH_REDIRECT_URI = "https://nobodytrader.test/api/google-meet?action=callback";
process.env.GOOGLE_TOKEN_ENC_KEY = randomBytes(32).toString("hex");

// 2. Token encryption / decryption unit tests
const enc1 = mod.encryptToken("secret-refresh-token");
const enc2 = mod.encryptToken("secret-refresh-token");
assert(enc1 !== enc2, "Expected distinct random IVs for AES-256-GCM");
assert(!enc1.includes("secret-refresh-token"), "Ciphertext must not contain plaintext");
assert(mod.decryptToken(enc1) === "secret-refresh-token", "Decryption failed to recover token");
let tamperThrew = false;
try {
  const parts = enc1.split(":");
  parts[3] = Buffer.from("tampered").toString("base64url");
  mod.decryptToken(parts.join(":"));
} catch { tamperThrew = true; }
assert(tamperThrew, "Tampered GCM ciphertext must fail authentication");

// 3. Authorization & CSRF checks
const unauthStatus = await callApi({ method: "GET", action: "status" });
assert(unauthStatus.status === 401, `Expected 401 for unauth status, got ${unauthStatus.status}`);

const studentConnect = await callApi({ method: "POST", action: "connect", cookie: sCookie });
assert(studentConnect.status === 403, `Expected 403 for student connect, got ${studentConnect.status}`);

const csrfConnect = await callApi({ method: "POST", action: "connect", cookie: m1Cookie, origin: "https://evil.example" });
assert(csrfConnect.status === 403 && csrfConnect.body.error === "csrf_rejected", "Expected CSRF rejection on untrusted origin");

// 4. Connect -> OAuth URL & 5-min state TTL
const connOk = await callApi({ method: "POST", action: "connect", cookie: m1Cookie });
assert(connOk.status === 200 && connOk.body.ok === true, "Mentor connect failed");
const authUrl = new URL(connOk.body.authUrl);
assert(authUrl.origin === "https://accounts.google.com", "Invalid OAuth origin");
assert(authUrl.searchParams.get("scope") === mod.GOOGLE_MEET_SCOPE, "Unexpected OAuth scope");
assert(authUrl.searchParams.get("access_type") === "offline", "Missing offline access_type");
assert(!connOk.body.authUrl.includes("test-google-client-secret"), "Client secret leaked in authUrl");
const state1 = authUrl.searchParams.get("state");
assert(state1 && ttlMap.get(`nt:gmeet:state:${state1}`) === 300, "OAuth state must have 300s TTL");

// 5. Invalid state & cross-user state binding
const badStateCb = await callApi({ method: "GET", action: "callback", query: { state: "nonexistent-state-value", code: "abc" }, cookie: m1Cookie });
assert(badStateCb.status === 400 && badStateCb.body.error === "invalid_state", "Expected invalid_state for unknown state");

const wrongUserCb = await callApi({ method: "GET", action: "callback", query: { state: state1, code: "abc" }, cookie: m2Cookie });
assert(wrongUserCb.status === 403 && wrongUserCb.body.error === "forbidden", "Expected 403 when state belongs to another user");
assert(!store.has(`nt:gmeet:state:${state1}`), "Consumed state must be deleted even on user mismatch");

// 6. Valid callback, single-use state, encrypted Redis storage, no tokens returned
const conn2 = await callApi({ method: "POST", action: "connect", cookie: m1Cookie });
const state2 = new URL(conn2.body.authUrl).searchParams.get("state");
const cbOk = await callApi({ method: "GET", action: "callback", query: { state: state2, code: "valid-auth-code" }, cookie: m1Cookie });
assert(cbOk.status === 302 && cbOk.headers.location === "/#sessions?gmeet=connected", `Expected 302 redirect, got ${cbOk.status} ${cbOk.headers.location}`);
assert(tokenExchangeCalls.length === 1, "Expected 1 token exchange call");

// Reuse same state -> rejected
const replayCb = await callApi({ method: "GET", action: "callback", query: { state: state2, code: "valid-auth-code" }, cookie: m1Cookie });
assert(replayCb.status === 400 && replayCb.body.error === "invalid_state", "Reused OAuth state must be rejected");

// Verify Redis has encrypted token and no plaintext token
const storedRaw = store.get(`nt:gmeet:oauth:${users.mentor1.id}`);
assert(storedRaw && !storedRaw.includes("mock-google-refresh-token-12345") && !storedRaw.includes("mock-google-access-token"), "Plaintext tokens must not be stored in Redis");
const storedObj = JSON.parse(storedRaw);
assert(mod.decryptToken(storedObj.encryptedRefreshToken) === "mock-google-refresh-token-12345", "Stored encrypted token must decrypt cleanly");

// 7. Status check returns connected=true and no tokens
const stConnected = await callApi({ method: "GET", action: "status", cookie: m1Cookie });
assert(stConnected.status === 200 && stConnected.body.connected === true, "Expected connected=true");
assert(!JSON.stringify(stConnected.body).includes("mock-google"), "Status must never leak tokens");

// 8. OAuth denied error handling
const conn3 = await callApi({ method: "POST", action: "connect", cookie: m1Cookie });
const state3 = new URL(conn3.body.authUrl).searchParams.get("state");
const deniedCb = await callApi({ method: "GET", action: "callback", query: { state: state3, error: "access_denied" }, cookie: m1Cookie });
assert(deniedCb.status === 400 && deniedCb.body.error === "oauth_denied", "Expected oauth_denied on OAuth error");

// 9. Disconnect removes stored authorization
const discBadOrigin = await callApi({ method: "POST", action: "disconnect", cookie: m1Cookie, origin: "https://evil.example" });
assert(discBadOrigin.status === 403 && discBadOrigin.body.error === "csrf_rejected", "Disconnect must enforce trusted Origin");

const discOk = await callApi({ method: "POST", action: "disconnect", cookie: m1Cookie });
assert(discOk.status === 200 && discOk.body.connected === false, "Disconnect failed");
assert(!store.has(`nt:gmeet:oauth:${users.mentor1.id}`), "Redis oauth record must be deleted on disconnect");

const stAfterDisc = await callApi({ method: "GET", action: "status", cookie: m1Cookie });
assert(stAfterDisc.status === 200 && stAfterDisc.body.connected === false, "Status should report connected=false after disconnect");

console.log("GOOGLE MEET OAUTH TESTS PASSED (9/9 scenarios)");
