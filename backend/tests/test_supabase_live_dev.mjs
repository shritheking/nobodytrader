// Live integration test suite for NobodyTrader Phase S2 (Supabase DEVELOPMENT DB only).
// SECURITY:
// - Reads SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from environment only.
// - Never prints, logs, or stores any secret values.
// - Uses unique synthetic IDs and cleans up ONLY records created by this run.
// - NEVER run against Production.

import assert from "node:assert/strict";
import crypto from "node:crypto";

const SUPABASE_URL = String(process.env.SUPABASE_URL || "").trim();
const SUPABASE_SERVICE_ROLE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const SUPABASE_ANON_KEY = String(process.env.SUPABASE_ANON_KEY || "").trim();

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  const missing = [];
  if (!SUPABASE_URL) missing.push("SUPABASE_URL");
  if (!SUPABASE_SERVICE_ROLE_KEY) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  console.error(`MISSING_ENV: ${missing.join(", ")}`);
  console.error("Set them locally in PowerShell before running this script. Never paste keys into chat.");
  process.exit(2);
}

const repo = await import("../../api/_supabase_repo.js");
const dbMod = await import("../../api/_db.js");
const { createClient } = await import("@supabase/supabase-js");

const runId = `s2_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
const testUser1Id = `${runId}_u1`;
const testUser2Id = `${runId}_u2`;
const testEmail1 = `${runId}_u1@example.invalid`;
const testEmail2 = `${runId}_u2@example.invalid`;
const testHandle1 = `${runId}_h1`;
const testHandle2 = `${runId}_h2`;
const testSessionId = `${runId}_sess`;
const testRes1Id = `${runId}_r1`;
const testRes2Id = `${runId}_r2`;
const testRes3Id = `${runId}_r3`;
const testMsg1Id = `${runId}_m1`;
const testMsg2Id = `${runId}_m2`;
const testClientMsgId = `${runId}_cid`;
const validTokenHash = crypto.createHash("sha256").update(`${runId}_otp_valid`).digest("hex");
const expiredTokenHash = crypto.createHash("sha256").update(`${runId}_otp_expired`).digest("hex");

const db = await dbMod.getDb();
let passed = 0;

async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  await test("1. Create and retrieve test users", async () => {
    const u1 = await repo.upsertUser({
      id: testUser1Id,
      email: testEmail1,
      handle: testHandle1,
      name: "S2 Test User One",
      role: "member",
      tier: "Free",
      email_verified: false,
      status: "active",
    });
    assert.equal(u1.id, testUser1Id);

    const u2 = await repo.upsertUser({
      id: testUser2Id,
      email: testEmail2,
      handle: testHandle2,
      name: "S2 Test User Two",
      role: "member",
      tier: "Free",
      email_verified: false,
      status: "active",
    });
    assert.equal(u2.id, testUser2Id);

    const byId = await repo.getUserById(testUser1Id);
    assert.equal(byId?.id, testUser1Id);

    const byEmail = await repo.getUserByEmail(testEmail1.toUpperCase());
    assert.equal(byEmail?.id, testUser1Id);
  });

  await test("2. Create and consume a valid OTP token", async () => {
    const inserted = await repo.insertAuthToken({
      email: testEmail1,
      kind: "otp",
      tokenHash: validTokenHash,
      payload: { test: true },
      expiresAt: new Date(Date.now() + 5 * 60_000),
    });
    assert.equal(inserted.token_hash, validTokenHash);

    const consumed = await repo.consumeAuthToken({
      kind: "otp",
      tokenHash: validTokenHash,
      email: testEmail1,
    });
    assert.ok(consumed && consumed.id === inserted.id);
    assert.ok(consumed.consumed_at);
  });

  await test("3. Reject reused and expired OTP tokens", async () => {
    const reused = await repo.consumeAuthToken({
      kind: "otp",
      tokenHash: validTokenHash,
      email: testEmail1,
    });
    assert.equal(reused, null);

    await repo.insertAuthToken({
      email: testEmail1,
      kind: "otp",
      tokenHash: expiredTokenHash,
      payload: { test: true },
      expiresAt: new Date(Date.now() - 60_000),
    });
    const expired = await repo.consumeAuthToken({
      kind: "otp",
      tokenHash: expiredTokenHash,
      email: testEmail1,
    });
    assert.equal(expired, null);
  });

  await test("4. Reserve mentor session atomically", async () => {
    const { error } = await db.from("mentor_sessions").insert({
      id: testSessionId,
      title: "S2 Capacity Test Session",
      status: "UPCOMING",
      required_tier: "Free",
      meeting_provider: "nobody_meet",
      seat_limit: 1,
      seats_taken: 0,
    });
    assert.ifError(error);

    const r1 = await repo.reserveSession({
      sessionId: testSessionId,
      userId: testUser1Id,
      reservationId: testRes1Id,
    });
    assert.equal(r1?.ok, true);
    assert.equal(r1?.reservation_id, testRes1Id);

    const sess = await repo.getMentorSession(testSessionId);
    assert.equal(sess?.seats_taken, 1);
  });

  await test("5. Reject duplicate reservation", async () => {
    const dup = await repo.reserveSession({
      sessionId: testSessionId,
      userId: testUser1Id,
      reservationId: testRes2Id,
    });
    assert.equal(dup?.ok, false);
    assert.equal(dup?.code, "duplicate");
  });

  await test("6. Reject full-session capacity", async () => {
    const full = await repo.reserveSession({
      sessionId: testSessionId,
      userId: testUser2Id,
      reservationId: testRes3Id,
    });
    assert.equal(full?.ok, false);
    assert.equal(full?.code, "full");
  });

  await test("7. Cancel reservation and verify seat count returns to 0", async () => {
    const c1 = await repo.cancelReservation({
      sessionId: testSessionId,
      userId: testUser1Id,
    });
    assert.equal(c1?.ok, true);
    assert.equal(c1?.code, "cancelled");

    const sess = await repo.getMentorSession(testSessionId);
    assert.equal(sess?.seats_taken, 0);

    const c2 = await repo.cancelReservation({
      sessionId: testSessionId,
      userId: testUser1Id,
    });
    assert.equal(c2?.ok, false);
    assert.equal(c2?.code, "not_found");
  });

  await test("8. Insert and retrieve idempotent community message", async () => {
    const m1 = await repo.insertCommunityMessage({
      id: testMsg1Id,
      channelId: "general",
      authorId: testUser1Id,
      clientMsgId: testClientMsgId,
      body: "S2 synthetic idempotency test",
    });
    assert.equal(m1?.id, testMsg1Id);

    const m2 = await repo.insertCommunityMessage({
      id: testMsg2Id,
      channelId: "general",
      authorId: testUser1Id,
      clientMsgId: testClientMsgId,
      body: "S2 duplicate retry should return original",
    });
    assert.equal(m2?.id, testMsg1Id);
    assert.equal(m2?.seq, m1?.seq);

    const fetched = await repo.listChannelMessages("general", { limit: 20 });
    const hits = fetched.filter((row) => row.id === testMsg1Id);
    assert.equal(hits.length, 1);
  });

  await test("9. Verify encrypted Google Meet token format (synthetic only)", async () => {
    await assert.rejects(
      () => repo.upsertMeetOauth({
        userId: testUser1Id,
        encryptedRefreshToken: "not-encrypted-plaintext",
      }),
      /v1:/,
    );

    const syntheticCipher = `v1:syntheticiv:synthetictag:${runId}`;
    const saved = await repo.upsertMeetOauth({
      userId: testUser1Id,
      encryptedRefreshToken: syntheticCipher,
    });
    assert.equal(saved?.encrypted_refresh_token, syntheticCipher);

    const loaded = await repo.getMeetOauth(testUser1Id);
    assert.equal(loaded?.encrypted_refresh_token, syntheticCipher);

    // Also verify DB-level CHECK constraint rejects non-v1 plaintext directly
    const { error: checkErr } = await db.from("google_meet_oauth").upsert({
      user_id: testUser2Id,
      encrypted_refresh_token: "raw_plaintext_bypass_attempt",
    });
    assert.ok(checkErr, "Expected DB CHECK constraint to reject non-v1 ciphertext");
  });

  await test("10. Verify unauthorized anon/unauthenticated access is denied", async () => {
    if (SUPABASE_ANON_KEY) {
      const anonClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const tableRes = await anonClient.from("users").select("id").limit(1);
      assert.ok(tableRes.error, "Expected anon SELECT on public.users to be denied");

      const rpcRes = await anonClient.rpc("nt_reserve_session", {
        p_session_id: testSessionId,
        p_user_id: testUser1Id,
        p_reservation_id: `${runId}_anon`,
      });
      assert.ok(rpcRes.error, "Expected anon EXECUTE on nt_reserve_session to be denied");
    } else {
      const base = SUPABASE_URL.replace(/\/+$/, "");
      const tblResp = await fetch(`${base}/rest/v1/users?select=id&limit=1`);
      assert.ok(
        tblResp.status === 401 || tblResp.status === 403,
        `Expected unauthenticated table access to return 401/403, got ${tblResp.status}`,
      );
      const rpcResp = await fetch(`${base}/rest/v1/rpc/nt_reserve_session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          p_session_id: testSessionId,
          p_user_id: testUser1Id,
          p_reservation_id: `${runId}_unauth`,
        }),
      });
      assert.ok(
        rpcResp.status === 401 || rpcResp.status === 403,
        `Expected unauthenticated RPC access to return 401/403, got ${rpcResp.status}`,
      );
    }
  });

  console.log(`\nLIVE SUPABASE DEV VERIFICATION PASSED (${passed}/10)`);
} finally {
  // Clean up ONLY synthetic records created by this run
  const cleanupErrors = [];
  const tryDel = async (label, fn) => {
    try {
      const res = await fn();
      if (res && res.error) cleanupErrors.push(`${label}: ${res.error.code || res.error.message}`);
    } catch (e) {
      cleanupErrors.push(`${label}: ${e.message}`);
    }
  };

  await tryDel("community_messages", () => db.from("community_messages").delete().in("id", [testMsg1Id, testMsg2Id]));
  await tryDel("session_reservations", () => db.from("session_reservations").delete().in("id", [testRes1Id, testRes2Id, testRes3Id]));
  await tryDel("mentor_sessions", () => db.from("mentor_sessions").delete().eq("id", testSessionId));
  await tryDel("auth_tokens", () => db.from("auth_tokens").delete().in("token_hash", [validTokenHash, expiredTokenHash]));
  await tryDel("google_meet_oauth", () => db.from("google_meet_oauth").delete().in("user_id", [testUser1Id, testUser2Id]));
  await tryDel("users", () => db.from("users").delete().in("id", [testUser1Id, testUser2Id]));

  if (cleanupErrors.length > 0) {
    console.error("CLEANUP_WARNINGS:", cleanupErrors.join(" | "));
  } else {
    console.log("CLEANUP: OK (removed only synthetic test records from this run)");
  }
}
