import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { getActiveBackend } from "../../api/_store_adapter.js";
import { DbNotConfiguredError, getDb } from "../../api/_db.js";

let passed = 0;

// 1. No remaining useSupabaseBackend references in api/*.js; all 4 modules use isSupabaseBackend
for (const file of ["api/auth.js", "api/community.js", "api/google-meet.js", "api/sessions.js"]) {
  const src = fs.readFileSync(path.resolve(file), "utf8");
  assert.equal(src.includes("useSupabaseBackend"), false, `${file} must not contain useSupabaseBackend`);
  assert.ok(src.includes("function isSupabaseBackend()"), `${file} must define isSupabaseBackend()`);
}
passed++;

// 2. Backend selection defaults to redis, switches only on explicit DATA_BACKEND=supabase, fails closed when creds missing
{
  const prevBackend = process.env.DATA_BACKEND;
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    delete process.env.DATA_BACKEND;
    assert.equal(getActiveBackend(), "redis", "Default backend must be redis");

    process.env.DATA_BACKEND = "supabase";
    assert.equal(getActiveBackend(), "supabase", "Explicit DATA_BACKEND=supabase must select supabase");

    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    await assert.rejects(() => getDb(), (err) => err instanceof DbNotConfiguredError && err.code === "db_not_configured");
  } finally {
    if (prevBackend === undefined) delete process.env.DATA_BACKEND; else process.env.DATA_BACKEND = prevBackend;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
  }
  passed++;
}

// 3. Logout resetCommState() clears Account A community state and disconnects Realtime before Account B logs in
{
  const html = fs.readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
  const resetLine = html.split(/\r?\n/).find((l) => l.startsWith("function resetCommState()"));
  assert.ok(resetLine, "resetCommState() must be defined in pipforge_trading_chart_v7.html");
  assert.ok(html.includes("sv(null);resetCommState();"), "Logout handler must invoke resetCommState()");

  const calls = { poll: 0, hb: 0, rt: 0 };
  const ctx = vm.createContext({
    commState: {
      me: { id: "user-a", name: "Account A" },
      membership: { joined: true, status: "active" },
      membershipLoaded: true,
      _membershipChecking: true,
      messages: { general: [{ id: "m1", userId: "user-a", text: "Private A message" }] },
      loadedChannels: { general: true },
      loadingChannels: { setups: true },
      deniedChannels: { signals: true },
      hasMore: { general: true },
      channelsLoaded: true,
      unread: { general: 3 },
      mentions: [{ id: "n1" }],
      unreadMentions: 1,
      hasNewAnnouncement: true,
      seq: 42,
      loaded: true,
      error: "old err",
      replyTo: { id: "m1" },
      editingId: "m1",
      _lastChromeSig: "sig",
      _lastMembersSig: "sig",
      _lastMsgSigs: { m1: "sig" },
    },
    stopCommPoll: () => { calls.poll++; },
    stopCommHeartbeat: () => { calls.hb++; },
    disconnectCommRealtime: () => { calls.rt++; },
  });
  vm.runInContext(resetLine, ctx);
  ctx.resetCommState();

  assert.equal(calls.poll, 1, "Must stop poll timer");
  assert.equal(calls.hb, 1, "Must stop heartbeat timer");
  assert.equal(calls.rt, 1, "Must disconnect Realtime subscriptions");
  assert.equal(ctx.commState.me, null, "Must clear commState.me");
  assert.equal(ctx.commState.membership, null, "Must clear commState.membership");
  assert.equal(ctx.commState.membershipLoaded, false, "Must clear commState.membershipLoaded");
  assert.equal(Object.keys(ctx.commState.messages).length, 0, "Must clear cached messages");
  assert.equal(Object.keys(ctx.commState.loadedChannels).length, 0, "Must clear loadedChannels");
  assert.equal(ctx.commState.channelsLoaded, false, "Must reset channelsLoaded");
  assert.equal(ctx.commState.seq, 0, "Must reset seq");

  // Simulate Account B logging in inside the same tab
  ctx.commState.me = { id: "user-b", name: "Account B" };
  assert.equal(ctx.commState.me.id, "user-b");
  assert.equal(ctx.commState.messages.general, undefined, "Account A messages must not leak to Account B");
  passed++;
}

console.log(`PASS: test_p3_remediation (${passed}/3)`);
