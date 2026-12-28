// Phase S4 Stage 2 route-level tests for api/auth.js
// Tests Redis default mode, explicit DATA_BACKEND=supabase mode (NO silent fallback),
// signup/login/me/logout, session expiration, atomic single-use OTP/reset/verify tokens,
// Google OAuth state validation, and sanitized DB error handling.

import assert from "node:assert/strict";
import crypto from "node:crypto";

const savedEnv = { ...process.env };
const origFetch = globalThis.fetch;

function makeRes() {
  const headers = {};
  let statusCode = 200;
  let body = null;
  const res = {
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(c) { statusCode = c; return res; },
    json(p) { body = p; return res; },
    end(p) { if (p !== undefined) body = p; return res; },
    get statusCode() { return statusCode; },
    get body() { return body; },
  };
  return res;
}

function makeReq({ method = "GET", query = {}, headers = {}, body = undefined } = {}) {
  return {
    method,
    url: `/api/auth?action=${query.action || "status"}`,
    query,
    headers: { host: "localhost:3000", origin: "http://localhost:3000", "x-forwarded-for": "127.0.0.1", ...headers },
    body,
    async *[Symbol.asyncIterator]() {},
  };
}

function extractCookie(res, name = "nt_session") {
  const raw = res.getHeader("set-cookie");
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const item of list) {
    const m = String(item).match(new RegExp(`${name}=([^;]+)`));
    if (m) return `${name}=${m[1]}`;
  }
  return "";
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const { default: handler } = await import("../../api/auth.js");
const { supabaseAuthKv } = await import("../../api/_auth_supa_store.js");

const TEST_SECRET = "s4-stage2-auth-secret-0123456789";

function installSupabaseMock() {
  const users = new Map();
  const sessions = new Map();
  const tokens = new Map();
  const kvStore = new Map();
  let forceDbError = false;

  const jsonResp = (data, status = 200) => new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (!u.startsWith("https://mock-supa.supabase.co")) {
      throw new Error(`Unexpected external fetch (Redis fallback?): ${u}`);
    }
    if (forceDbError) {
      return jsonResp({ code: "08006", message: "db down secret-leak" }, 500);
    }

    const parsed = new URL(u);
    const p = parsed.pathname;
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    const isSingle = String(init.headers?.accept || init.headers?.Accept || "").includes("vnd.pgrst.object");

    // users
    if (p === "/rest/v1/users") {
      if (method === "GET") {
        const emailEq = parsed.searchParams.get("email")?.replace(/^eq\./, "")?.toLowerCase();
        const handleEq = parsed.searchParams.get("handle")?.replace(/^eq\./, "")?.toLowerCase();
        const subEq = parsed.searchParams.get("google_sub")?.replace(/^eq\./, "");
        const rows = [...users.values()].filter((r) => {
          if (emailEq && String(r.email).toLowerCase() !== emailEq) return false;
          if (handleEq && String(r.handle).toLowerCase() !== handleEq) return false;
          if (subEq && r.google_sub !== subEq) return false;
          return true;
        });
        return jsonResp(isSingle ? (rows[0] || null) : rows);
      }
      if (method === "POST") {
        const row = Array.isArray(body) ? body[0] : body;
        users.set(row.id, { ...users.get(row.id), ...row });
        return jsonResp(users.get(row.id));
      }
      if (method === "DELETE") {
        const idEq = parsed.searchParams.get("id")?.replace(/^eq\./, "");
        if (idEq) users.delete(idEq);
        return jsonResp([]);
      }
    }

    // user_sessions
    if (p === "/rest/v1/user_sessions") {
      if (method === "GET") {
        const jtiEq = parsed.searchParams.get("jti")?.replace(/^eq\./, "");
        const row = jtiEq ? sessions.get(jtiEq) || null : null;
        return jsonResp(isSingle ? row : (row ? [row] : []));
      }
      if (method === "POST") {
        const row = Array.isArray(body) ? body[0] : body;
        sessions.set(row.jti, { ...row });
        return jsonResp(row);
      }
      if (method === "DELETE") {
        const jtiEq = parsed.searchParams.get("jti")?.replace(/^eq\./, "");
        if (jtiEq) sessions.delete(jtiEq);
        return jsonResp([]);
      }
    }

    // auth_tokens
    if (p === "/rest/v1/auth_tokens") {
      if (method === "POST") {
        const row = Array.isArray(body) ? body[0] : body;
        const stored = { id: `tok_${tokens.size + 1}`, ...row, consumed_at: null };
        tokens.set(row.token_hash, stored);
        return jsonResp(stored);
      }
    }

    // RPC nt_consume_auth_token
    if (p === "/rest/v1/rpc/nt_kv_incr") {
      const next = Number(kvStore.get(body.p_key)?.v || 0) + 1;
      kvStore.set(body.p_key, { v: String(next), exp: null });
      return jsonResp(next);
    }

    if (p === "/rest/v1/rpc/nt_kv_expire") {
      return jsonResp(1);
    }

    if (p === "/rest/v1/rpc/nt_kv_set_nx") {
      if (kvStore.has(body.p_key)) return jsonResp(false);
      kvStore.set(body.p_key, { v: body.p_value, exp: null });
      return jsonResp(true);
    }

    if (p === "/rest/v1/rpc/nt_consume_auth_token") {
      const t = tokens.get(body.p_token_hash);
      if (!t || t.kind !== body.p_kind || t.consumed_at) return jsonResp(null);
      if (body.p_email && String(t.email || "").toLowerCase() !== String(body.p_email).toLowerCase()) {
        return jsonResp(null);
      }
      if (new Date(t.expires_at).getTime() <= Date.now()) return jsonResp(null);
      t.consumed_at = new Date().toISOString();
      return jsonResp({ ...t });
    }

    // workspace_kv
    if (p === "/rest/v1/workspace_kv") {
      if (method === "GET") {
        const keyEq = parsed.searchParams.get("key")?.replace(/^eq\./, "");
        const val = keyEq && kvStore.has(keyEq) ? { value: kvStore.get(keyEq) } : null;
        return jsonResp(isSingle ? val : (val ? [val] : []));
      }
      if (method === "POST") {
        const row = Array.isArray(body) ? body[0] : body;
        kvStore.set(row.key, row.value);
        return jsonResp(row);
      }
      if (method === "DELETE") {
        const keyEq = parsed.searchParams.get("key")?.replace(/^eq\./, "");
        if (keyEq) kvStore.delete(keyEq);
        return jsonResp([]);
      }
    }

    throw new Error(`Unhandled mock path: ${method} ${p}`);
  };

  return {
    users,
    sessions,
    tokens,
    kvStore,
    setForceDbError(v) { forceDbError = v; },
  };
}

