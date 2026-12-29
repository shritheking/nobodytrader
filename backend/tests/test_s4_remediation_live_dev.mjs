// Live PostgreSQL concurrency & remediation verification for NobodyTrader (DEV ONLY).
// Target: nobodytrader-dev. NEVER run against Production.
// SECURITY: Reads SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from env only.
// Never prints secrets, tokens, or credentials. Cleans up ONLY its own synthetic records.

import assert from "node:assert/strict";
import crypto from "node:crypto";

const SUPABASE_URL = String(process.env.SUPABASE_URL || "").trim();
const SUPABASE_SERVICE_ROLE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const SUPABASE_ANON_KEY = String(process.env.SUPABASE_ANON_KEY || "").trim();

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("MISSING_ENV: Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY locally in PowerShell.");
  console.error("Never paste credentials into chat.");
  process.exit(2);
}

const { createClient } = await import("@supabase/supabase-js");
const repo = await import("../../api/_supabase_repo.js");
const dbMod = await import("../../api/_db.js");
const db = await dbMod.getDb();

const runId = `s4live_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
const kvKeys = [];
const userIds = [];
const sessionIds = [];
const tokenHashes = [];
const spaceIds = [];

let passed = 0;
async function test(name, fn) {
  const detail = await fn();
  passed += 1;
  console.log(`PASS: ${name}${detail ? ` — ${detail}` : ""}`);
}

try {
  // 1. Verify all 11 RPCs are restricted against unauthenticated/anon execution
  await test("1. All 11 new RPCs deny unauthenticated/anon execution", async () => {
    const rpcs = [
      "nt_kv_set_nx", "nt_kv_incr", "nt_kv_expire", "nt_kv_hset", "nt_kv_hdel",
      "nt_kv_list_push", "nt_kv_list_trim", "nt_kv_sadd", "nt_kv_srem",
      "nt_delete_auth_token", "nt_delete_meet_space",
    ];
    if (SUPABASE_ANON_KEY) {
      const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      for (const fn of rpcs) {
        const res = await anon.rpc(fn, {});
        assert.ok(res.error, `Expected anon EXECUTE on ${fn} to be denied`);
      }
      return "11/11 denied for anon key";
    }
    const base = SUPABASE_URL.replace(/\/+$/, "");
    for (const fn of rpcs) {
      const r = await fetch(`${base}/rest/v1/rpc/${fn}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.ok(r.status === 401 || r.status === 403, `Expected 401/403 for ${fn}, got ${r.status}`);
    }
    return "11/11 denied unauthenticated (401/403)";
  });

  // 2. Verify mentor_sessions accepts DEMO_STREAM and duration_minutes 5..1440
  await test("2. mentor_sessions accepts DEMO_STREAM & durations 5 and 1440 (rejects 4 & 1441)", async () => {
    const sMin = `${runId}_demo_5`;
    const sMax = `${runId}_demo_1440`;
    sessionIds.push(sMin, sMax);

    const r1 = await db.from("mentor_sessions").insert({
      id: sMin, title: "S4 Demo 5m", status: "DEMO_STREAM", duration_minutes: 5, seat_limit: 5, seats_taken: 0,
    }).select("id,status,duration_minutes").single();
    assert.ifError(r1.error);
    assert.equal(r1.data.status, "DEMO_STREAM");
    assert.equal(r1.data.duration_minutes, 5);

    const r2 = await db.from("mentor_sessions").insert({
      id: sMax, title: "S4 Demo 1440m", status: "DEMO_STREAM", duration_minutes: 1440, seat_limit: 5, seats_taken: 0,
    }).select("id,status,duration_minutes").single();
    assert.ifError(r2.error);
    assert.equal(r2.data.duration_minutes, 1440);

    const badLow = await db.from("mentor_sessions").insert({
      id: `${runId}_bad_4`, title: "Too short", status: "UPCOMING", duration_minutes: 4, seat_limit: 5, seats_taken: 0,
    });
    assert.ok(badLow.error, "Expected CHECK error for duration_minutes=4");

    const badHigh = await db.from("mentor_sessions").insert({
      id: `${runId}_bad_1441`, title: "Too long", status: "UPCOMING", duration_minutes: 1441, seat_limit: 5, seats_taken: 0,
    });
    assert.ok(badHigh.error, "Expected CHECK error for duration_minutes=1441");
    return "DEMO_STREAM + 5 + 1440 OK; 4 & 1441 rejected";
  });

  // 3. Concurrent nt_kv_set_nx
  await test("3. Concurrent nt_kv_set_nx (10 parallel callers)", async () => {
    const key = `${runId}_lock`;
    kvKeys.push(key);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => repo.kvSetNxAtomic(key, `winner_${i}`, 60)),
    );
    const winners = results.filter(Boolean).length;
    assert.equal(winners, 1, `Expected 1 winner, got ${winners}`);
    return `winners=${winners}/10, losers=${10 - winners}/10`;
  });

  // 4. Concurrent nt_kv_incr
  await test("4. Concurrent nt_kv_incr (10 parallel callers)", async () => {
    const key = `${runId}_incr`;
    kvKeys.push(key);
    await Promise.all(Array.from({ length: 10 }, () => repo.kvIncrAtomic(key, 60)));
    const stored = await repo.getWorkspaceKv(key);
    assert.equal(Number(stored?.v), 10, `Expected final count 10, got ${stored?.v}`);
    return `final_count=${stored?.v}/10`;
  });

  // 5. Concurrent nt_kv_hset
  await test("5. Concurrent nt_kv_hset (8 parallel field writes)", async () => {
    const key = `${runId}_hash`;
    kvKeys.push(key);
    await Promise.all(
      Array.from({ length: 8 }, (_, i) => repo.kvHsetAtomic(key, { [`f${i}`]: `v${i}` })),
    );
    const stored = await repo.getWorkspaceKv(key);
    const fieldCount = Object.keys(stored || {}).length;
    assert.equal(fieldCount, 8, `Expected 8 fields, got ${fieldCount}`);
    return `fields_preserved=${fieldCount}/8`;
  });

  // 6. Concurrent nt_kv_list_push
  await test("6. Concurrent nt_kv_list_push (8 parallel pushes)", async () => {
    const key = `${runId}_list`;
    kvKeys.push(key);
    await Promise.all(
      Array.from({ length: 8 }, (_, i) => repo.kvListPushAtomic(key, [`item_${i}`], true)),
    );
    const stored = await repo.getWorkspaceKv(key);
    assert.equal(Array.isArray(stored) ? stored.length : 0, 8, `Expected 8 items`);
    return `items_preserved=${stored.length}/8`;
  });

  // 7. Concurrent nt_kv_sadd
  await test("7. Concurrent nt_kv_sadd (8 parallel adds with overlaps)", async () => {
    const key = `${runId}_set`;
    kvKeys.push(key);
    const inputs = ["a", "b", "c", "d", "a", "b", "e", "c"];
    await Promise.all(inputs.map((m) => repo.kvSaddAtomic(key, [m])));
    const stored = await repo.getWorkspaceKv(key);
    assert.equal(Array.isArray(stored) ? stored.length : 0, 5, `Expected 5 unique members`);
    return `unique_members=${stored.length}/5`;
  });

  // 8. Concurrent nt_reserve_session (10 callers, 3 seats)
  await test("8. Concurrent nt_reserve_session (10 callers, seat_limit=3)", async () => {
    const sessId = `${runId}_conc_sess`;
    sessionIds.push(sessId);
    const { error: sErr } = await db.from("mentor_sessions").insert({
      id: sessId, title: "S4 Conc Seats", status: "UPCOMING", duration_minutes: 60, seat_limit: 3, seats_taken: 0,
    });
    assert.ifError(sErr);

    const testUsers = Array.from({ length: 10 }, (_, i) => ({
      id: `${runId}_u${i}`,
      email: `${runId}_u${i}@example.invalid`,
      handle: `${runId}_h${i}`,
      name: `S4 Conc ${i}`,
      role: "member",
      tier: "Free",
      status: "active",
    }));
    userIds.push(...testUsers.map((u) => u.id));
    const { error: uErr } = await db.from("users").insert(testUsers);
    assert.ifError(uErr);

    const results = await Promise.all(
      testUsers.map((u, i) => repo.reserveSession({
        sessionId: sessId,
        userId: u.id,
        reservationId: `${runId}_r${i}`,
      })),
    );
    const okCount = results.filter((r) => r?.ok === true).length;
    const fullCount = results.filter((r) => r?.code === "full").length;
    const sess = await repo.getMentorSession(sessId);
    assert.equal(okCount, 3, `Expected 3 reserved, got ${okCount}`);
    assert.equal(fullCount, 7, `Expected 7 full, got ${fullCount}`);
    assert.equal(sess?.seats_taken, 3, `Expected seats_taken=3, got ${sess?.seats_taken}`);
    return `reserved=${okCount}, full=${fullCount}, seats_taken=${sess?.seats_taken}`;
  });

  // 9. Concurrent OAuth state single-use consumption (5 callers, 1 token)
  await test("9. Concurrent nt_consume_auth_token OAuth state (5 parallel callers)", async () => {
    const hash = crypto.createHash("sha256").update(`${runId}_gstate`).digest("hex");
    tokenHashes.push(hash);
    await repo.insertAuthToken({
      email: null,
      kind: "gstate",
      tokenHash: hash,
      payload: { raw: JSON.stringify({ test: true }) },
      expiresAt: new Date(Date.now() + 60_000),
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, () => repo.consumeAuthToken({ kind: "gstate", tokenHash: hash, email: null })),
    );
    const consumedCount = results.filter(Boolean).length;
    assert.equal(consumedCount, 1, `Expected exactly 1 consume, got ${consumedCount}`);
    return `consumed=${consumedCount}/5, rejected=${5 - consumedCount}/5`;
  });

  // 10. Deletion RPCs (nt_delete_auth_token & nt_delete_meet_space)
  await test("10. nt_delete_auth_token & nt_delete_meet_space delete target row only", async () => {
    const delHash = crypto.createHash("sha256").update(`${runId}_del_tok`).digest("hex");
    tokenHashes.push(delHash);
    await repo.insertAuthToken({
      email: null,
      kind: "otp",
      tokenHash: delHash,
      payload: { raw: "{}" },
      expiresAt: new Date(Date.now() + 60_000),
    });
    const tDel1 = await repo.deleteAuthTokenByHash({ kind: "otp", tokenHash: delHash });
    const tDel2 = await repo.deleteAuthTokenByHash({ kind: "otp", tokenHash: delHash });
    assert.equal(tDel1, 1);
    assert.equal(tDel2, 0);

    const spId = `${runId}_sp`;
    spaceIds.push(spId);
    await repo.upsertMeetSpace({
      spaceId: spId,
      hostUserId: null,
      meetUri: "https://meet.google.com/s4-del-test",
      spaceName: `spaces/${spId}`,
    });
    const sDel1 = await repo.deleteMeetSpace(spId);
    const sDel2 = await repo.deleteMeetSpace(spId);
    assert.equal(sDel1, 1);
    assert.equal(sDel2, 0);
    return `auth_token_del=${tDel1}->${tDel2}, meet_space_del=${sDel1}->${sDel2}`;
  });

  console.log(`\nLIVE S4 REMEDIATION VERIFICATION PASSED (${passed}/10)`);
} finally {
  const warnings = [];
  const tryDel = async (label, fn) => {
    try {
      const res = await fn();
      if (res && res.error) warnings.push(`${label}: ${res.error.code || res.error.message}`);
    } catch (e) {
      warnings.push(`${label}: ${e.message}`);
    }
  };

  if (sessionIds.length) {
    await tryDel("session_reservations", () => db.from("session_reservations").delete().in("session_id", sessionIds));
    await tryDel("mentor_sessions", () => db.from("mentor_sessions").delete().in("id", sessionIds));
  }
  if (userIds.length) await tryDel("users", () => db.from("users").delete().in("id", userIds));
  if (kvKeys.length) await tryDel("workspace_kv", () => db.from("workspace_kv").delete().in("key", kvKeys));
  if (tokenHashes.length) await tryDel("auth_tokens", () => db.from("auth_tokens").delete().in("token_hash", tokenHashes));
  if (spaceIds.length) await tryDel("google_meet_spaces", () => db.from("google_meet_spaces").delete().in("space_id", spaceIds));

  if (warnings.length) {
    console.error("CLEANUP_WARNINGS:", warnings.join(" | "));
  } else {
    console.log("CLEANUP: OK (removed only synthetic s4live_* records from this run)");
  }
}
