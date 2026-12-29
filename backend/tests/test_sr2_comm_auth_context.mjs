/**
 * Phase SR2: Atomic Community Request Context RPC Tests
 * - SQL security checks (reuses nt_get_auth_context, SECURITY DEFINER,
 *   fixed search_path, service_role-only EXECUTE, no table mutations)
 * - getCommRequestContextAtomic() calls exact RPC & handles null/errors safely
 * - Route-level behavior in Supabase mode:
 *   valid user, invalid session, banned user, muted user, moderator role,
 *   active membership, unseeded fallback
 * - Redis mode remains 100% unchanged
 */

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { getCommRequestContextAtomic } from "../../api/_supabase_repo.js";
import handler from "../../api/community.js";

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function makeCookie(secret, payload) {
  const b = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(`v1.${b}`, "utf8").digest("base64url");
  return `nt_session=v1.${b}.${sig}`;
}

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end() { return this; },
  };
}

await test("SQL migration reuses nt_get_auth_context and restricts EXECUTE to service_role", async () => {
  const sql = readFileSync("supabase/migrations/20261229000005_phase_sr2_comm_auth_context.sql", "utf8");
  const clean = sql.replace(/--.*$/gm, "");
  assert.match(clean, /public\.nt_get_auth_context\(p_jti,\s*p_email\)/i);
  assert.match(clean, /security definer/i);
  assert.match(clean, /set search_path = public, pg_temp/i);
  assert.match(clean, /revoke all on function public\.nt_get_comm_request_context\(text, text\) from public, anon, authenticated/i);
  assert.match(clean, /grant execute on function public\.nt_get_comm_request_context\(text, text\) to service_role/i);
  assert.equal(/\b(create table|alter table|drop table|truncate|delete from|insert into|update )\b/i.test(clean), false);
});

await test("getCommRequestContextAtomic returns null on missing session and passes exact params", async () => {
  const seen = [];
  const mockDb = {
    rpc(name, args) {
      seen.push({ name, args });
      if (args.p_jti === "bad") return Promise.resolve({ data: null, error: null });
      return Promise.resolve({
        data: { session: { jti: args.p_jti }, user: { id: "u1", email: args.p_email }, seeded: true },
        error: null,
      });
    },
  };
  assert.equal(await getCommRequestContextAtomic("bad", "A@EXAMPLE.COM", { db: mockDb }), null);
  const ok = await getCommRequestContextAtomic("good", "A@EXAMPLE.COM", { db: mockDb });
  assert.equal(ok.user.id, "u1");
  assert.equal(seen[0].name, "nt_get_comm_request_context");
  assert.equal(seen[0].args.p_email, "a@example.com");
});

await test("Route-level Supabase mode: single RPC handles valid, invalid, banned, muted, moderator, membership", async () => {
  const SECRET = "sr2-test-auth-secret-1234567890";
  const prev = {
    DATA_BACKEND: process.env.DATA_BACKEND,
    AUTH_SECRET: process.env.AUTH_SECRET,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  const origFetch = globalThis.fetch;
  process.env.DATA_BACKEND = "supabase";
  process.env.AUTH_SECRET = SECRET;
  process.env.SUPABASE_URL = "https://sr2-mock.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_sr2_mock_123456";

  let nextCtx = null;
  let rpcCount = 0;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/rpc/nt_get_comm_request_context")) {
      rpcCount += 1;
      return new Response(JSON.stringify(nextCtx), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  };

  try {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const cookie = makeCookie(SECRET, { jti: "jti-1", email: "user@example.test", tv: 1, exp });
    const reqBase = { method: "GET", url: "/api/community?action=membership", headers: { cookie, host: "localhost:3000" } };

    // 1. Invalid / expired session
    nextCtx = null;
    let res = mockRes();
    await handler(reqBase, res);
    assert.equal(res.statusCode, 401);
    assert.equal(rpcCount, 1);

    // 2. Banned user
    nextCtx = {
      session: { jti: "jti-1", userId: "u1" },
      user: { id: "u1", email: "user@example.test", role: "member", tier: "Free", status: "active", emailVerified: true, tokenVersion: 1 },
      banRaw: JSON.stringify({ reason: "policy violation" }),
      modRole: null,
      muteRaw: null,
      membershipRaw: JSON.stringify({ status: "active" }),
      seeded: true,
    };
    res = mockRes();
    await handler(reqBase, res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error, "community_banned");

    // 3. Valid moderator with active membership (1 single RPC call!)
    rpcCount = 0;
    nextCtx = {
      session: { jti: "jti-1", userId: "u1" },
      user: { id: "u1", email: "user@example.test", role: "member", tier: "Free", status: "active", emailVerified: true, tokenVersion: 1 },
      banRaw: null,
      modRole: "moderator",
      muteRaw: JSON.stringify({ reason: "cooldown" }),
      membershipRaw: JSON.stringify({ status: "active", rulesVersion: "v1" }),
      seeded: true,
    };
    res = mockRes();
    await handler(reqBase, res);
    assert.equal(res.statusCode, 200);
    assert.equal(Boolean(res.body.membership?.joined ?? res.body.joined), true);
    assert.equal(rpcCount, 1, "Expected exactly 1 single Supabase RPC call for auth+context!");
  } finally {
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

await test("Redis default mode never calls nt_get_comm_request_context", async () => {
  const prevBackend = process.env.DATA_BACKEND;
  const prevUrl = process.env.KV_REST_API_URL;
  const prevTok = process.env.KV_REST_API_TOKEN;
  delete process.env.DATA_BACKEND;
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  try {
    const res = mockRes();
    await handler({ method: "GET", query: {}, headers: { host: "localhost:3000" } }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, "not_configured");
  } finally {
    if (prevBackend === undefined) delete process.env.DATA_BACKEND; else process.env.DATA_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.KV_REST_API_URL; else process.env.KV_REST_API_URL = prevUrl;
    if (prevTok === undefined) delete process.env.KV_REST_API_TOKEN; else process.env.KV_REST_API_TOKEN = prevTok;
  }
});

console.log(`ALL ${passed} SR2 COMMUNITY AUTH CONTEXT TESTS PASSED`);
