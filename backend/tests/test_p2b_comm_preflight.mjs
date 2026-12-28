// Phase 2B tests: atomic Community preflight RPC (rate-limit + dedup + seq).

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
  process.env.DATA_BACKEND = "supabase";
  process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-sr-key";

  const { commPreflightAtomic } = await import("../../api/_supabase_repo.js");

  await test("1. Migration SQL defines service_role-only nt_comm_preflight RPC", () => {
    const sql = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/20261229000003_phase_p2b_comm_preflight.sql"),
      "utf8",
    );
    assert.ok(/create or replace function public\.nt_comm_preflight\(/i.test(sql));
    assert.ok(/security definer/i.test(sql));
    assert.ok(/set search_path = public, pg_temp/i.test(sql));
    assert.ok(/public\.nt_kv_incr\(p_rl_key/i.test(sql));
    assert.ok(/public\.nt_kv_incr\(p_seq_key/i.test(sql));
    assert.ok(/revoke all on function public\.nt_comm_preflight\(text, integer, integer, text, text\) from public, anon, authenticated;/i.test(sql));
    assert.ok(/grant execute on function public\.nt_comm_preflight\(text, integer, integer, text, text\) to service_role;/i.test(sql));
    assert.ok(!/\bto (anon|authenticated|public)\b/i.test(sql));
  });

  await test("2. Concurrent preflights return strictly monotonic distinct sequence numbers", async () => {
    let rl = 0;
    let seq = 0;
    let chain = Promise.resolve();
    const serial = (fn) => {
      const next = chain.then(fn, fn);
      chain = next.catch(() => {});
      return next;
    };

    const mockDb = {
      rpc(name, args) {
        return serial(async () => {
          assert.equal(name, "nt_comm_preflight");
          rl += 1;
          if (rl > args.p_rl_max) {
            return { data: { allowed: false, rlCount: rl, existingId: null, existingMsg: null, seq: null }, error: null };
          }
          seq += 1;
          return { data: { allowed: true, rlCount: rl, existingId: null, existingMsg: null, seq }, error: null };
        });
      },
    };

    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        commPreflightAtomic({ rlKey: "rl:u1", rlMax: 15, rlWindowSec: 30, dedupKey: "", seqKey: "seq" }, { db: mockDb }),
      ),
    );
    const seqs = results.map((r) => r.seq);
    assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6]);
    assert.equal(results.every((r) => r.allowed), true);
  });

  await test("3. Rate-limit denial and duplicate hits do NOT consume sequence numbers", async () => {
    let rl = 0;
    let seq = 10;
    const dedup = new Map([["dedup:u1:dup1", "m-dup"]]);
    const msgs = new Map([["m-dup", { id: "m-dup", text: "already sent", seq: 7 }]]);

    const mockDb = {
      async rpc(_name, args) {
        rl += 1;
        if (rl > args.p_rl_max) {
          return { data: { allowed: false, rlCount: rl, existingId: null, existingMsg: null, seq: null }, error: null };
        }
        if (args.p_dedup_key && dedup.has(args.p_dedup_key)) {
          const eid = dedup.get(args.p_dedup_key);
          return { data: { allowed: true, rlCount: rl, existingId: eid, existingMsg: msgs.get(eid), seq: null }, error: null };
        }
        seq += 1;
        return { data: { allowed: true, rlCount: rl, existingId: null, existingMsg: null, seq }, error: null };
      },
    };

    // Duplicate hit returns inline message, does not burn seq
    const dupRes = await commPreflightAtomic({ rlKey: "rl", rlMax: 2, rlWindowSec: 30, dedupKey: "dedup:u1:dup1", seqKey: "seq" }, { db: mockDb });
    assert.equal(dupRes.allowed, true);
    assert.equal(dupRes.existingId, "m-dup");
    assert.equal(dupRes.existingMsg?.id, "m-dup");
    assert.equal(dupRes.seq, null);
    assert.equal(seq, 10);

    // Normal send allocates seq 11
    const okRes = await commPreflightAtomic({ rlKey: "rl", rlMax: 2, rlWindowSec: 30, dedupKey: "", seqKey: "seq" }, { db: mockDb });
    assert.equal(okRes.seq, 11);

    // 3rd call hits rate limit, does not burn seq
    const rlRes = await commPreflightAtomic({ rlKey: "rl", rlMax: 2, rlWindowSec: 30, dedupKey: "", seqKey: "seq" }, { db: mockDb });
    assert.equal(rlRes.allowed, false);
    assert.equal(rlRes.seq, null);
    assert.equal(seq, 11);
  });

  await test("4. DB error propagates sanitized error code without leaking secrets", async () => {
    const failingDb = {
      async rpc() {
        return { data: null, error: { code: "08006", message: "connection down secret-leak" } };
      },
    };
    await assert.rejects(
      () => commPreflightAtomic({ rlKey: "rl", rlMax: 15, rlWindowSec: 30, seqKey: "seq" }, { db: failingDb }),
      (err) => err.message.includes("08006") && !err.message.includes("secret-leak"),
    );
  });

  console.log(`\nPHASE P2B PREFLIGHT TESTS PASSED (${passed}/4)`);
} finally {
  globalThis.fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(savedEnv)) process.env[k] = v;
}
