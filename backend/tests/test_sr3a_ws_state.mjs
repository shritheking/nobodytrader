/**
 * Phase SR3A: WebSocket connection-state gating & diagnostic tests
 * - commRt.connected stays FALSE in ws.onopen (until active channel phx_reply ok)
 * - phx_reply ok on typing / non-active channel does NOT mark connected
 * - phx_reply ok on active channel sets connected=true and restarts polling
 * - Transient phx_reply error on active channel sets connected=false, records
 *   lastError, restarts 2s polling fallback, and closes socket for reconnect
 * - ws.onclose records lastCloseCode, resets socketOpen/connected, restarts polling
 * - Diagnostics never log JWT tokens, API keys, or cookies
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync("pipforge_trading_chart_v7.html", "utf8");
const start = html.indexOf("const commRt=");
const end = html.indexOf("const commTabId=", start);
const rtCode = html.slice(start, end).replace(/^const commRt=/, "var commRt=");

function makeHarness({ apiFetchImpl } = {}) {
  const events = { restarts: 0, polls: 0, logs: [], timers: [] };
  let tid = 1;
  const ctx = vm.createContext({
    location: { hash: "#community" },
    U: { id: "u1", handle: "@a", name: "Alice" },
    ch: "general",
    commState: { me: { id: "u1" }, typing: {}, seq: 0, unread: {} },
    commChMeta: () => ({ canWrite: true }),
    document: { hidden: false, getElementById: () => null },
    patchCommTyping: () => {},
    patchCommMessages: () => {},
    patchCommChrome: () => {},
    applyCommMsg: () => false,
    loadCommunityMembers: () => {},
    restartCommPoll: () => { events.restarts += 1; },
    pollCommunity: () => { events.polls += 1; },
    showToast: () => {},
    console: {
      info: (...a) => events.logs.push(JSON.stringify(a)),
      warn: (...a) => events.logs.push(JSON.stringify(a)),
    },
    apiFetch: apiFetchImpl || (async () => ({ ok: true, status: 200, data: { enabled: false, reason: "realtime_not_configured" } })),
    fetch: async () => ({ ok: true }),
    setTimeout: (_fn, ms) => { const id = tid++; events.timers.push(ms); return id; },
    clearTimeout: () => {},
    setInterval: () => tid++,
    clearInterval: () => {},
    WebSocket: function MockWs(url) {
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      this.closed = false;
      this.send = (s) => this.sent.push(JSON.parse(s));
      this.close = () => { this.readyState = 3; this.closed = true; if (this.onclose) this.onclose({ code: 1000 }); };
    },
    Date, Math, JSON, Set, Map, Promise, String, Number, Boolean, Object, Array, encodeURIComponent,
  });
  vm.runInContext(rtCode, ctx);
  return { ctx, events };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const SECRET_JWT = "eyJhbGciOiJIUzI1NiJ9.SUPER_SECRET_TOKEN.sig";
const SECRET_ANON = "sb_publishable_TEST_KEY";

await test("connected stays FALSE on ws.onopen and non-active joins; TRUE only on active channel phx_reply ok", async () => {
  const h = makeHarness();
  h.ctx.connectSupabaseRealtime({
    wsUrl: "wss://mock.supabase.co/realtime/v1/websocket",
    anonKey: SECRET_ANON,
    token: SECRET_JWT,
    expires: Date.now() + 3600000,
    channels: ["general", "setups"],
    typingChannels: ["general"],
  });
  const ws = h.ctx.commRt.supaWs;
  ws.onopen();
  assert.equal(h.ctx.commRt.socketOpen, true);
  assert.equal(h.ctx.commRt.connected, false, "Must NOT set connected=true in ws.onopen");

  // Non-active channel and typing channel joins must NOT mark connected=true
  ws.onmessage({ data: JSON.stringify({ event: "phx_reply", topic: "realtime:nt:comm:setups", payload: { status: "ok" } }) });
  ws.onmessage({ data: JSON.stringify({ event: "phx_reply", topic: "realtime:nt:comm:typing:general", payload: { status: "ok" } }) });
  assert.equal(h.ctx.commRt.connected, false);

  // Active channel join ok -> connected=true, restartCommPoll, pollCommunity
  ws.onmessage({ data: JSON.stringify({ event: "phx_reply", topic: "realtime:nt:comm:general", payload: { status: "ok" } }) });
  assert.equal(h.ctx.commRt.connected, true);
  assert.equal(h.events.restarts, 1);
  assert.equal(h.events.polls, 1);

  const allLogs = h.events.logs.join(" ");
  assert.equal(allLogs.includes(SECRET_JWT), false, "Must never log JWT");
  assert.equal(allLogs.includes(SECRET_ANON), false, "Must never log API key");
});

await test("Transient phx_reply error on active channel clears connected, records reason, restarts polling, reconnects", async () => {
  const h = makeHarness();
  h.ctx.connectSupabaseRealtime({
    wsUrl: "wss://mock.supabase.co/realtime/v1/websocket",
    token: SECRET_JWT,
    expires: Date.now() + 3600000,
    channels: ["general"],
    typingChannels: [],
  });
  const ws = h.ctx.commRt.supaWs;
  ws.onopen();
  ws.onmessage({ data: JSON.stringify({ event: "phx_reply", topic: "realtime:nt:comm:general", payload: { status: "ok" } }) });
  assert.equal(h.ctx.commRt.connected, true);

  const beforeRestarts = h.events.restarts;
  ws.onmessage({
    data: JSON.stringify({
      event: "phx_reply",
      topic: "realtime:nt:comm:general",
      payload: { status: "error", response: { reason: "transient_join_failure" } },
    }),
  });
  assert.equal(h.ctx.commRt.connected, false);
  assert.equal(h.ctx.commRt.lastError, "transient_join_failure");
  assert.equal(ws.closed, true);
  assert.equal(h.ctx.commRt.lastCloseCode, 1000);
  assert.ok(h.events.restarts > beforeRestarts);
  assert.ok(h.events.timers.some((ms) => ms === 1000), "Should schedule reconnect");
});

await test("realtime-token unavailable logs safe diagnostic without secrets", async () => {
  const h = makeHarness();
  await h.ctx.connectCommRealtime();
  assert.equal(h.ctx.commRt.disabled, true);
  assert.equal(h.ctx.commRt.lastError, "realtime_not_configured");
  assert.ok(h.events.logs.some((l) => l.includes("token_unavailable")));
});

await test("Read-only channel typing topic is NOT subscribed; writable channel typing topic IS subscribed", async () => {
  const h = makeHarness();
  h.ctx.connectSupabaseRealtime({
    wsUrl: "wss://mock.supabase.co/realtime/v1/websocket",
    token: SECRET_JWT,
    expires: Date.now() + 3600000,
    channels: ["announcements", "rules", "general"],
    typingChannels: ["general"],
  });
  const ws = h.ctx.commRt.supaWs;
  ws.onopen();
  const joinedTopics = ws.sent.filter((f) => f.event === "phx_join").map((f) => f.topic);
  assert.ok(joinedTopics.includes("realtime:nt:comm:announcements"));
  assert.ok(joinedTopics.includes("realtime:nt:comm:rules"));
  assert.ok(joinedTopics.includes("realtime:nt:comm:general"));
  assert.ok(joinedTopics.includes("realtime:nt:comm:typing:general"));
  assert.equal(joinedTopics.includes("realtime:nt:comm:typing:announcements"), false);
  assert.equal(joinedTopics.includes("realtime:nt:comm:typing:rules"), false);
});

await test("Rejected secondary typing topic does NOT disable or disconnect Realtime; active message channel stays connected", async () => {
  const h = makeHarness();
  h.ctx.connectSupabaseRealtime({
    wsUrl: "wss://mock.supabase.co/realtime/v1/websocket",
    token: SECRET_JWT,
    expires: Date.now() + 3600000,
    channels: ["announcements", "general"],
    typingChannels: ["general"],
  });
  const ws = h.ctx.commRt.supaWs;
  ws.onopen();
  ws.onmessage({ data: JSON.stringify({ event: "phx_reply", topic: "realtime:nt:comm:general", payload: { status: "ok" } }) });
  assert.equal(h.ctx.commRt.connected, true);

  // Permanent auth rejection on secondary typing topic MUST NOT kill the WebSocket
  ws.onmessage({
    data: JSON.stringify({
      event: "phx_reply",
      topic: "realtime:nt:comm:typing:announcements",
      payload: { status: "error", response: { reason: "Unauthorized: You do not have permissions to read from this Channel topic" } },
    }),
  });
  assert.equal(h.ctx.commRt.disabled, false);
  assert.equal(ws.closed, false);
  assert.equal(h.ctx.commRt.connected, true);
  assert.equal(h.ctx.commRt.channels.has("nt:comm:general"), true);

  // Genuine permanent auth rejection on ACTIVE message channel MUST still disable & disconnect
  ws.onmessage({
    data: JSON.stringify({
      event: "phx_reply",
      topic: "realtime:nt:comm:general",
      payload: { status: "error", response: { reason: "Unauthorized: invalid token" } },
    }),
  });
  assert.equal(h.ctx.commRt.disabled, true);
  assert.equal(ws.closed, true);
  assert.equal(h.ctx.commRt.connected, false);
});

console.log(`ALL ${passed} SR3A WEBSOCKET STATE TESTS PASSED`);
