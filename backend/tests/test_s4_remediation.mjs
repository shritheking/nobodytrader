// Focused tests for Phase S4 Remediation (P1, P2, P3, P4 + LOW findings).
// NOTE: Concurrent RPC tests here validate repository/store behavior against a
// serialized atomic RPC mock matching the PostgreSQL RPC contract. Live Postgres
// concurrency verification should also be executed on nobodytrader-dev.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const savedEnv = { ...process.env };
const origFetch = globalThis.fetch;

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  const migrationSql = fs.readFileSync(
    path.join(ROOT, "supabase/migrations/20261228000003_phase_s4_remediation.sql"),
    "utf8",
  );

  // P1: SQL migration allows DEMO_STREAM and duration 5..1440
  await test("P1: migration aligns mentor_sessions DEMO_STREAM & duration 5..1440", () => {
    assert.ok(migrationSql.includes("'DEMO_STREAM'"));
    assert.ok(/check\s*\(\s*duration_minutes\s+between\s+5\s+and\s+1440\s*\)/i.test(migrationSql));

    const sessionsSrc = fs.readFileSync(path.join(ROOT, "api/sessions.js"), "utf8");
    assert.ok(!sessionsSrc.includes("Math.min(480, Math.max(15"), "Silent duration clamping must be removed");
  });

  // P2: Atomic RPCs exist and are restricted to service_role only
  await test("P2: all atomic workspace_kv & cleanup RPCs are service_role only", () => {
    for (const fn of [
      "nt_kv_set_nx",
      "nt_kv_incr",
      "nt_kv_expire",
      "nt_kv_hset",
      "nt_kv_hdel",
      "nt_kv_list_push",
      "nt_kv_list_trim",
      "nt_kv_sadd",
      "nt_kv_srem",
      "nt_delete_auth_token",
      "nt_delete_meet_space",
    ]) {
      assert.ok(new RegExp(`create or replace function public\\.${fn}\\b`, "i").test(migrationSql), `Missing ${fn}`);
      assert.ok(new RegExp(`revoke all on function public\\.${fn}\\b`, "i").test(migrationSql), `Missing REVOKE ${fn}`);
      assert.ok(new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role;`, "i").test(migrationSql), `Missing GRANT ${fn}`);
    }
    assert.ok(!/create policy\b/i.test(migrationSql));
    assert.ok(!/\bto (anon|authenticated|public)\b/i.test(migrationSql));
  });

  // P2: Concurrent SET NX / INCR / HSET / LPUSH / SADD via atomic RPCs (mock)
  await test("P2: concurrent atomic KV RPCs prevent lost updates & lock races", async () => {
    const repo = await import("../../api/_supabase_repo.js");
    const store = new Map();
    let chain = Promise.resolve();
    const atomic = (fn) => {
      const next = chain.then(fn, fn);
      chain = next.catch(() => {});
      return next;
    };

    const mockDb = {
      rpc(name, args) {
        return atomic(async () => {
          if (name === "nt_kv_set_nx") {
            if (store.has(args.p_key)) return { data: false, error: null };
            store.set(args.p_key, args.p_value);
            return { data: true, error: null };
          }
          if (name === "nt_kv_incr") {
            const next = Number(store.get(args.p_key) || 0) + 1;
            store.set(args.p_key, next);
            return { data: next, error: null };
          }
          if (name === "nt_kv_hset") {
            const cur = store.get(args.p_key) || {};
            store.set(args.p_key, { ...cur, ...args.p_fields });
            return { data: 1, error: null };
          }
          if (name === "nt_kv_list_push") {
            const cur = Array.isArray(store.get(args.p_key)) ? store.get(args.p_key) : [];
            const next = args.p_prepend ? [...args.p_items, ...cur] : [...cur, ...args.p_items];
            store.set(args.p_key, next);
            return { data: next.length, error: null };
          }
          if (name === "nt_kv_sadd") {
            const cur = new Set(Array.isArray(store.get(args.p_key)) ? store.get(args.p_key) : []);
            let added = 0;
            for (const m of args.p_members) { if (!cur.has(m)) { cur.add(m); added += 1; } }
            store.set(args.p_key, [...cur]);
            return { data: added, error: null };
          }
          return { data: null, error: { code: "42883" } };
        });
      },
    };

    // 10 concurrent SET NX -> exactly 1 winner
    const nxResults = await Promise.all(
      Array.from({ length: 10 }, (_, i) => repo.kvSetNxAtomic("lock:1", `w${i}`, 10, { db: mockDb })),
    );
    assert.equal(nxResults.filter(Boolean).length, 1);

    // 10 concurrent INCR -> final value exactly 10
    await Promise.all(Array.from({ length: 10 }, () => repo.kvIncrAtomic("rl:1", 60, { db: mockDb })));
    assert.equal(store.get("rl:1"), 10);

    // 5 concurrent HSET -> all 5 fields preserved
    await Promise.all(Array.from({ length: 5 }, (_, i) => repo.kvHsetAtomic("h:1", { [`f${i}`]: String(i) }, { db: mockDb })));
    assert.equal(Object.keys(store.get("h:1")).length, 5);

    // 5 concurrent list pushes -> all 5 items preserved
    await Promise.all(Array.from({ length: 5 }, (_, i) => repo.kvListPushAtomic("l:1", [`i${i}`], true, { db: mockDb })));
    assert.equal(store.get("l:1").length, 5);

    // 5 concurrent SADD with overlap -> unique set
    await Promise.all(["a", "b", "a", "c", "b"].map((m) => repo.kvSaddAtomic("s:1", [m], { db: mockDb })));
    assert.equal(store.get("s:1").length, 3);
  });

  // P3: Community mirror errors are observable (not silently swallowed)
  await test("P3: community mirror errors emit sanitized [community:mirror_error] log", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-sr-key";

    const logs = [];
    const origErr = console.error;
    console.error = (...args) => logs.push(args.join(" "));

    globalThis.fetch = async (url) => {
      const p = new URL(String(url)).pathname;
      if (p === "/rest/v1/rpc/nt_kv_hset") {
        return new Response("1", { status: 200, headers: { "content-type": "application/json" } });
      }
      // Force mirror failure on community_read_receipts
      return new Response(JSON.stringify({ code: "23503", message: "fk violation" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    };

    try {
      const { communityKv } = await import("../../api/_community_supa_store.js");
      await communityKv(["HSET", "nt:comm:read:u1", "general", "9"]);
      assert.ok(logs.some((l) => l.includes("[community:mirror_error]") && l.includes("read_receipt")));
      assert.ok(logs.every((l) => !l.includes("mock-sr-key")));
    } finally {
      console.error = origErr;
    }
  });

  // LOW: DEL auth_tokens calls nt_delete_auth_token; DEL gmeet space calls nt_delete_meet_space
  await test("LOW: DEL cleans up primary auth_tokens & google_meet_spaces rows", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-sr-key";
    const calls = [];

    globalThis.fetch = async (url) => {
      calls.push(new URL(String(url)).pathname);
      return new Response("1", { status: 200, headers: { "content-type": "application/json" } });
    };

    const { supabaseAuthKv } = await import("../../api/_auth_supa_store.js");
    const { gmeetKv } = await import("../../api/_gmeet_supa_store.js");

    await supabaseAuthKv(["DEL", "nt:otp:x@example.invalid"]);
    assert.ok(calls.includes("/rest/v1/rpc/nt_delete_auth_token"));

    await gmeetKv(["DEL", "nt:gmeet:space:sp-del"]);
    assert.ok(calls.includes("/rest/v1/rpc/nt_delete_meet_space"));
  });

  // LOW: getActiveBackend() returns "supabase" even without creds (no silent Redis fallback)
  await test("LOW: getActiveBackend() strictly honors DATA_BACKEND=supabase without silent fallback", async () => {
    process.env.DATA_BACKEND = "supabase";
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const adapter = await import("../../api/_store_adapter.js");
    assert.equal(adapter.getActiveBackend(), "supabase");

    delete process.env.DATA_BACKEND;
    assert.equal(adapter.getActiveBackend(), "redis");
  });

  // P4: api/community.js returns 502 store_unavailable on init failure (tested in stage 3 too)
  await test("P4: api/community.js wraps init sequence with sanitized 502 store_unavailable", () => {
    const src = fs.readFileSync(path.join(ROOT, "api/community.js"), "utf8");
    assert.ok(src.includes("[community:db_error]"));
    assert.ok(src.includes('error: "store_unavailable"'));
  });

  console.log(`\nPHASE S4 REMEDIATION TESTS PASSED (${passed}/7)`);
} finally {
  globalThis.fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(savedEnv)) process.env[k] = v;
}