try {
  await test("1. Redis default mode status reports vercel-kv", async () => {
    delete process.env.DATA_BACKEND;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.AUTH_SECRET;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;

    const res = makeRes();
    await handler(makeReq({ query: { action: "status" } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body?.provider, "vercel-kv");
    assert.equal(res.body?.configured, false);
  });

  await test("2. DATA_BACKEND=supabase without creds returns 503 (no silent fallback to Redis)", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.AUTH_SECRET = TEST_SECRET;
    process.env.KV_REST_API_URL = "https://should-never-be-called.invalid";
    process.env.KV_REST_API_TOKEN = "should-never-be-called";
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const statusRes = makeRes();
    await handler(makeReq({ query: { action: "status" } }), statusRes);
    assert.equal(statusRes.statusCode, 200);
    assert.equal(statusRes.body?.provider, "supabase");
    assert.equal(statusRes.body?.configured, false);

    const meRes = makeRes();
    await handler(makeReq({ query: { action: "me" } }), meRes);
    assert.equal(meRes.statusCode, 503);
    assert.equal(meRes.body?.error, "not_configured");
    assert.ok(meRes.body?.missing.includes("SUPABASE_URL"));
    assert.ok(meRes.body?.missing.includes("SUPABASE_SERVICE_ROLE_KEY"));
  });

  await test("3. Supabase mode: signup, duplicate, login, me, session expiry, logout & DB failure", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.AUTH_SECRET = TEST_SECRET;
    process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-role";
    const mock = installSupabaseMock();

    // Signup
    const signup = makeRes();
    await handler(makeReq({
      method: "POST",
      query: { action: "signup" },
      body: { email: "s4user@example.invalid", name: "S4 User", password: "StrongPassword123!" },
    }), signup);
    assert.equal(signup.statusCode, 201);
    assert.equal(signup.body?.ok, true);
    assert.equal(mock.users.size, 1);

    // Duplicate signup rejected
    const dup = makeRes();
    await handler(makeReq({
      method: "POST",
      query: { action: "signup" },
      body: { email: "s4user@example.invalid", name: "S4 User", password: "StrongPassword123!" },
    }), dup);
    assert.equal(dup.statusCode, 409);

    // Verify user email in mock DB for login test
    const u = [...mock.users.values()][0];
    u.email_verified = true;
    const metaKey = "nt:user_meta:s4user@example.invalid";
    const meta = mock.kvStore.get(metaKey);
    meta.emailVerified = true;

    // Wrong password rejected
    const badLogin = makeRes();
    await handler(makeReq({
      method: "POST",
      query: { action: "login" },
      body: { email: "s4user@example.invalid", password: "WrongPassword999!" },
    }), badLogin);
    assert.equal(badLogin.statusCode, 401);

    // Valid login succeeds and sets v1. nt_session cookie
    const login = makeRes();
    await handler(makeReq({
      method: "POST",
      query: { action: "login" },
      body: { email: "s4user@example.invalid", password: "StrongPassword123!" },
    }), login);
    assert.equal(login.statusCode, 200);
    const cookie = extractCookie(login, "nt_session");
    assert.ok(cookie.startsWith("nt_session=v1."));
    assert.equal(mock.sessions.size, 1);

    // /me works with valid session
    const meOk = makeRes();
    await handler(makeReq({ method: "GET", query: { action: "me" }, headers: { cookie } }), meOk);
    assert.equal(meOk.statusCode, 200);
    assert.equal(meOk.body?.user?.email, "s4user@example.invalid");

    // Expired session rejected
    const sessRow = [...mock.sessions.values()][0];
    const origExp = sessRow.expires_at;
    sessRow.expires_at = new Date(Date.now() - 10_000).toISOString();
    const meExpired = makeRes();
    await handler(makeReq({ method: "GET", query: { action: "me" }, headers: { cookie } }), meExpired);
    assert.equal(meExpired.statusCode, 401);

    // Restore & logout revokes session
    mock.sessions.set(sessRow.jti, { ...sessRow, expires_at: origExp });
    const logout = makeRes();
    await handler(makeReq({ method: "POST", query: { action: "logout" }, headers: { cookie } }), logout);
    assert.equal(logout.statusCode, 200);
    const meAfterLogout = makeRes();
    await handler(makeReq({ method: "GET", query: { action: "me" }, headers: { cookie } }), meAfterLogout);
    assert.equal(meAfterLogout.statusCode, 401);

    // DB failure returns 502 without leaking secrets
    mock.setForceDbError(true);
    const dbFail = makeRes();
    await handler(makeReq({ method: "GET", query: { action: "me" }, headers: { cookie } }), dbFail);
    assert.equal(dbFail.statusCode, 502);
    assert.ok(!JSON.stringify(dbFail.body).includes("secret-leak"));
  });

  await test("4. Atomic single-use OTP, verify, reset & Google OAuth state tokens", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.AUTH_SECRET = TEST_SECRET;
    process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-role";
    installSupabaseMock();

    const CONSUME_LUA = "local val = redis.call('GET', KEYS[1])";
    const expFuture = Math.floor(Date.now() / 1000) + 300;
    const expPast = Math.floor(Date.now() / 1000) - 60;

    for (const [key, label] of [
      ["nt:otp:a@example.invalid", "otp"],
      ["nt:verify:a@example.invalid", "verify"],
      ["nt:reset:a@example.invalid", "reset"],
      ["nt:auth:gstate:st-123", "gstate"],
    ]) {
      const payload = JSON.stringify({ label, exp: expFuture });
      await supabaseAuthKv(["SET", key, payload, "EX", 300]);
      const first = await supabaseAuthKv(["EVAL", CONSUME_LUA, "1", key]);
      assert.equal(first, payload, `${label} first consume must succeed`);
      const second = await supabaseAuthKv(["EVAL", CONSUME_LUA, "1", key]);
      assert.equal(second, null, `${label} reuse must be rejected`);
    }

    // Expired token rejected
    await supabaseAuthKv(["SET", "nt:otp:exp@example.invalid", JSON.stringify({ codeHash: "x", exp: expPast }), "EX", 60]);
    const expiredConsume = await supabaseAuthKv(["EVAL", CONSUME_LUA, "1", "nt:otp:exp@example.invalid"]);
    assert.equal(expiredConsume, null, "expired token must be rejected");
  });

  await test("5. Google OAuth callback rejects invalid/missing state", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.AUTH_SECRET = TEST_SECRET;
    process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-role";
    process.env.GOOGLE_CLIENT_ID = "mock-cid";
    process.env.GOOGLE_CLIENT_SECRET = "mock-csec";
    process.env.GOOGLE_AUTH_REDIRECT_URI = "http://localhost:3000/api/auth/google-callback";
    process.env.APP_BASE_URL = "http://localhost:3000";
    installSupabaseMock();

    const res = makeRes();
    await handler(makeReq({
      method: "GET",
      query: { action: "google-callback", state: "forged-state", code: "abc" },
    }), res);
    assert.ok(res.statusCode === 302 || res.statusCode === 400 || res.statusCode === 401);
    assert.equal(extractCookie(res, "nt_session"), "");
  });

  console.log(`\nPHASE S4 STAGE 2 AUTH TESTS PASSED (${passed}/5)`);
} finally {
  globalThis.fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(savedEnv)) process.env[k] = v;
}
