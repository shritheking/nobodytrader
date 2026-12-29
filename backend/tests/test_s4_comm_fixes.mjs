// Regression tests for the 3 Phase S4 Community Preview fixes:
// Fix 1: Atomic EVAL PUSH_AND_TRIM_LUA via nt_comm_push_and_trim RPC
// Fix 2: Bounded retry & token-safe release in withCommunityLock
// Fix 3: Skip community_messages FK mirror for synthetic seed messages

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

try {
  process.env.DATA_BACKEND = "supabase";
  process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-sr-key";

  const { communityKv, withCommunityLock } = await import("../../api/_community_supa_store.js");

  await test("Migration SQL: nt_comm_push_and_trim & nt_kv_release_lock are service_role only", () => {
    const sql = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/20261228000004_phase_s4_comm_push_and_trim.sql"),
      "utf8",
    );
    assert.ok(/create or replace function public\.nt_comm_push_and_trim\b/i.test(sql));
    assert.ok(/create or replace function public\.nt_kv_release_lock\b/i.test(sql));
    assert.ok(/revoke all on function public\.nt_comm_push_and_trim\b/i.test(sql));
    assert.ok(/grant execute on function public\.nt_comm_push_and_trim\([^)]*\) to service_role;/i.test(sql));
    assert.ok(/grant execute on function public\.nt_kv_release_lock\([^)]*\) to service_role;/i.test(sql));
    assert.ok(!/\bto (anon|authenticated|public)\b/i.test(sql));
  });

  await test("Fix 1: EVAL PUSH_AND_TRIM_LUA stores message, trims, evicts FIFO & deduplicates", async () => {
    const kv = new Map();
    const mirrored = [];
    let chain = Promise.resolve();
    const serial = (fn) => {
      const next = chain.then(fn, fn);
      chain = next.catch(() => {});
      return next;
    };

    const jsonResp = (data) => new Response(JSON.stringify(data), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

    globalThis.fetch = async (url, init = {}) => {
      const p = new URL(String(url)).pathname;
      const body = init.body ? JSON.parse(init.body) : {};
      return serial(async () => {
        if (p === "/rest/v1/rpc/nt_comm_push_and_trim") {
          kv.set(body.p_msg_key, body.p_msg_value);
          const list = Array.isArray(kv.get(body.p_list_key)) ? [...kv.get(body.p_list_key)] : [];
          if (!list.includes(body.p_msg_id)) list.push(body.p_msg_id);
          let evicted = [];
          if (list.length > body.p_max_len) {
            const overflow = list.length - body.p_max_len;
            evicted = list.splice(0, overflow);
          }
          kv.set(body.p_list_key, list);
          return jsonResp(evicted);
        }
        if (p === "/rest/v1/rpc/nt_insert_community_message") {
          mirrored.push(body);
          return jsonResp({ id: body.p_id, seq: mirrored.length });
        }
        throw new Error(`Unexpected path: ${p}`);
      });
    };

    const makeMsg = (id, text) => JSON.stringify({ id, channel: "general", userId: "u-real-1", text });

    // Push 3 messages with maxLen=2 -> m1 evicted
    const ev1 = await communityKv(["EVAL", PUSH_AND_TRIM_LUA, 2, "nt:comm:ch:general", "nt:comm:msg:m1", makeMsg("m1", "one"), "m1", "2"]);
    const ev2 = await communityKv(["EVAL", PUSH_AND_TRIM_LUA, 2, "nt:comm:ch:general", "nt:comm:msg:m2", makeMsg("m2", "two"), "m2", "2"]);
    // Duplicate m2 should NOT duplicate in list or evict m1
    const evDup = await communityKv(["EVAL", PUSH_AND_TRIM_LUA, 2, "nt:comm:ch:general", "nt:comm:msg:m2", makeMsg("m2", "two"), "m2", "2"]);
    const ev3 = await communityKv(["EVAL", PUSH_AND_TRIM_LUA, 2, "nt:comm:ch:general", "nt:comm:msg:m3", makeMsg("m3", "three"), "m3", "2"]);

    assert.deepEqual(ev1, []);
    assert.deepEqual(ev2, []);
    assert.deepEqual(evDup, []);
    assert.deepEqual(ev3, ["m1"]);
    assert.deepEqual(kv.get("nt:comm_list:nt:comm:ch:general"), ["m2", "m3"]);
    // Phase 2A: mirroring happens inside nt_comm_push_and_trim (0 extra client RPCs)
    assert.equal(mirrored.length, 0);

    // Concurrent sends
    await Promise.all(
      ["m4", "m5", "m6", "m7"].map((id) =>
        communityKv(["EVAL", PUSH_AND_TRIM_LUA, 2, "nt:comm:ch:general", `nt:comm:msg:${id}`, makeMsg(id, id), id, "2"]),
      ),
    );
    assert.equal(kv.get("nt:comm_list:nt:comm:ch:general").length, 2);
  });

  await test("Fix 2: withCommunityLock retries under contention and releases token-safely", async () => {
    const locks = new Map();
    const releases = [];
    const jsonResp = (data) => new Response(JSON.stringify(data), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

    globalThis.fetch = async (url, init = {}) => {
      const p = new URL(String(url)).pathname;
      const body = init.body ? JSON.parse(init.body) : {};
      if (p === "/rest/v1/rpc/nt_kv_set_nx") {
        if (locks.has(body.p_key)) return jsonResp(false);
        locks.set(body.p_key, body.p_value);
        return jsonResp(true);
      }
      if (p === "/rest/v1/rpc/nt_kv_release_lock") {
        releases.push(body);
        if (locks.get(body.p_key) === body.p_token) locks.delete(body.p_key);
        return jsonResp(1);
      }
      throw new Error(`Unexpected path: ${p}`);
    };

    const order = [];
    await Promise.all([
      withCommunityLock("nt:comm:lock:seed", async () => {
        order.push("start-1");
        await new Promise((r) => setTimeout(r, 30));
        order.push("end-1");
      }),
      withCommunityLock("nt:comm:lock:seed", async () => {
        order.push("start-2");
        await new Promise((r) => setTimeout(r, 10));
        order.push("end-2");
      }),
    ]);

    assert.equal(order.length, 4);
    assert.equal(locks.size, 0);
    assert.equal(releases.length, 2);
    // Mutual exclusion: second task never started before first finished
    assert.ok(order.indexOf("end-1") < order.indexOf("start-2") || order.indexOf("end-2") < order.indexOf("start-1"));
  });

  await test("Fix 3: Synthetic seed messages stay in KV without FK mirror; real messages mirror", async () => {
    const mirrored = [];
    const jsonResp = (data) => new Response(JSON.stringify(data), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

    globalThis.fetch = async (url, init = {}) => {
      const p = new URL(String(url)).pathname;
      const body = init.body ? JSON.parse(init.body) : {};
      if (p === "/rest/v1/workspace_kv") return jsonResp(body);
      if (p === "/rest/v1/rpc/nt_insert_community_message") {
        mirrored.push(body);
        return jsonResp({ id: body.p_id, seq: 1 });
      }
      throw new Error(`Unexpected path: ${p}`);
    };

    const seedMsg = JSON.stringify({
      id: "cmsg-seed-announcements",
      channel: "announcements",
      userId: "system-mentor",
      text: "Welcome to NobodyTrader!",
    });
    const realMsg = JSON.stringify({
      id: "cmsg-real-1",
      channel: "general",
      userId: "u-real-99",
      text: "Hello world!",
    });

    await communityKv(["SET", "nt:comm:msg:cmsg-seed-announcements", seedMsg]);
    await communityKv(["SET", "nt:comm:msg:cmsg-real-1", realMsg]);

    assert.equal(mirrored.length, 1);
    assert.equal(mirrored[0].p_id, "cmsg-real-1");
    assert.equal(mirrored[0].p_author_id, "u-real-99");
  });

  console.log(`\nPHASE S4 COMMUNITY FIX TESTS PASSED (${passed}/4)`);
} finally {
  globalThis.fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(savedEnv)) process.env[k] = v;
}
