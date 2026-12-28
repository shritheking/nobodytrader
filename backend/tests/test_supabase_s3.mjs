// Phase S3 unit/integration tests: feature-flagged backend adapter,
// expanded repository layer, concurrency, failure handling & security invariants.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");

const saved = {
  DATA_BACKEND: process.env.DATA_BACKEND,
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
};

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const adapter = await import("../../api/_store_adapter.js");
const repo = await import("../../api/_supabase_repo.js");

function createConcurrentMockDb(seatLimit = 3) {
  const session = { id: "s_conc", seat_limit: seatLimit, seats_taken: 0 };
  const reservations = new Map();
  const users = new Map();
  const kv = new Map();
  const meetOauth = new Map();
  const meetSpaces = new Map();
  const messages = new Map();
  const tokens = new Map();
  let lock = Promise.resolve();
  let seq = 1;

  function withLock(fn) {
    const next = lock.then(fn, fn);
    lock = next.catch(() => {});
    return next;
  }

  return {
    _state: { session, reservations, users, kv, meetOauth, meetSpaces, messages, tokens },
    async rpc(fnName, args) {
      return withLock(async () => {
        if (fnName === "nt_reserve_session") {
          if (args.p_session_id !== session.id) return { data: { ok: false, code: "not_found" }, error: null };
          const key = `${args.p_session_id}:${args.p_user_id}`;
          if (reservations.has(key)) return { data: { ok: false, code: "duplicate" }, error: null };
          if (session.seats_taken >= session.seat_limit) return { data: { ok: false, code: "full" }, error: null };
          reservations.set(key, { id: args.p_reservation_id, user_id: args.p_user_id });
          session.seats_taken += 1;
          return { data: { ok: true, code: "ok", reservation_id: args.p_reservation_id }, error: null };
        }
        if (fnName === "nt_cancel_reservation") {
          const key = `${args.p_session_id}:${args.p_user_id}`;
          if (!reservations.has(key)) return { data: { ok: false, code: "not_found" }, error: null };
          reservations.delete(key);
          session.seats_taken = Math.max(0, session.seats_taken - 1);
          return { data: { ok: true, code: "cancelled" }, error: null };
        }
        if (fnName === "nt_consume_auth_token") {
          const t = tokens.get(args.p_token_hash);
          if (!t || t.consumed_at) return { data: null, error: null };
          t.consumed_at = new Date().toISOString();
          return { data: { ...t }, error: null };
        }
        if (fnName === "nt_insert_community_message") {
          const dedup = args.p_client_msg_id ? `${args.p_channel_id}:${args.p_author_id}:${args.p_client_msg_id}` : null;
          if (dedup && messages.has(dedup)) return { data: { ...messages.get(dedup) }, error: null };
          const row = { id: args.p_id, seq: seq++, channel_id: args.p_channel_id, author_id: args.p_author_id, body: args.p_body };
          if (dedup) messages.set(dedup, row);
          return { data: { ...row }, error: null };
        }
        return { data: null, error: { code: "42883", message: "unknown rpc" } };
      });
    },
    from(table) {
      const store = {
        users,
        workspace_kv: kv,
        google_meet_oauth: meetOauth,
        google_meet_spaces: meetSpaces,
      }[table];

      return {
        upsert(row) {
          return {
            select() {
              return {
                async single() {
                  if (table === "users") store.set(row.id, { ...row });
                  if (table === "workspace_kv") store.set(row.key, row.value);
                  if (table === "google_meet_oauth") store.set(row.user_id, { ...row });
                  if (table === "google_meet_spaces") store.set(row.space_id, { ...row });
                  return { data: { ...row }, error: null };
                },
              };
            },
          };
        },
        select() {
          const filter = {};
          const chain = {
            eq(col, val) {
              filter[col] = val;
              return chain;
            },
            async maybeSingle() {
              if (table === "users" && filter.email) {
                for (const u of store.values()) {
                  if (String(u.email).toLowerCase() === String(filter.email).toLowerCase()) {
                    return { data: u, error: null };
                  }
                }
                return { data: null, error: null };
              }
              if (table === "workspace_kv" && filter.key) {
                return { data: store.has(filter.key) ? { value: store.get(filter.key) } : null, error: null };
              }
              if (table === "google_meet_oauth" && filter.user_id) {
                return { data: store.get(filter.user_id) || null, error: null };
              }
              if (table === "google_meet_spaces" && filter.space_id) {
                return { data: store.get(filter.space_id) || null, error: null };
              }
              return { data: null, error: null };
            },
          };
          return chain;
        },
        delete() {
          return {
            async eq(col, val) {
              if (table === "google_meet_oauth" && col === "user_id") store.delete(val);
              if (table === "users" && col === "id") store.delete(val);
              return { error: null };
            },
          };
        },
      };
    },
  };
}

