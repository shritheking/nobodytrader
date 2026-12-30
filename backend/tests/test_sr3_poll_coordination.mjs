import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const htmlPath = path.resolve("pipforge_trading_chart_v7.html");
const html = fs.readFileSync(htmlPath, "utf8");

function extractLine(prefix) {
  const line = html.split(/\r?\n/).find((l) => l.startsWith(prefix));
  assert.ok(line, `Missing line starting with: ${prefix}`);
  return line;
}

const pollLine = extractLine("async function pollCommunity(");
const startPollLine = extractLine("function startCommPoll()");
const stopPollLine = extractLine("function stopCommPoll()");
const restartPollLine = extractLine("function restartCommPoll()");
const sendLine = extractLine('if($("ms")){const msEl=$("ms");');
const supaLine = extractLine("function connectSupabaseRealtime(");
const hydrateLine = extractLine("async function hydrateCommunity(");

// Static wiring checks
assert.ok(sendLine.includes("await pollCommunity(true)"), "Aborted send must force immediate reconciliation poll");
assert.ok(supaLine.includes("restartCommPoll();pollCommunity(true)"), "join_ok must force immediate catch-up poll");
assert.ok(startPollLine.includes("const ms=commRt.connected?45000:2000;"), "Polling intervals must remain 45s connected / 2s disconnected");
assert.ok(startPollLine.includes("pollCommunity(true)},ms)"), "Interval ticks must bypass focus/visibility cooldown so 2s fallback stays 2s");
assert.ok(
  hydrateLine.includes('!(commRt.provider==="supabase"&&commRt.connected))pollCommunity()'),
  "BroadcastChannel must skip polling when Supabase Realtime is connected"
);
assert.ok(
  hydrateLine.includes('window.addEventListener("online",()=>{if(location.hash==="#community"&&!document.hidden){sendCommHeartbeat("online",true);pollCommunity(true);'),
  "online event must force immediate catch-up poll"
);

