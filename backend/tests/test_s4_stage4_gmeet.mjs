// Phase S4 Stage 4 tests for api/google-meet.js + api/_gmeet_supa_store.js
// Verifies Redis default mode, explicit DATA_BACKEND=supabase (NO silent fallback),
// AES-256-GCM v1: ciphertext preservation, plaintext rejection, atomic OAuth state
// consumption, meeting space CRUD & host authorization, and sanitized error handling.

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
    url: `/api/google-meet?action=${query.action || "status"}`,
    query,
    headers: { host: "localhost:3000", origin: "http://localhost:3000", ...headers },
    body,
    async *[Symbol.asyncIterator]() {},
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const { default: handler } = await import("../../api/google-meet.js");
const { gmeetKv } = await import("../../api/_gmeet_supa_store.js");

function installSupabaseMock() {
  const oauth = new Map();
  const spaces = new Map();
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
      throw new Error(`Unexpected external fetch: ${u}`);
    }
    if (forceDbError) return jsonResp({ code: "08006", message: "db down secret-enc" }, 500);

    const parsed = new URL(u);
    const p = parsed.pathname;
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    const isSingle = String(init.headers?.accept || init.headers?.Accept || "").includes("vnd.pgrst.object");

    if (p === "/rest/v1/google_meet_oauth") {
      if (method === "GET") {
        const uid = parsed.searchParams.get("user_id")?.replace(/^eq\./, "");
        const row = uid ? oauth.get(uid) || null : null;
        return jsonResp(isSingle ? row : (row ? [row] : []));
      }
      if (method === "POST") {
        const row = Array.isArray(body) ? body[0] : body;
        if (!String(row.encrypted_refresh_token || "").startsWith("v1:")) {
          return jsonResp({ code: "23514", message: "check constraint violated" }, 400);
        }
        oauth.set(row.user_id, { ...row, connected_at: new Date().toISOString(), updated_at: new Date().toISOString() });
        return jsonResp(oauth.get(row.user_id));
      }
      if (method === "DELETE") {
        const uid = parsed.searchParams.get("user_id")?.replace(/^eq\./, "");
        if (uid) oauth.delete(uid);
        return jsonResp([]);
      }
    }

    if (p === "/rest/v1/google_meet_spaces") {
      if (method === "GET") {
        const sid = parsed.searchParams.get("space_id")?.replace(/^eq\./, "");
        const row = sid ? spaces.get(sid) || null : null;
        return jsonResp(isSingle ? row : (row ? [row] : []));
      }
      if (method === "POST") {
        const row = Array.isArray(body) ? body[0] : body;
        spaces.set(row.space_id, { ...row, created_at: new Date().toISOString() });
        return jsonResp(spaces.get(row.space_id));
      }
    }

    if (p === "/rest/v1/auth_tokens" && method === "POST") {
      const row = Array.isArray(body) ? body[0] : body;
      const stored = { id: `tok_${tokens.size + 1}`, ...row, consumed_at: null };
      tokens.set(row.token_hash, stored);
      return jsonResp(stored);
    }

    if (p === "/rest/v1/rpc/nt_kv_sadd") {
      const cur = new Set(Array.isArray(kvStore.get(body.p_key)) ? kvStore.get(body.p_key) : []);
      let added = 0;
      for (const m of body.p_members || []) {
        if (!cur.has(m)) { cur.add(m); added += 1; }
      }
      kvStore.set(body.p_key, [...cur]);
      return jsonResp(added);
    }

    if (p === "/rest/v1/rpc/nt_delete_meet_space") {
      const existed = spaces.delete(body.p_space_id);
      return jsonResp(existed ? 1 : 0);
    }

    if (p === "/rest/v1/rpc/nt_consume_auth_token") {
      const t = tokens.get(body.p_token_hash);
      if (!t || t.kind !== body.p_kind || t.consumed_at) return jsonResp(null);
      if (new Date(t.expires_at).getTime() <= Date.now()) return jsonResp(null);
      t.consumed_at = new Date().toISOString();
      return jsonResp({ ...t });
    }

    if (p === "/rest/v1/workspace_kv") {
      if (method === "GET") {
        const keyEq = parsed.searchParams.get("key")?.replace(/^eq\./, "");
        const rec = keyEq && kvStore.has(keyEq) ? { value: kvStore.get(keyEq) } : null;
        return jsonResp(isSingle ? rec : (rec ? [rec] : []));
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

  return { oauth, spaces, tokens, kvStore, setForceDbError: (v) => { forceDbError = v; } };
}

try {
  await test("1. Redis default mode returns 503 when KV unconfigured", async () => {
    delete process.env.DATA_BACKEND;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    const res = makeRes();
    await handler(makeReq({ query: { action: "status" } }), res);
    assert.equal(res.statusCode, 503);
  });

  await test("2. DATA_BACKEND=supabase without creds returns 503 db_not_configured (no fallback)", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.KV_REST_API_URL = "https://should-never-be-called.invalid";
    process.env.KV_REST_API_TOKEN = "should-never-be-called";
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const res = makeRes();
    await handler(makeReq({ query: { action: "status" } }), res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body?.error, "db_not_configured");
  });

  await test("3. Encrypted refresh token v1: persisted verbatim; plaintext rejected", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-role";
    const mock = installSupabaseMock();

    await assert.rejects(
      () => gmeetKv(["SET", "nt:gmeet:oauth:u1", JSON.stringify({ encryptedRefreshToken: "plaintext-nope" })]),
      /non-v1/,
    );

    const syntheticCipher = `v1:mockiv:mocktag:${crypto.randomBytes(6).toString("hex")}`;
    await gmeetKv(["SET", "nt:gmeet:oauth:u1", JSON.stringify({
      userId: "u1",
      encryptedRefreshToken: syntheticCipher,
      scope: "https://www.googleapis.com/auth/meetings.space.created",
      connectedAt: new Date().toISOString(),
    })]);

    assert.equal(mock.oauth.get("u1")?.encrypted_refresh_token, syntheticCipher);
    const loaded = JSON.parse(await gmeetKv(["GET", "nt:gmeet:oauth:u1"]));
    assert.equal(loaded.encryptedRefreshToken, syntheticCipher);

    await gmeetKv(["DEL", "nt:gmeet:oauth:u1"]);
    assert.equal(await gmeetKv(["GET", "nt:gmeet:oauth:u1"]), null);
  });

  await test("4. OAuth state single-use atomic consumption & replay rejection", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-role";
    installSupabaseMock();

    const payload = JSON.stringify({ userId: "u1", nonce: "n1" });
    await gmeetKv(["SET", "nt:gmeet:state:st1", payload, "EX", 600]);
    const first = await gmeetKv(["EVAL", "CONSUME", 1, "nt:gmeet:state:st1"]);
    assert.equal(first, payload);
    const replay = await gmeetKv(["EVAL", "CONSUME", 1, "nt:gmeet:state:st1"]);
    assert.equal(replay, null);
  });

  await test("5. Meeting spaces CRUD & host index set + DB failure sanitization", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-role";
    const mock = installSupabaseMock();

    const rec = {
      spaceId: "sp-1",
      hostUserId: "u1",
      meetingUri: "https://meet.google.com/abc-defg-hij",
      spaceName: "spaces/sp-1",
      status: "active",
    };
    await gmeetKv(["SET", "nt:gmeet:space:sp-1", JSON.stringify(rec)]);
    await gmeetKv(["SADD", "nt:gmeet:spaces:u1", "sp-1"]);
    const got = JSON.parse(await gmeetKv(["GET", "nt:gmeet:space:sp-1"]));
    assert.equal(got.meetingUri, rec.meetingUri);
    assert.deepEqual(await gmeetKv(["SMEMBERS", "nt:gmeet:spaces:u1"]), ["sp-1"]);

    mock.setForceDbError(true);
    await assert.rejects(
      () => gmeetKv(["GET", "nt:gmeet:oauth:u1"]),
      (err) => err.message.includes("08006") && !err.message.includes("secret-enc"),
    );
  });

  console.log(`\nPHASE S4 STAGE 4 GOOGLE MEET TESTS PASSED (${passed}/5)`);
} finally {
  globalThis.fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(savedEnv)) process.env[k] = v;
}
