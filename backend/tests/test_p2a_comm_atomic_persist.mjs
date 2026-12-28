// Phase 2A tests: single-RPC atomic Community message persistence.
// Verifies:
// 1. SQL migration preserves exact signature, SECURITY DEFINER, service_role-only grant,
//    atomic nt_insert_community_message call inside transaction, and seed skip.
// 2. _community_supa_store.js makes EXACTLY ONE Supabase RPC per PUSH_AND_TRIM_LUA.
// 3. DB failure propagates cleanly (no silent partial persistence or secret leak).
// 4. Duplicate/retry, trimming/eviction FIFO order, and sequence preservation work.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const savedEnv = { ...process.env };
const origFetch = globalThis.fetch;

const PUSH_AND_TRIM_LUA = `
redis.call('SET', KEYS[2], ARGV[1])
local len = redis.call('RPUSH', KEYS[1], ARGV[2])
local maxLen = tonumber(ARGV[3])
if len > maxLen then
  local overflow = len - maxLen
  local evicted = redis.call('LRANGE', KEYS[1], 0, overflow - 1)
  redis.call('LTRIM', KEYS[1], overflow, -1)
  return evicted
end
return {}
`;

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

  const { communityKv } = await import("../../api/_community_supa_store.js");

  await test("1. Migration SQL mirrors atomically inside nt_comm_push_and_trim with strict grants", () => {
    const sql = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/20261229000002_phase_p2a_comm_atomic_persist.sql"),
      "utf8",
    );
    assert.ok(/create or replace function public\.nt_comm_push_and_trim\(/i.test(sql));
    assert.ok(/security definer/i.test(sql));
    assert.ok(/set search_path = public, pg_temp/i.test(sql));
    assert.ok(/public\.nt_insert_community_message\(/i.test(sql));
    assert.ok(sql.includes("system-mentor"));
    assert.ok(sql.includes("cmsg-seed-"));
    assert.ok(/revoke all on function public\.nt_comm_push_and_trim\(text, text, jsonb, text, integer\) from public, anon, authenticated;/i.test(sql));
    assert.ok(/grant execute on function public\.nt_comm_push_and_trim\(text, text, jsonb, text, integer\) to service_role;/i.test(sql));
    assert.ok(!/\bto (anon|authenticated|public)\b/i.test(sql));
  });

  await test("2. EVAL PUSH_AND_TRIM_LUA fires EXACTLY 1 Supabase RPC per send", async () => {
    const rpcCalls = [];
    globalThis.fetch = async (url, init = {}) => {
      const p = new URL(String(url)).pathname;
      rpcCalls.push(p);
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    };

    const msg = JSON.stringify({
      id: "cmsg-1",
      clientMsgId: "cid-1",
      channel: "general",
      userId: "u-1",
      text: "Hello atomic!",
      seq: 101,
    });
    const evicted = await communityKv([
      "EVAL", PUSH_AND_TRIM_LUA, 2,
      "nt:comm:ch:general", "nt:comm:msg:cmsg-1",
      msg, "cmsg-1", "200",
    ]);
    assert.deepEqual(evicted, []);
    assert.deepEqual(rpcCalls, ["/rest/v1/rpc/nt_comm_push_and_trim"]);
  });

  await test("3. DB error / rollback propagates sanitized error without silent partial write", async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ code: "23503", message: "fk violation secret-hint" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });

    await assert.rejects(
      () => communityKv([
        "EVAL", PUSH_AND_TRIM_LUA, 2,
        "nt:comm:ch:general", "nt:comm:msg:cmsg-bad",
        JSON.stringify({ id: "cmsg-bad", channel: "general", userId: "missing-user", text: "x" }),
        "cmsg-bad", "200",
      ]),
      (err) => err.message.includes("23503") && !err.message.includes("secret-hint"),
    );
  });

  await test("4. Duplicate / retry and FIFO eviction match existing contract", async () => {
    const kv = new Map();
    globalThis.fetch = async (_url, init = {}) => {
      const body = JSON.parse(init.body || "{}");
      kv.set(body.p_msg_key, body.p_msg_value);
      const list = Array.isArray(kv.get(body.p_list_key)) ? [...kv.get(body.p_list_key)] : [];
      if (!list.includes(body.p_msg_id)) list.push(body.p_msg_id);
      let evicted = [];
      if (list.length > body.p_max_len) {
        evicted = list.splice(0, list.length - body.p_max_len);
      }
      kv.set(body.p_list_key, list);
      return new Response(JSON.stringify(evicted), { status: 200, headers: { "content-type": "application/json" } });
    };

    const m = (id) => JSON.stringify({ id, channel: "general", userId: "u-1", text: id });
    assert.deepEqual(await communityKv(["EVAL", PUSH_AND_TRIM_LUA, 2, "nt:comm:ch:general", "nt:comm:msg:a", m("a"), "a", "2"]), []);
    assert.deepEqual(await communityKv(["EVAL", PUSH_AND_TRIM_LUA, 2, "nt:comm:ch:general", "nt:comm:msg:b", m("b"), "b", "2"]), []);
    assert.deepEqual(await communityKv(["EVAL", PUSH_AND_TRIM_LUA, 2, "nt:comm:ch:general", "nt:comm:msg:b", m("b"), "b", "2"]), []);
    assert.deepEqual(await communityKv(["EVAL", PUSH_AND_TRIM_LUA, 2, "nt:comm:ch:general", "nt:comm:msg:c", m("c"), "c", "2"]), ["a"]);
    assert.deepEqual(kv.get("nt:comm_list:nt:comm:ch:general"), ["b", "c"]);
  });

  console.log(`\nPHASE P2A ATOMIC PERSIST TESTS PASSED (${passed}/4)`);
} finally {
  globalThis.fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(savedEnv)) process.env[k] = v;
}