// Runtime behavior tests in isolated VM
function makeHarness() {
  let now = 100000;
  const pollCalls = [];
  const intervals = [];
  let nextTimerId = 1;
  const listeners = { visibilitychange: [], focus: [], online: [] };
  let bcHandler = null;

  const commState = {
    polling: false,
    pollPending: false,
    _lastPollAt: 0,
    _pollCount: 0,
    seq: 87,
    pollTimer: null,
    membershipLoaded: true,
    membership: { joined: true, status: "active" },
    bc: null,
    _listenersBound: false,
  };
  const commRt = { provider: "supabase", connected: true, disabled: false };

  const ctx = vm.createContext({
    Date: { now: () => now },
    location: { hash: "#community" },
    document: {
      hidden: false,
      getElementById: () => ({ querySelector: () => null }),
      addEventListener: (ev, fn) => { (listeners[ev] ||= []).push(fn); },
    },
    window: {
      addEventListener: (ev, fn) => { (listeners[ev] ||= []).push(fn); },
    },
    BroadcastChannel: class {
      constructor() { this.onmessage = null; }
      set onmessage(fn) { bcHandler = fn; }
      get onmessage() { return bcHandler; }
    },
    U: { id: "u1" },
    ch: "general",
    commState,
    commRt,
    apiFetch: async (url) => {
      pollCalls.push({ url, at: now });
      return { ok: true, status: 200, data: { ok: true, seq: 87, unchanged: true, events: [] } };
    },
    patchCommMembers: () => {},
    patchCommTyping: () => {},
    patchCommMessages: () => {},
    patchCommChrome: () => {},
    applyCommMsg: () => false,
    loadChannelMessages: async () => {},
    loadCommunityChannels: async () => {},
    loadCommunityMembers: async () => {},
    sendTypingSignal: () => {},
    sendCommHeartbeat: () => {},
    sendCommOfflineBeacon: () => {},
    startCommHeartbeat: () => {},
    stopCommHeartbeat: () => {},
    connectCommRealtime: () => {},
    disconnectCommRealtime: () => {},
    ensureCommRealtimeHealthy: () => {},
    setInterval: (fn, ms) => {
      const id = nextTimerId++;
      intervals.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearInterval: (id) => {
      const entry = intervals.find((x) => x.id === id);
      if (entry) entry.cleared = true;
    },
    setTimeout: () => 1,
  });

  vm.runInContext(`${pollLine}\n${startPollLine}\n${stopPollLine}\n${restartPollLine}\n${hydrateLine}`, ctx);
  return {
    ctx,
    commState,
    commRt,
    pollCalls,
    intervals,
    listeners,
    getBc: () => bcHandler,
    advance: (ms) => { now += ms; },
  };
}

let passed = 0;

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

// 1. Repeated focus & visibility events within 4s cooldown do not generate repeated polls
{
  const h = makeHarness();
  await h.ctx.hydrateCommunity();
  for (const fn of h.listeners.focus) fn();
  await flush();
  assert.equal(h.pollCalls.length, 1, "First focus should trigger 1 poll");

  h.advance(1000);
  for (const fn of h.listeners.focus) fn();
  for (const fn of h.listeners.visibilitychange) fn();
  await flush();
  assert.equal(h.pollCalls.length, 1, "Repeated focus/visibility within 4s cooldown must not poll");

  h.advance(3100);
  for (const fn of h.listeners.focus) fn();
  await flush();
  assert.equal(h.pollCalls.length, 2, "Focus after 4s cooldown should poll again");
  passed++;
}

// 2. BroadcastChannel skipped when Supabase Realtime is connected, active when disconnected
{
  const h = makeHarness();
  await h.ctx.hydrateCommunity();
  h.commRt.provider = "supabase";
  h.commRt.connected = true;
  h.getBc()({ data: { type: "sync", channel: "general" } });
  await flush();
  assert.equal(h.pollCalls.length, 0, "BroadcastChannel must not poll when Supabase Realtime is connected");

  h.commRt.connected = false;
  h.getBc()({ data: { type: "sync", channel: "general" } });
  await flush();
  assert.equal(h.pollCalls.length, 1, "BroadcastChannel must still poll when Realtime is disconnected");
  passed++;
}

// 3. Forced catch-up bypasses cooldown (join_ok, aborted send, online)
{
  const h = makeHarness();
  await h.ctx.hydrateCommunity();
  for (const fn of h.listeners.focus) fn();
  await flush();
  assert.equal(h.pollCalls.length, 1);

  h.advance(100);
  await h.ctx.pollCommunity(true);
  await flush();
  assert.equal(h.pollCalls.length, 2, "Forced poll (join_ok / aborted send) must bypass cooldown");

  h.advance(100);
  for (const fn of h.listeners.online) fn();
  await flush();
  assert.equal(h.pollCalls.length, 3, "online event must bypass cooldown");
  passed++;
}

// 4. Disconnected fallback remains 2s and connected catch-up remains 45s (interval ticks bypass cooldown)
{
  const h = makeHarness();
  h.commRt.connected = false;
  h.ctx.restartCommPoll();
  const discTimer = h.intervals.find((t) => !t.cleared);
  assert.equal(discTimer.ms, 2000, "Disconnected fallback timer must be 2000ms");

  discTimer.fn();
  await flush();
  assert.equal(h.pollCalls.length, 1);
  h.advance(2000);
  discTimer.fn();
  await flush();
  assert.equal(h.pollCalls.length, 2, "2000ms fallback tick must not be throttled by 4000ms focus cooldown");

  h.commRt.connected = true;
  h.ctx.restartCommPoll();
  const connTimer = h.intervals.find((t) => !t.cleared);
  assert.equal(connTimer.ms, 45000, "Connected catch-up timer must be 45000ms");
  passed++;
}

console.log(`PASS: test_sr3_poll_coordination (${passed}/4)`);
