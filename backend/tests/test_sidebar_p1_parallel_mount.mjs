import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const html = fs.readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const api = fs.readFileSync(path.resolve("api/community.js"), "utf8");

const hydrateLine = html.split(/\r?\n/).find((l) => l.startsWith("async function hydrateCommunity("));
assert.ok(hydrateLine, "Missing hydrateCommunity()");

let passed = 0;

function makeHarness({ membershipLoaded = false, membership = null, membershipResp = null } = {}) {
  const events = [];
  let resolveMembership;
  const membershipPromise = membershipResp
    ? Promise.resolve(membershipResp)
    : new Promise((res) => { resolveMembership = res; });

  const commState = {
    membershipLoaded,
    membership,
    _membershipChecking: false,
    _listenersBound: false,
    bc: null,
  };

  const ctx = vm.createContext({
    location: { hash: "#community" },
    U: { id: "u1" },
    ch: "general",
    commState,
    commRt: { provider: "supabase", connected: false },
    document: {
      hidden: false,
      getElementById: () => ({ querySelector: () => null }),
      addEventListener: () => {},
    },
    window: { addEventListener: () => {} },
    apiFetch: (url) => {
      events.push(`api:${url}`);
      return membershipPromise;
    },
    loadCommunityChannels: () => events.push("loadCommunityChannels"),
    loadChannelMessages: (c) => events.push(`loadChannelMessages:${c}`),
    loadCommunityMembers: () => events.push("loadCommunityMembers"),
    startCommPoll: () => events.push("startCommPoll"),
    stopCommPoll: () => events.push("stopCommPoll"),
    startCommHeartbeat: () => events.push("startCommHeartbeat"),
    stopCommHeartbeat: () => events.push("stopCommHeartbeat"),
    connectCommRealtime: () => events.push("connectCommRealtime"),
    disconnectCommRealtime: () => events.push("disconnectCommRealtime"),
    ensureCommRealtimeHealthy: () => {},
    sendTypingSignal: () => {},
    sendCommHeartbeat: () => {},
    sendCommOfflineBeacon: () => {},
    hydrateLiveRoom: () => events.push("hydrateLiveRoom"),
    pollCommunity: () => events.push("pollCommunity"),
    go: () => events.push("go"),
    setTimeout: () => 1,
  });

  vm.runInContext(hydrateLine, ctx);
  return { ctx, commState, events, resolveMembership };
}

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

// 1. Independent requests start immediately while membership request is still pending
{
  const h = makeHarness();
  await h.ctx.hydrateCommunity();
  assert.ok(h.events.includes("api:/api/community?action=membership"), "membership request must start");
  assert.ok(h.events.includes("loadCommunityChannels"), "channels must not wait for membership");
  assert.ok(h.events.includes("loadChannelMessages:general"), "active channel messages must not wait for membership");
  assert.ok(h.events.includes("loadChannelMessages:announcements"), "announcements must not wait for membership");
  assert.ok(h.events.includes("loadCommunityMembers"), "members must not wait for membership");
  assert.ok(h.events.includes("startCommPoll"), "poll must not wait for membership");
  assert.ok(h.events.includes("startCommHeartbeat"), "heartbeat must not wait for membership");
  assert.ok(h.events.includes("connectCommRealtime"), "realtime connect must not wait for membership");
  assert.equal(h.events.includes("go"), false, "must not redirect while membership is pending");
  h.resolveMembership({ ok: true, status: 200, data: { membership: { status: "active", joined: true } } });
  await flush();
  assert.equal(h.commState.membershipLoaded, true);
  assert.equal(h.commState.membership.joined, true);
  assert.equal(h.commState._membershipChecking, false);
  passed++;
}

// 2. Duplicate hydrateCommunity() while membership is in flight does not issue duplicate membership call
{
  const h = makeHarness();
  await h.ctx.hydrateCommunity();
  await h.ctx.hydrateCommunity();
  const memCalls = h.events.filter((e) => e === "api:/api/community?action=membership").length;
  assert.equal(memCalls, 1, "must not issue duplicate membership requests while checking");
  h.resolveMembership({ ok: true, status: 200, data: { membership: { status: "active", joined: true } } });
  await flush();
  passed++;
}

// 3. Non-joined user stops poll/heartbeat/realtime and redirects to join view when membership resolves
{
  const h = makeHarness({
    membershipResp: { ok: true, status: 200, data: { membership: { status: "none", joined: false } } },
  });
  await h.ctx.hydrateCommunity();
  await flush();
  assert.ok(h.events.includes("stopCommPoll"), "non-joined user must stop poll");
  assert.ok(h.events.includes("stopCommHeartbeat"), "non-joined user must stop heartbeat");
  assert.ok(h.events.includes("disconnectCommRealtime"), "non-joined user must disconnect realtime");
  assert.ok(h.events.includes("go"), "non-joined user must be redirected via go()");
  passed++;
}

// 4. Cached non-joined membership blocks loading immediately without issuing requests
{
  const h = makeHarness({
    membershipLoaded: true,
    membership: { status: "pending", joined: false },
  });
  await h.ctx.hydrateCommunity();
  assert.equal(h.events.includes("loadCommunityChannels"), false, "cached non-joined user must not fetch channels");
  assert.equal(h.events.includes("loadCommunityMembers"), false, "cached non-joined user must not fetch members");
  assert.ok(h.events.includes("stopCommPoll"));
  assert.ok(h.events.includes("stopCommHeartbeat"));
  assert.ok(h.events.includes("disconnectCommRealtime"));
  passed++;
}

// 5. Server-side authorization strictly enforces membership before channels/members/messages
{
  assert.ok(api.includes("if (!membershipExempt && !membership.joined)"), "Server must keep membership gate");
  assert.ok(api.includes('error: "membership_pending"'), "Server must block pending users");
  assert.ok(api.includes('error: "membership_required"'), "Server must block non-joined users");
  assert.ok(api.includes('error: "community_banned"'), "Server must block banned users");
  passed++;
}

console.log(`PASS: test_sidebar_p1_parallel_mount (${passed}/5)`);
