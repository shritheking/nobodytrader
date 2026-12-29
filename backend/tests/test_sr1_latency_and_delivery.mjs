/**
 * Phase SR1 Latency & Delivery Regression Tests:
 * - Precise [comm:perf] timing emitted for every message broadcast
 * - Single bounded retry on transient 5xx / network error; NO retry on 4xx
 * - Cached keep-alive headers target reused cleanly across broadcasts
 * - Two-account A->B and B->A event ordering & deduplication via seenSeqs
 * - Channel isolation (Pro/VIP channels excluded from Free member JWT claims)
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  issueSupabaseRealtimeToken,
  publishSupabaseRealtimeEvent,
} from "../../api/_supa_realtime.js";

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

await test("Always logs [comm:perf] timing for message broadcasts and sends keep-alive header", async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevSrv = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origFetch = globalThis.fetch;
  const origLog = console.log;
  process.env.SUPABASE_URL = "https://perf-mock.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_mock_key_123456";
  const logs = [];
  const seenHeaders = [];
  console.log = (...args) => logs.push(args.join(" "));
  globalThis.fetch = async (_url, init) => {
    seenHeaders.push(init.headers);
    return new Response("{}", { status: 202 });
  };
  try {
    const ok = await publishSupabaseRealtimeEvent({ seq: 101, type: "message", channel: "general", message: { id: "m1" } });
    assert.equal(ok, true);
    assert.equal(seenHeaders[0].Connection, "keep-alive");
    assert.ok(logs.some((l) => l.includes("[comm:perf]") && l.includes('"stage":"supa_rt_publish"') && l.includes('"type":"message"') && l.includes('"seq":101')));
  } finally {
    console.log = origLog;
    globalThis.fetch = origFetch;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevUrl;
    if (prevSrv === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSrv;
  }
});

await test("Retries once on transient 5xx and succeeds; never retries 403", async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevSrv = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origFetch = globalThis.fetch;
  const origLog = console.log;
  process.env.SUPABASE_URL = "https://retry-mock.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_retry_key_123456";
  let calls = 0;
  console.log = () => {};
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return new Response("err", { status: 503 });
    if (calls === 2) return new Response("{}", { status: 202 });
    return new Response("forbidden", { status: 403 });
  };
  try {
    const ok503 = await publishSupabaseRealtimeEvent({ seq: 102, type: "message", channel: "general" });
    assert.equal(ok503, true);
    assert.equal(calls, 2);

    const ok403 = await publishSupabaseRealtimeEvent({ seq: 103, type: "message", channel: "general" });
    assert.equal(ok403, false);
    assert.equal(calls, 3); // no retry on 403
  } finally {
    console.log = origLog;
    globalThis.fetch = origFetch;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevUrl;
    if (prevSrv === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSrv;
  }
});

await test("Two-account A->B / B->A JWT isolation, ordering, and deduplication", async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevJwt = process.env.SUPABASE_JWT_SECRET;
  process.env.SUPABASE_URL = "https://iso-mock.supabase.co";
  process.env.SUPABASE_JWT_SECRET = "iso-test-secret";
  try {
    const tokA = issueSupabaseRealtimeToken({
      user: { id: "user-A" },
      role: "member",
      channels: ["general"],
      writableChannels: ["general"],
    });
    const tokB = issueSupabaseRealtimeToken({
      user: { id: "user-B" },
      role: "mentor",
      channels: ["general", "signals"],
      writableChannels: ["general", "signals"],
    });
    const claimsA = JSON.parse(Buffer.from(tokA.token.split(".")[1], "base64url").toString("utf8"));
    const claimsB = JSON.parse(Buffer.from(tokB.token.split(".")[1], "base64url").toString("utf8"));
    assert.deepEqual(claimsA.nt_channels, ["nt:comm:general"]);
    assert.equal(claimsA.nt_channels.includes("nt:comm:signals"), false);
    assert.deepEqual(claimsB.nt_channels, ["nt:comm:general", "nt:comm:signals"]);

    // Verify frontend handleCommRtEvent ordering & seenSeqs deduplication
    const html = readFileSync("pipforge_trading_chart_v7.html", "utf8");
    const start = html.indexOf("const commRt=");
    const end = html.indexOf("const commTabId=", start);
    const received = [];
    const ctx = vm.createContext({
      location: { hash: "#community" },
      U: { id: "user-B" },
      ch: "general",
      commState: { me: { id: "user-B" }, typing: {}, seq: 0, unread: {} },
      applyCommMsg: (m) => { received.push(m.seq); return true; },
      patchCommMessages: () => {},
      patchCommChrome: () => {},
      patchCommTyping: () => {},
      loadCommunityMembers: () => {},
      Set, Map, Date, Math, Number, String, Boolean, JSON, Array, Object,
    });
    vm.runInContext(html.slice(start, end).replace(/^const commRt=/, "var commRt="), ctx);
    ctx.handleCommRtEvent({ seq: 10, type: "message", channel: "general", message: { id: "m10", seq: 10 } });
    ctx.handleCommRtEvent({ seq: 10, type: "message", channel: "general", message: { id: "m10", seq: 10 } }); // duplicate
    ctx.handleCommRtEvent({ seq: 11, type: "message", channel: "general", message: { id: "m11", seq: 11 } });
    assert.deepEqual(received, [10, 11]);
    assert.equal(ctx.commState.seq, 11);
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevUrl;
    if (prevJwt === undefined) delete process.env.SUPABASE_JWT_SECRET; else process.env.SUPABASE_JWT_SECRET = prevJwt;
  }
});

console.log(`ALL ${passed} SR1 LATENCY & DELIVERY TESTS PASSED`);
