/**
 * Phase SR1 Security Remediation Tests:
 * - JWT renewal before expiry & across multiple joined topics
 * - Renewal failure triggers close/reconnect (and disables on permanent auth error)
 * - Background tab resume triggers immediate refresh when near/past expiry
 * - Duplicate renewal timer prevention & cleanup on disconnect
 * - Typing identity spoofing rejected + Supabase mode posts to authenticated server endpoint
 * - phx_reply status=error / RLS denial disables infinite reconnect loop & notifies safely
 * - SQL migration is strictly subscribe-only (no client INSERT policy)
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync("pipforge_trading_chart_v7.html", "utf8");
const start = html.indexOf("const commRt=");
const end = html.indexOf("const commTabId=", start);
assert.ok(start > 0 && end > start, "Could not locate commRt block in HTML");
const rtCode = html.slice(start, end);

function makeHarness({ apiFetchImpl, onToast } = {}) {
  const timers = [];
  const cleared = [];
  const sentFetch = [];
  let nextTimerId = 1;
  const ctx = vm.createContext({
    location: { hash: "#community" },
    U: { id: "user-A", handle: "@alice", name: "Alice" },
    ch: "general",
    commState: { me: { id: "user-A", handle: "@alice", name: "Alice", muted: false }, typing: {}, seq: 0, unread: {} },
    commChMeta: () => ({ canWrite: true }),
    document: { hidden: false, getElementById: () => null },
    patchCommTyping: () => {},
    patchCommMessages: () => {},
    patchCommChrome: () => {},
    applyCommMsg: () => false,
    loadCommunityMembers: () => {},
    restartCommPoll: () => {},
    pollCommunity: () => {},
    showToast: onToast || (() => {}),
    apiFetch: apiFetchImpl || (async () => ({ ok: true, status: 200, data: { enabled: true, provider: "supabase", token: "tok-new", expires: Date.now() + 3600000 } })),
    fetch: async (url, init) => { sentFetch.push({ url, init }); return { ok: true }; },
    setTimeout: (fn, ms) => { const id = nextTimerId++; timers.push({ id, fn, ms, type: "timeout" }); return id; },
    clearTimeout: (id) => { cleared.push(id); },
    setInterval: (fn, ms) => { const id = nextTimerId++; timers.push({ id, fn, ms, type: "interval" }); return id; },
    clearInterval: (id) => { cleared.push(id); },
    WebSocket: function MockWs(url) {
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      this.closed = false;
      this.send = (s) => this.sent.push(JSON.parse(s));
      this.close = () => { this.readyState = 3; this.closed = true; if (this.onclose) this.onclose(); };
    },
    Date,
    Math,
    JSON,
    Set,
    Map,
    Promise,
    String,
    Number,
    Boolean,
    Object,
    Array,
    encodeURIComponent,
  });
  vm.runInContext(rtCode.replace(/^const commRt=/, "var commRt="), ctx);
  return { ctx, timers, cleared, sentFetch };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

await test("Token renewal sends access_token to ALL joined topics before expiry", async () => {
  const h = makeHarness({
    apiFetchImpl: async () => ({
      ok: true,
      status: 200,
      data: { enabled: true, provider: "supabase", token: "refreshed-jwt", expires: Date.now() + 3600000 },
    }),
  });
  h.ctx.connectSupabaseRealtime({
    wsUrl: "wss://mock.supabase.co/realtime/v1/websocket",
    token: "initial-jwt",
    expires: Date.now() + 3600000,
    channels: ["general", "setups"],
    typingChannels: ["general"],
  });
  const ws = h.ctx.commRt.supaWs;
  ws.onopen();
  // Mark both topics joined
  ws.onmessage({ data: JSON.stringify({ event: "phx_reply", topic: "realtime:nt:comm:general", payload: { status: "ok" } }) });
  ws.onmessage({ data: JSON.stringify({ event: "phx_reply", topic: "realtime:nt:comm:setups", payload: { status: "ok" } }) });

  const ok = await h.ctx.refreshSupaRealtimeToken(ws);
  assert.equal(ok, true);
  const tokenFrames = ws.sent.filter((f) => f.event === "access_token");
  assert.equal(tokenFrames.length, 2);
  assert.equal(tokenFrames[0].payload.access_token, "refreshed-jwt");
  assert.equal(tokenFrames[1].payload.access_token, "refreshed-jwt");
});

await test("Duplicate renewal timers are prevented & cleared on disconnect", async () => {
  const h = makeHarness();
  h.ctx.connectSupabaseRealtime({
    wsUrl: "wss://mock.supabase.co/realtime/v1/websocket",
    token: "jwt-1",
    expires: Date.now() + 3600000,
    channels: ["general"],
    typingChannels: [],
  });
  const ws = h.ctx.commRt.supaWs;
  h.ctx.scheduleSupaTokenRefresh(Date.now() + 300000, ws);
  const firstId = h.ctx.commRt.supaTokenTimer;
  h.ctx.scheduleSupaTokenRefresh(Date.now() + 300000, ws);
  const secondId = h.ctx.commRt.supaTokenTimer;
  assert.ok(h.cleared.includes(firstId));
  assert.notEqual(firstId, secondId);
  h.ctx.disconnectCommRealtime();
  assert.ok(h.cleared.includes(secondId));
  assert.equal(h.ctx.commRt.supaTokenTimer, null);
});

await test("Permanent renewal failure (401/403) disables reconnect loop and shows safe toast", async () => {
  const toasts = [];
  const h = makeHarness({
    onToast: (m) => toasts.push(m),
    apiFetchImpl: async () => ({ ok: false, status: 403, data: { enabled: false, reason: "membership_required" } }),
  });
  h.ctx.connectSupabaseRealtime({
    wsUrl: "wss://mock.supabase.co/realtime/v1/websocket",
    token: "jwt-1",
    expires: Date.now() + 3600000,
    channels: ["general"],
    typingChannels: [],
  });
  const ws = h.ctx.commRt.supaWs;
  const ok = await h.ctx.refreshSupaRealtimeToken(ws);
  assert.equal(ok, false);
  assert.equal(h.ctx.commRt.disabled, true);
  assert.equal(ws.closed, true);
  assert.ok(toasts.length >= 1);
});

await test("Background tab resume triggers immediate refresh when token near expiry", async () => {
  let fetched = 0;
  const h = makeHarness({
    apiFetchImpl: async () => {
      fetched += 1;
      return { ok: true, status: 200, data: { enabled: true, provider: "supabase", token: "jwt-resumed", expires: Date.now() + 3600000 } };
    },
  });
  h.ctx.connectSupabaseRealtime({
    wsUrl: "wss://mock.supabase.co/realtime/v1/websocket",
    token: "jwt-old",
    expires: Date.now() + 30000, // within 120s window
    channels: ["general"],
    typingChannels: [],
  });
  h.ctx.ensureCommRealtimeHealthy();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetched, 1);
});

await test("phx_reply status=error RLS denial stops reconnect loop and notifies user", async () => {
  const toasts = [];
  const h = makeHarness({ onToast: (m) => toasts.push(m) });
  h.ctx.connectSupabaseRealtime({
    wsUrl: "wss://mock.supabase.co/realtime/v1/websocket",
    token: "jwt-1",
    expires: Date.now() + 3600000,
    channels: ["general"],
    typingChannels: [],
  });
  const ws = h.ctx.commRt.supaWs;
  ws.onmessage({
    data: JSON.stringify({
      event: "phx_reply",
      topic: "realtime:nt:comm:general",
      payload: { status: "error", response: { reason: "RLS policy unauthorized" } },
    }),
  });
  assert.equal(h.ctx.commRt.disabled, true);
  assert.equal(ws.closed, true);
  assert.ok(toasts[0].toLowerCase().includes("unauthorized"));
});

await test("Typing in Supabase mode routes via authenticated server endpoint & rejects spoofed/missing userId", async () => {
  const h = makeHarness();
  h.ctx.commRt.provider = "supabase";
  h.ctx.commRt.connected = true;
  h.ctx.sendTypingSignal(true);
  assert.equal(h.sentFetch.length, 1);
  assert.equal(h.sentFetch[0].url, "/api/community?action=typing");
  const body = JSON.parse(h.sentFetch[0].init.body);
  assert.equal("userId" in body, false, "Client must not supply authoritative userId");
  assert.equal("name" in body, false, "Client must not supply authoritative name");

  // Incoming typing event with missing/non-string userId must be ignored
  h.ctx.handleCommRtEvent({ type: "typing", channel: "general", userId: "", name: "Spoofer", typing: true });
  h.ctx.handleCommRtEvent({ type: "typing", channel: "general", userId: 123, name: "Spoofer", typing: true });
  assert.deepEqual(h.ctx.commState.typing, {});
});

await test("SQL migration is strictly subscribe-only (no client INSERT policy)", async () => {
  const sql = readFileSync("supabase/migrations/20261229000004_phase_sr1_realtime_broadcast.sql", "utf8");
  const clean = sql.replace(/--.*$/gm, "");
  assert.equal(/create policy[\s\S]*for insert/i.test(clean), false);
  assert.match(clean, /for select\s+to authenticated/i);
  assert.match(clean, /nt_channels/);
});

console.log(`ALL ${passed} SR1 SECURITY REMEDIATION TESTS PASSED`);