try {
  await test("1. Backend switching defaults to redis and falls back safely without Supabase creds", () => {
    delete process.env.DATA_BACKEND;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    assert.equal(adapter.getActiveBackend(), "redis");

    process.env.DATA_BACKEND = "supabase";
    // Strict no-silent-fallback contract: active backend stays "supabase" even without creds
    assert.equal(adapter.getActiveBackend(), "supabase");

    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic-service-key";
    assert.equal(adapter.getActiveBackend(), "supabase");

    process.env.DATA_BACKEND = "redis";
    assert.equal(adapter.getActiveBackend(), "redis");

    process.env.DATA_BACKEND = "bogus";
    assert.equal(adapter.getActiveBackend(), "redis");

    const health = adapter.backendHealth();
    assert.equal(health.active, "redis");
    assert.ok(!JSON.stringify(health).includes("synthetic-service-key"));
  });

  await test("2. All 6 domains route cleanly through adapter when forced to Supabase", async () => {
    const db = createConcurrentMockDb(2);
    const opts = { db, forceSupabase: true };

    // 1) Users
    const u = await adapter.usersStore.upsert({ id: "u1", email: "a@example.invalid", handle: "h1", name: "A" }, opts);
    assert.equal(u.id, "u1");
    const found = await adapter.usersStore.getByEmail("A@EXAMPLE.INVALID", opts);
    assert.equal(found?.id, "u1");

    // 2) Auth tokens
    db._state.tokens.set("th1", { id: "tok1", kind: "otp", token_hash: "th1", consumed_at: null });
    const t1 = await adapter.authStore.consumeToken({ kind: "otp", tokenHash: "th1" }, opts);
    assert.equal(t1?.id, "tok1");
    const t2 = await adapter.authStore.consumeToken({ kind: "otp", tokenHash: "th1" }, opts);
    assert.equal(t2, null);

    // 3) Sessions & Reservations
    const r = await adapter.sessionsStore.reserve({ sessionId: "s_conc", userId: "u1", reservationId: "r1" }, opts);
    assert.equal(r.ok, true);
    const c = await adapter.sessionsStore.cancel({ sessionId: "s_conc", userId: "u1" }, opts);
    assert.equal(c.ok, true);

    // 4) Community idempotent message
    const m1 = await adapter.communityStore.insertMessage({ id: "m1", channelId: "general", authorId: "u1", clientMsgId: "c1", body: "hi" }, opts);
    const m2 = await adapter.communityStore.insertMessage({ id: "m2", channelId: "general", authorId: "u1", clientMsgId: "c1", body: "retry" }, opts);
    assert.equal(m1.id, m2.id);

    // 5) Google Meet OAuth & spaces (v1: preserved)
    await assert.rejects(() => adapter.googleMeetStore.upsertOauth({ userId: "u1", encryptedRefreshToken: "plain" }, opts), /v1:/);
    await adapter.googleMeetStore.upsertOauth({ userId: "u1", encryptedRefreshToken: "v1:iv:tag:ct" }, opts);
    const oauth = await adapter.googleMeetStore.getOauth("u1", opts);
    assert.equal(oauth?.encrypted_refresh_token, "v1:iv:tag:ct");
    await repo.upsertMeetSpace({ spaceId: "sp1", hostUserId: "u1", meetUri: "https://meet.google.com/abc", spaceName: "spaces/1" }, { db });
    assert.equal((await repo.getMeetSpace("sp1", { db }))?.space_id, "sp1");

    // 6) Workspace KV
    await adapter.workspaceStore.set("nt:ws:watchlist", ["NIFTY 50"], opts);
    const wl = await adapter.workspaceStore.get("nt:ws:watchlist", [], opts);
    assert.deepEqual(wl, ["NIFTY 50"]);
    assert.deepEqual(await adapter.workspaceStore.get("nt:ws:missing", ["default"], opts), ["default"]);
  });

  await test("3. Concurrent reservations allow exactly seat_limit winners", async () => {
    const db = createConcurrentMockDb(3);
    const attempts = Array.from({ length: 10 }, (_, i) =>
      adapter.sessionsStore.reserve(
        { sessionId: "s_conc", userId: `u_${i}`, reservationId: `r_${i}` },
        { db, forceSupabase: true },
      ),
    );
    const results = await Promise.all(attempts);
    const winners = results.filter((r) => r.ok === true);
    const full = results.filter((r) => r.code === "full");
    assert.equal(winners.length, 3);
    assert.equal(full.length, 7);
    assert.equal(db._state.session.seats_taken, 3);
  });

  await test("4. Failure handling sanitizes DB errors without exposing secrets", async () => {
    const failingDb = {
      async rpc() {
        return { data: null, error: { code: "42501", message: "permission denied secret-hint" } };
      },
    };
    await assert.rejects(
      () => adapter.sessionsStore.reserve({ sessionId: "s1", userId: "u1", reservationId: "r1" }, { db: failingDb, forceSupabase: true }),
      (err) => err.message.includes("42501") && !err.message.includes("secret-hint"),
    );
  });

  await test("5. Redis-to-Supabase mapping covers all core namespaces", () => {
    const mapKeys = Object.keys(adapter.REDIS_TO_SUPABASE_MAP);
    for (const required of [
      "nt:user:*",
      "nt:session:*",
      "nt:otp:*",
      "nt:ws:session:*",
      "nt:ws:rsv:*",
      "nt:comm:msg:*",
      "nt:gmeet:oauth:*",
      "nt:ws:watchlist",
    ]) {
      assert.ok(mapKeys.includes(required), `Missing mapping for ${required}`);
    }
  });

  await test("6. S2 service_role grants migration keeps public/anon/authenticated locked", () => {
    const grantSql = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/20261228000002_phase_s2_service_role_grants.sql"),
      "utf8",
    );
    assert.ok(/grant usage on schema public to service_role;/i.test(grantSql));
    assert.ok(/grant select, insert, update, delete on table/i.test(grantSql));
    assert.ok(/to service_role;/i.test(grantSql));
    assert.ok(!/to (anon|authenticated|public)\b/i.test(grantSql));
    assert.ok(!/create policy\b/i.test(grantSql));
  });

  await test("7. Frontend stays completely isolated from Supabase server modules", () => {
    const html = fs.readFileSync(path.join(ROOT, "pipforge_trading_chart_v7.html"), "utf8");
    assert.ok(!html.includes("SUPABASE_SERVICE_ROLE_KEY"));
    assert.ok(!html.includes("_store_adapter"));
    assert.ok(!html.includes("_supabase_repo"));
  });

  console.log(`\nSUPABASE PHASE S3 TESTS PASSED (${passed}/7)`);
} finally {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
