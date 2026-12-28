import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");

// Preserve env
const saved = {
  DATA_BACKEND: process.env.DATA_BACKEND,
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
};

delete process.env.DATA_BACKEND;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const repo = await import("../../api/_supabase_repo.js");
const dbMod = await import("../../api/_db.js");

// In-memory mock simulating atomic RPC semantics & table operations
function createMockSupabase() {
  const sessions = new Map([
    ["s1", { id: "s1", seat_limit: 1, seats_taken: 0 }],
  ]);
  const reservations = new Map();
  const tokens = new Map();
  const messages = new Map();
  const meetOauth = new Map();
  const kv = new Map();
  let seq = 1;

  return {
    _state: { sessions, reservations, tokens, messages, meetOauth, kv },
    async rpc(fnName, args) {
      if (fnName === "nt_reserve_session") {
        const s = sessions.get(args.p_session_id);
        if (!s) return { data: { ok: false, code: "not_found" }, error: null };
        const key = `${args.p_session_id}:${args.p_user_id}`;
        if (reservations.has(key)) return { data: { ok: false, code: "duplicate" }, error: null };
        if (s.seats_taken >= s.seat_limit) return { data: { ok: false, code: "full" }, error: null };
        const row = { id: args.p_reservation_id, session_id: args.p_session_id, user_id: args.p_user_id, status: "active" };
        reservations.set(key, row);
        s.seats_taken += 1;
        return { data: { ok: true, code: "ok", reservation_id: row.id }, error: null };
      }
      if (fnName === "nt_cancel_reservation") {
        const key = `${args.p_session_id}:${args.p_user_id}`;
        if (!reservations.has(key)) return { data: { ok: false, code: "not_found" }, error: null };
        reservations.delete(key);
        const s = sessions.get(args.p_session_id);
        if (s) s.seats_taken = Math.max(0, s.seats_taken - 1);
        return { data: { ok: true, code: "cancelled" }, error: null };
      }
      if (fnName === "nt_consume_auth_token") {
        const t = tokens.get(args.p_token_hash);
        if (!t || t.kind !== args.p_kind || t.consumed_at) return { data: null, error: null };
        if (args.p_email && t.email !== args.p_email) return { data: null, error: null };
        if (new Date(t.expires_at).getTime() <= Date.now()) return { data: null, error: null };
        t.consumed_at = new Date().toISOString();
        return { data: { ...t }, error: null };
      }
      if (fnName === "nt_insert_community_message") {
        const dedup = args.p_client_msg_id
          ? `${args.p_channel_id}:${args.p_author_id}:${args.p_client_msg_id}`
          : null;
        if (dedup && messages.has(dedup)) {
          return { data: { ...messages.get(dedup) }, error: null };
        }
        const row = {
          id: args.p_id,
          seq: seq++,
          channel_id: args.p_channel_id,
          author_id: args.p_author_id,
          client_msg_id: args.p_client_msg_id || null,
          body: args.p_body,
        };
        if (dedup) messages.set(dedup, row);
        return { data: { ...row }, error: null };
      }
      return { data: null, error: { code: "42883", message: "unknown rpc" } };
    },
    from(table) {
      return {
        upsert(row) {
          return {
            select() {
              return {
                async single() {
                  if (table === "google_meet_oauth") meetOauth.set(row.user_id, { ...row });
                  if (table === "workspace_kv") kv.set(row.key, row.value);
                  return { data: { ...row }, error: null };
                },
              };
            },
          };
        },
        select() {
          return {
            eq(col, val) {
              return {
                async maybeSingle() {
                  if (table === "google_meet_oauth" && col === "user_id") {
                    return { data: meetOauth.get(val) || null, error: null };
                  }
                  if (table === "workspace_kv" && col === "key") {
                    return { data: kv.has(val) ? { value: kv.get(val) } : null, error: null };
                  }
                  return { data: null, error: null };
                },
              };
            },
          };
        },
      };
    },
  };
}

