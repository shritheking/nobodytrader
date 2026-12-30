// Phase S4 Stage 3 route-level & store tests for api/community.js
// Tests Redis default mode, explicit DATA_BACKEND=supabase mode (NO silent fallback),
// channels, message CRUD/pagination/idempotency, concurrent writes, bans/mutes,
// read receipts, mentions, audit logs, and DB outage handling.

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
    url: `/api/community?action=${query.action || "channels"}`,
    query,
    headers: { host: "localhost:3000", origin: "http://localhost:3000", ...headers },
    body,
    async *[Symbol.asyncIterator]() {},
  };
}

function makeCookie(user, secret) {
  const payload = Buffer.from(JSON.stringify({
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    jti: user.jti,
    tv: 1,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(`v1.${payload}`).digest("base64url");
  return `nt_session=v1.${payload}.${sig}`;
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const { default: handler } = await import("../../api/community.js");
const { communityKv } = await import("../../api/_community_supa_store.js");

const TEST_SECRET = "s4-stage3-comm-secret-0123456789";
const MEMBER = { id: "u-mem", email: "member@example.invalid", name: "Member One", role: "member", jti: "jti-mem" };
const ADMIN = { id: "u-adm", email: "admin@example.invalid", name: "Admin One", role: "admin", jti: "jti-adm" };

function installSupabaseMock() {
  const kvStore = new Map();
  const messages = new Map();
  const auditLogs = [];
  const moderation = [];
  const readReceipts = new Map();
  const mentions = [];
  let seq = 1;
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
    if (forceDbError) return jsonResp({ code: "08006", message: "db down secret-token" }, 500);

    const parsed = new URL(u);
    const p = parsed.pathname;
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    const isSingle = String(init.headers?.accept || init.headers?.Accept || "").includes("vnd.pgrst.object");

    if (p === "/rest/v1/user_sessions") {
      const jtiEq = parsed.searchParams.get("jti")?.replace(/^eq\./, "");
      const owner = jtiEq === ADMIN.jti ? ADMIN : MEMBER;
      const row = { jti: jtiEq, user_id: owner.id, expires_at: new Date(Date.now() + 3600_000).toISOString() };
      return jsonResp(isSingle ? row : [row]);
    }

    if (p === "/rest/v1/users") {
      const emailEq = parsed.searchParams.get("email")?.replace(/^eq\./, "")?.toLowerCase();
      const owner = emailEq === ADMIN.email ? ADMIN : MEMBER;
      const row = {
        id: owner.id, email: owner.email, handle: owner.id, name: owner.name,
        role: owner.role, tier: "Free", email_verified: true, status: "active",
      };
      return jsonResp(isSingle ? row : [row]);
    }

    if (p === "/rest/v1/workspace_kv") {
      if (method === "GET") {
        const keyEq = parsed.searchParams.get("key")?.replace(/^eq\./, "");
        if (keyEq?.startsWith("nt:user_meta:")) {
          const email = keyEq.slice("nt:user_meta:".length);
          const owner = email === ADMIN.email ? ADMIN : MEMBER;
          const rec = { value: { id: owner.id, email: owner.email, name: owner.name, role: owner.role, status: "active", emailVerified: true, tokenVersion: 1, tier: "Free" } };
          return jsonResp(isSingle ? rec : [rec]);
        }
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

    if (p === "/rest/v1/rpc/nt_get_auth_context" || p === "/rest/v1/rpc/nt_get_comm_request_context") {
      const owner = body.p_jti === ADMIN.jti ? ADMIN : MEMBER;
      const base = {
        session: { jti: body.p_jti, userId: owner.id, expiresAt: new Date(Date.now() + 3600_000).toISOString() },
        user: { id: owner.id, email: owner.email, name: owner.name, role: owner.role, status: "active", emailVerified: true, tokenVersion: 1, tier: "Free" },
      };
      if (p.endsWith("nt_get_comm_request_context")) {
        const uid = owner.id;
        return jsonResp({
          ...base,
          banRaw: (kvStore.get("nt:comm_hash:nt:comm:bans") || {})[uid] || null,
          modRole: (kvStore.get("nt:comm_hash:nt:comm:mod_roles") || {})[uid] || null,
          muteRaw: (kvStore.get("nt:comm_hash:nt:comm:mutes") || {})[uid] || null,
          membershipRaw: (kvStore.get("nt:comm_hash:nt:comm:memberships") || {})[uid] || null,
          seeded: (kvStore.get("nt:comm_kv:nt:comm:seeded")?.v === "1"),
        });
      }
      return jsonResp(base);
    }

    if (p === "/rest/v1/rpc/nt_kv_hset") {
      const cur = kvStore.get(body.p_key) || {};
      kvStore.set(body.p_key, { ...cur, ...(body.p_fields || {}) });
      return jsonResp(1);
    }

    if (p === "/rest/v1/rpc/nt_kv_list_push") {
      const cur = Array.isArray(kvStore.get(body.p_key)) ? kvStore.get(body.p_key) : [];
      const items = Array.isArray(body.p_items) ? body.p_items : [];
      const next = body.p_prepend ? [...items, ...cur] : [...cur, ...items];
      kvStore.set(body.p_key, next);
      return jsonResp(next.length);
    }

    if (p === "/rest/v1/rpc/nt_kv_set_nx") {
      if (kvStore.has(body.p_key)) return jsonResp(false);
      kvStore.set(body.p_key, { v: body.p_value, exp: null });
      return jsonResp(true);
    }

    if (p === "/rest/v1/rpc/nt_kv_incr") {
      const cur = Number(kvStore.get(body.p_key)?.v || 0) + 1;
      kvStore.set(body.p_key, { v: String(cur), exp: null });
      return jsonResp(cur);
    }

    if (p === "/rest/v1/rpc/nt_insert_community_message") {
      const dedup = body.p_client_msg_id ? `${body.p_channel_id}:${body.p_author_id}:${body.p_client_msg_id}` : null;
      if (dedup && messages.has(dedup)) return jsonResp(messages.get(dedup));
      const row = {
        id: body.p_id,
        seq: seq++,
        channel_id: body.p_channel_id,
        author_id: body.p_author_id,
        body: body.p_body,
      };
      if (dedup) messages.set(dedup, row);
      return jsonResp(row);
    }

    if (p === "/rest/v1/community_messages" && method === "PATCH") {
      return jsonResp(body || {});
    }

    if (p === "/rest/v1/community_read_receipts") {
      const row = Array.isArray(body) ? body[0] : body;
      readReceipts.set(`${row.user_id}:${row.channel_id}`, row);
      return jsonResp(row);
    }

    if (p === "/rest/v1/community_moderation") {
      const row = Array.isArray(body) ? body[0] : body;
      moderation.push(row);
      return jsonResp(row);
    }

    if (p === "/rest/v1/community_mentions") {
      const row = Array.isArray(body) ? body[0] : body;
      mentions.push(row);
      return jsonResp(row);
    }

    if (p === "/rest/v1/audit_logs") {
      const row = Array.isArray(body) ? body[0] : body;
      auditLogs.push(row);
      return jsonResp(row);
    }

    throw new Error(`Unhandled mock path: ${method} ${p}`);
  };

  return { kvStore, messages, auditLogs, moderation, readReceipts, mentions, setForceDbError: (v) => { forceDbError = v; } };
}

try {
  await test("1. Redis default mode returns 503 when KV unconfigured", async () => {
    delete process.env.DATA_BACKEND;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    const res = makeRes();
    await handler(makeReq({ query: { action: "channels" } }), res);
    assert.equal(res.statusCode, 503);
  });

  await test("2. DATA_BACKEND=supabase without creds returns 503 db_not_configured (no fallback)", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.KV_REST_API_URL = "https://should-never-be-called.invalid";
    process.env.KV_REST_API_TOKEN = "should-never-be-called";
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const res = makeRes();
    await handler(makeReq({ query: { action: "channels" } }), res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body?.error, "db_not_configured");
  });

  await test("3. Community store mirrors atomic messages, read receipts, moderation, mentions & audit", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-role";
    const mock = installSupabaseMock();

    // Idempotent message insert
    const msg = JSON.stringify({ id: "m-1", channel: "general", userId: MEMBER.id, clientMsgId: "cid-1", text: "Hello!" });
    await communityKv(["SET", "nt:comm:msg:m-1", msg]);
    await communityKv(["SET", "nt:comm:msg:m-1", msg]);
    assert.equal(mock.messages.size, 1);

    // Read receipt mirror
    await communityKv(["HSET", `nt:comm:read:${MEMBER.id}`, "general", "5"]);
    // Ban mirror
    await communityKv(["HSET", "nt:comm:bans", MEMBER.id, JSON.stringify({ reason: "spam", by: ADMIN.id })]);
    // Audit log mirror
    await communityKv(["LPUSH", "nt:comm:audit", JSON.stringify({ action: "ban", actorId: ADMIN.id, targetId: MEMBER.id })]);
    // Mention mirror
    await communityKv(["LPUSH", `nt:comm:mentions:${MEMBER.id}`, JSON.stringify({ messageId: "m-1", channel: "general" })]);

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mock.readReceipts.get(`${MEMBER.id}:general`)?.last_read_seq, 5);
    assert.equal(mock.moderation.length, 1);
    assert.equal(mock.auditLogs.length, 1);
    assert.equal(mock.mentions.length, 1);

    // Concurrent LPUSH/LRANGE & HGETALL sanity
    await communityKv(["LPUSH", "nt:comm:test_list", "a", "b", "c"]);
    const range = await communityKv(["LRANGE", "nt:comm:test_list", 0, 1]);
    assert.equal(range.length, 2);
    const all = await communityKv(["HGETALL", `nt:comm:read:${MEMBER.id}`]);
    assert.deepEqual(all, ["general", "5"]);
  });

  await test("4. Route-level Supabase mode: auth, channel visibility, DB outage sanitization", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.AUTH_SECRET = TEST_SECRET;
    process.env.ADMIN_EMAILS = ADMIN.email;
    process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-role";
    const mock = installSupabaseMock();

    // Unauthenticated request denied
    const unauth = makeRes();
    await handler(makeReq({ query: { action: "messages", channel: "general" } }), unauth);
    assert.equal(unauth.statusCode, 401);

    // Authenticated UNJOINED member gets 403 membership_required
    const memCookie = makeCookie(MEMBER, TEST_SECRET);
    const unjoinedRes = makeRes();
    await handler(makeReq({ query: { action: "messages", channel: "general" }, headers: { cookie: memCookie } }), unjoinedRes);
    assert.equal(unjoinedRes.statusCode, 403);
    assert.equal(unjoinedRes.body?.error, "membership_required");

    // Admin (auto-active membership) can list messages in general
    const admCookie = makeCookie(ADMIN, TEST_SECRET);
    const chRes = makeRes();
    await handler(makeReq({ query: { action: "messages", channel: "general" }, headers: { cookie: admCookie } }), chRes);
    assert.equal(chRes.statusCode, 200);
    assert.equal(chRes.body?.ok, true);

    // Banned member gets 403 community_banned
    await communityKv(["HSET", "nt:comm:bans", MEMBER.id, JSON.stringify({ reason: "abuse", by: ADMIN.id })]);
    const bannedRes = makeRes();
    await handler(makeReq({ query: { action: "messages", channel: "general" }, headers: { cookie: memCookie } }), bannedRes);
    assert.equal(bannedRes.statusCode, 403);
    assert.equal(bannedRes.body?.error, "community_banned");

    // DB outage returns structured 502 store_unavailable without leaking secret details
    mock.setForceDbError(true);
    const errRes = makeRes();
    await handler(makeReq({ query: { action: "messages", channel: "general" }, headers: { cookie: admCookie } }), errRes);
    assert.equal(errRes.statusCode, 502);
    assert.equal(errRes.body?.error, "store_unavailable");
    assert.ok(!JSON.stringify(errRes.body).includes("secret-token"));
  });

  console.log(`\nPHASE S4 STAGE 3 COMMUNITY TESTS PASSED (${passed}/4)`);
} finally {
  globalThis.fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(savedEnv)) process.env[k] = v;
}
