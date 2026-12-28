import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SQL_PATH = path.join(ROOT, "supabase/migrations/20261228000001_phase_s1_foundation.sql");
const sql = fs.readFileSync(SQL_PATH, "utf8");

const REQUIRED_TABLES = [
  "users",
  "user_sessions",
  "auth_tokens",
  "mentor_sessions",
  "session_reservations",
  "workspace_kv",
  "community_channels",
  "community_messages",
  "community_memberships",
  "community_moderation",
  "community_read_receipts",
  "community_mentions",
  "google_meet_oauth",
  "google_meet_spaces",
  "audit_logs",
];

// 1. All 15 tables exist
for (const tbl of REQUIRED_TABLES) {
  assert.ok(
    new RegExp(`create table if not exists public\\.${tbl}\\b`, "i").test(sql),
    `Missing table definition: ${tbl}`,
  );
}

// 2. RLS enabled on ALL 15 tables
for (const tbl of REQUIRED_TABLES) {
  assert.ok(
    new RegExp(`alter table public\\.${tbl} enable row level security;`, "i").test(sql),
    `Missing RLS enablement for: ${tbl}`,
  );
}

// 3. ZERO public/anon write policies
assert.ok(!/create policy\b/i.test(sql), "No public/anon RLS policies should be defined in Phase S1");
assert.ok(/revoke all on all tables in schema public from public, anon, authenticated;/i.test(sql));

// 4. Atomic RPCs + search_path + service_role-only grants
const RPCS = [
  "nt_reserve_session",
  "nt_cancel_reservation",
  "nt_consume_auth_token",
  "nt_insert_community_message",
];
for (const fn of RPCS) {
  assert.ok(new RegExp(`create or replace function public\\.${fn}\\b`, "i").test(sql), `Missing RPC: ${fn}`);
  assert.ok(new RegExp(`revoke all on function public\\.${fn}\\b`, "i").test(sql), `Missing REVOKE for: ${fn}`);
  assert.ok(
    new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role;`, "i").test(sql),
    `Missing service_role GRANT for: ${fn}`,
  );
}
assert.ok(/for update;/i.test(sql), "Expected row-level FOR UPDATE lock for reservations");
assert.ok(/consumed_at is null/i.test(sql), "Expected atomic single-use check in nt_consume_auth_token");
assert.ok(/on conflict \(channel_id, author_id, client_msg_id\) do nothing/i.test(sql), "Expected idempotent insert");
assert.ok(/encrypted_refresh_token like 'v1:%'/i.test(sql), "Expected AES-256-GCM v1 prefix check");

// 5. api/_db.js fails safely when unconfigured and never exposes service-role key
const origUrl = process.env.SUPABASE_URL;
const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

const dbMod = await import("../../api/_db.js");
assert.equal(dbMod.dbConfigured(), false);
assert.deepEqual(dbMod.missingDbEnv(), ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]);
await assert.rejects(() => dbMod.getDb(), (err) => err.name === "DbNotConfiguredError");

let statusCode = 0;
let payload = null;
dbMod.dbNotConfiguredResponse({
  status(c) { statusCode = c; return this; },
  json(p) { payload = p; return this; },
});
assert.equal(statusCode, 503);
assert.equal(payload?.error, "db_not_configured");
assert.ok(!JSON.stringify(payload).includes("SUPABASE_SERVICE_ROLE_KEY"));

// 6. Ensure frontend files never reference SUPABASE_SERVICE_ROLE_KEY
const html = fs.readFileSync(path.join(ROOT, "pipforge_trading_chart_v7.html"), "utf8");
assert.ok(!html.includes("SUPABASE_SERVICE_ROLE_KEY"), "Service-role key must never appear in frontend HTML");

if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;

console.log("SUPABASE PHASE S1 FOUNDATION TESTS PASSED (15 tables, 4 RPCs, RLS, safe fail)");
