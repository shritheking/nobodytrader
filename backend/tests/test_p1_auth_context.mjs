// Phase 1 Performance Optimization tests: nt_get_auth_context RPC & single-round-trip currentUser().

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const savedEnv = { ...process.env };
const origFetch = globalThis.fetch;

const TEST_SECRET = "p1-auth-ctx-secret-0123456789abcdef";

function makeReq(jti, email, tv = 1) {
  const payload = Buffer.from(JSON.stringify({
    sub: "u1",
    email,
    jti,
    tv,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })).toString("base64url");
  const sig = crypto.createHmac("sha256", TEST_SECRET).update(`v1.${payload}`).digest("base64url");
  return { headers: { cookie: `nt_session=v1.${payload}.${sig}` } };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  process.env.DATA_BACKEND = "supabase";
  process.env.AUTH_SECRET = TEST_SECRET;
  process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-sr-key";

  const { currentUser } = await import("../../api/_workspace.js");

  await test("1. Migration SQL defines service_role-only nt_get_auth_context without exposing secrets", () => {
    const sql = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/20261229000001_phase_p1_auth_context.sql"),
      "utf8",
    );
    assert.ok(/create or replace function public\.nt_get_auth_context\b/i.test(sql));
    assert.ok(/security definer/i.test(sql));
    assert.ok(/set search_path = public, pg_temp/i.test(sql));
    assert.ok(/revoke all on function public\.nt_get_auth_context\(text, text\) from public, anon, authenticated;/i.test(sql));
    assert.ok(/grant execute on function public\.nt_get_auth_context\(text, text\) to service_role;/i.test(sql));
    assert.ok(sql.includes("passwordHash"));
    assert.ok(sql.includes("totpSecret"));
    assert.ok(sql.includes("recoveryHashes"));
    assert.ok(/~ '\^\[0-9\]\{1,9\}\$'/.test(sql), "Expected defensive numeric regex guard on tokenVersion");
    assert.ok(/else 1/.test(sql), "Expected tokenVersion default to 1");
  });

  await test("2. Valid session resolves in exactly 1 DB round trip with metadata & no secrets", async () => {
    let calls = 0;
    globalThis.fetch = async (url, init = {}) => {
      calls += 1;
      const p = new URL(String(url)).pathname;
      assert.equal(p, "/rest/v1/rpc/nt_get_auth_context");
      const body = JSON.parse(init.body || "{}");
      assert.equal(body.p_jti, "jti-ok");
      assert.equal(body.p_email, "u1@example.invalid");
      return new Response(JSON.stringify({
        session: { jti: "jti-ok", userId: "u1", expiresAt: new Date(Date.now() + 3600_000).toISOString() },
        user: {
          id: "u1",
          email: "u1@example.invalid",
          handle: "trader1",
          name: "Trader One",
          role: "member",
          tier: "Pro",
          emailVerified: true,
          status: "active",
          tokenVersion: 2,
          joinedAt: "2026-01-01",
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    };

    const user = await currentUser(makeReq("jti-ok", "u1@example.invalid", 2));
    assert.equal(calls, 1, `Expected 1 DB round trip, got ${calls}`);
    assert.equal(user?.id, "u1");
    assert.equal(user?.tier, "Pro");
    assert.equal(user?.joinedAt, "2026-01-01");
    assert.equal(user?.passwordHash, undefined);
    assert.equal(user?.totpSecret, undefined);
    assert.equal(user?.recoveryHashes, undefined);
  });

  await test("3. Expired / revoked / logged-out / missing user return null immediately (no caching)", async () => {
    globalThis.fetch = async () =>
      new Response("null", { status: 200, headers: { "content-type": "application/json" } });

    assert.equal(await currentUser(makeReq("jti-expired", "u1@example.invalid")), null);
    assert.equal(await currentUser(makeReq("jti-logged-out", "u1@example.invalid")), null);
    assert.equal(await currentUser(makeReq("jti-missing-user", "ghost@example.invalid")), null);
  });

  await test("4. Revoked tokenVersion mismatch & suspended user are rejected", async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({
        session: { jti: "jti-tv", userId: "u1", expiresAt: new Date(Date.now() + 3600_000).toISOString() },
        user: {
          id: "u1", email: "u1@example.invalid", role: "member",
          emailVerified: true, status: "active", tokenVersion: 3,
        },
      }), { status: 200, headers: { "content-type": "application/json" } });

    assert.equal(await currentUser(makeReq("jti-tv", "u1@example.invalid", 2)), null);

    globalThis.fetch = async () =>
      new Response(JSON.stringify({
        session: { jti: "jti-sus", userId: "u1", expiresAt: new Date(Date.now() + 3600_000).toISOString() },
        user: {
          id: "u1", email: "u1@example.invalid", role: "member",
          emailVerified: true, status: "suspended", tokenVersion: 1,
        },
      }), { status: 200, headers: { "content-type": "application/json" } });

    assert.equal(await currentUser(makeReq("jti-sus", "u1@example.invalid", 1)), null);
  });

  await test("5. Invalid cookie never hits the database", async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls += 1; throw new Error("Should not query DB"); };
    assert.equal(await currentUser({ headers: { cookie: "nt_session=forged.bad.sig" } }), null);
    assert.equal(calls, 0);
  });

  console.log(`\nPHASE P1 AUTH CONTEXT TESTS PASSED (${passed}/5)`);
} finally {
  globalThis.fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(savedEnv)) process.env[k] = v;
}