try {
  await test("feature flag defaults strictly to redis", () => {
    delete process.env.DATA_BACKEND;
    assert.equal(repo.getDataBackend(), "redis");
    assert.equal(repo.isSupabaseEnabled(), false);

    process.env.DATA_BACKEND = "unknown";
    assert.equal(repo.getDataBackend(), "redis");

    process.env.DATA_BACKEND = "supabase";
    assert.equal(repo.getDataBackend(), "supabase");
    // Still disabled without credentials
    assert.equal(repo.isSupabaseEnabled(), false);
    delete process.env.DATA_BACKEND;
  });

  await test("missing configuration fails safely without leaking keys", async () => {
    assert.equal(dbMod.dbConfigured(), false);
    assert.throws(() => repo.assertSupabaseReady(), (err) => err.name === "DbNotConfiguredError");
    await assert.rejects(() => repo.getUserById("u1"), (err) => err.name === "DbNotConfiguredError");
  });

  await test("atomic session reservation enforces duplicate & seat limit", async () => {
    const db = createMockSupabase();
    const r1 = await repo.reserveSession({ sessionId: "s1", userId: "u1", reservationId: "r1" }, { db });
    assert.equal(r1.ok, true);
    const dup = await repo.reserveSession({ sessionId: "s1", userId: "u1", reservationId: "r2" }, { db });
    assert.equal(dup.code, "duplicate");
    const full = await repo.reserveSession({ sessionId: "s1", userId: "u2", reservationId: "r3" }, { db });
    assert.equal(full.code, "full");
  });

  await test("atomic cancellation frees seat and handles repeat cancel", async () => {
    const db = createMockSupabase();
    await repo.reserveSession({ sessionId: "s1", userId: "u1", reservationId: "r1" }, { db });
    const c1 = await repo.cancelReservation({ sessionId: "s1", userId: "u1" }, { db });
    assert.equal(c1.ok, true);
    assert.equal(db._state.sessions.get("s1").seats_taken, 0);
    const c2 = await repo.cancelReservation({ sessionId: "s1", userId: "u1" }, { db });
    assert.equal(c2.code, "not_found");
    // Re-reserve works after delete-based cancel
    const r2 = await repo.reserveSession({ sessionId: "s1", userId: "u2", reservationId: "r2" }, { db });
    assert.equal(r2.ok, true);
  });

  await test("single-use OTP/token consumption rejects reuse and expiry", async () => {
    const db = createMockSupabase();
    db._state.tokens.set("hash-valid", {
      id: "t1",
      kind: "otp",
      email: "user@example.com",
      token_hash: "hash-valid",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      consumed_at: null,
    });
    db._state.tokens.set("hash-expired", {
      id: "t2",
      kind: "otp",
      email: "user@example.com",
      token_hash: "hash-expired",
      expires_at: new Date(Date.now() - 1000).toISOString(),
      consumed_at: null,
    });

    const first = await repo.consumeAuthToken({ kind: "otp", tokenHash: "hash-valid", email: "USER@example.com" }, { db });
    assert.equal(first?.id, "t1");
    const reused = await repo.consumeAuthToken({ kind: "otp", tokenHash: "hash-valid", email: "user@example.com" }, { db });
    assert.equal(reused, null);
    const expired = await repo.consumeAuthToken({ kind: "otp", tokenHash: "hash-expired", email: "user@example.com" }, { db });
    assert.equal(expired, null);
  });

  await test("community message insert is idempotent on client_msg_id", async () => {
    const db = createMockSupabase();
    const m1 = await repo.insertCommunityMessage(
      { id: "m1", channelId: "general", authorId: "u1", clientMsgId: "cid-1", body: "hello" },
      { db },
    );
    const m2 = await repo.insertCommunityMessage(
      { id: "m2", channelId: "general", authorId: "u1", clientMsgId: "cid-1", body: "hello retry" },
      { db },
    );
    assert.equal(m1.id, "m1");
    assert.equal(m2.id, "m1");
    assert.equal(m2.seq, m1.seq);
  });

  await test("google_meet_oauth rejects unencrypted refresh tokens", async () => {
    const db = createMockSupabase();
    await assert.rejects(
      () => repo.upsertMeetOauth({ userId: "u1", encryptedRefreshToken: "plaintext-token" }, { db }),
      /v1:/,
    );
    const savedRow = await repo.upsertMeetOauth(
      { userId: "u1", encryptedRefreshToken: "v1:iv:tag:cipher" },
      { db },
    );
    assert.equal(savedRow.encrypted_refresh_token, "v1:iv:tag:cipher");
  });

  await test("unauthorized access is blocked in SQL migration & frontend stays clean", () => {
    const sql = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261228000001_phase_s1_foundation.sql"), "utf8");
    assert.ok(!/create policy\b/i.test(sql));
    assert.ok(/revoke all on all tables in schema public from public, anon, authenticated;/i.test(sql));
    assert.ok(/revoke all on all sequences in schema public from public, anon, authenticated;/i.test(sql));

    const verifySql = fs.readFileSync(path.join(ROOT, "supabase/verify_phase_s1.sql"), "utf8");
    assert.ok(verifySql.includes("tables_with_rls_enabled"));
    assert.ok(verifySql.includes("rpcs_anon_executable"));

    const html = fs.readFileSync(path.join(ROOT, "pipforge_trading_chart_v7.html"), "utf8");
    assert.ok(!html.includes("SUPABASE_SERVICE_ROLE_KEY"));
    assert.ok(!html.includes("_supabase_repo"));
  });

  await test("existing @supabase/supabase-js dependency is installed", async () => {
    const mod = await import("@supabase/supabase-js");
    assert.equal(typeof mod.createClient, "function");
  });

  console.log(`\nSUPABASE PHASE S2 TESTS PASSED (${passed}/9)`);
} finally {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
