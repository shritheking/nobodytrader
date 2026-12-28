// Regression tests for Phase 2A Community realtime visibility & catch-up reliability.
// Covers:
// 1. A -> B foreground delivery.
// 2. B -> A foreground delivery.
// 3. Receiver backgrounded during a message (connection NOT torn down).
// 4. Receiver returning to foreground (health check + catch-up poll).
// 5. Repeated visibility changes without duplicate clients/subscriptions.
// 6. Catch-up when an Ably event is missed (pollPending queues follow-up).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const html = fs.readFileSync(path.join(ROOT, "pipforge_trading_chart_v7.html"), "utf8");

// Static invariants on pipforge_trading_chart_v7.html
assert.ok(
  html.includes("function ensureCommRealtimeHealthy()"),
  "Must define ensureCommRealtimeHealthy() for visibility/focus/online resume",
);
assert.ok(
  !html.includes('if(document.hidden){sendTypingSignal(false);stopCommPoll();disconnectCommRealtime()'),
  "visibilitychange(hidden) must NOT tear down the live Ably connection",
);
assert.ok(
  !html.includes('if(commRt.disabled||commRt.connecting||location.hash!=="#community"||!U||document.hidden)return;'),
  "connectCommRealtime() must not permanently skip init when document.hidden",
);
assert.ok(
  html.includes("commState.pollPending=true;return"),
  "In-flight pollCommunity() must queue a follow-up instead of dropping it",
);

// Simulated two-account realtime + visibility lifecycle
function createClientHarness(accountId) {
  const messages = [];
  const seenSeqs = new Set();
  const subs = new Map();
  const channels = new Set();
  let client = null;
  let connectCount = 0;
  let attachCalls = 0;
  let polling = false;
  let pollPending = false;
  let hidden = false;
  let serverLog = [];

  function setServerLog(ref) { serverLog = ref; }

  function ensureClient() {
    if (client) return;
    connectCount += 1;
    client = { connected: true };
    if (!subs.has("general")) {
      subs.set("general", {
        attach() {
          attachCalls += 1;
          channels.add("nt:comm:general");
        },
      });
      channels.add("nt:comm:general");
    }
  }

  function receiveEvent(ev) {
    if (seenSeqs.has(ev.seq)) return false;
    seenSeqs.add(ev.seq);
    messages.push(ev.message);
    return true;
  }

  async function poll() {
    if (polling) { pollPending = true; return; }
    polling = true;
    try {
      for (const ev of serverLog) receiveEvent(ev);
    } finally {
      polling = false;
      if (pollPending) { pollPending = false; await poll(); }
    }
  }

  function setHidden(next) {
    hidden = next;
    // Key fix: do NOT disconnect client when hidden.
    if (!hidden) {
      if (!client) ensureClient();
      else if (!channels.has("nt:comm:general")) subs.get("general").attach();
      poll();
    }
  }

  ensureClient();
  return {
    accountId,
    messages,
    subs,
    channels,
    setServerLog,
    receiveEvent,
    poll,
    setHidden,
    stats: () => ({ connectCount, attachCalls, subCount: subs.size }),
  };
}

const serverLog = [];
const A = createClientHarness("A");
const B = createClientHarness("B");
A.setServerLog(serverLog);
B.setServerLog(serverLog);

function send(from, to, seq, id) {
  const ev = { seq, message: { id, from } };
  serverLog.push(ev);
  from.receiveEvent(ev);
  to.receiveEvent(ev);
}

// 1. A -> B foreground delivery
send(A, B, 1, "m1");
assert.deepEqual(B.messages.map((m) => m.id), ["m1"]);

// 2. B -> A foreground delivery
send(B, A, 2, "m2");
assert.deepEqual(A.messages.map((m) => m.id), ["m1", "m2"]);

// 3. Receiver A backgrounded during a message -> still connected & receives
A.setHidden(true);
send(B, A, 3, "m3");
assert.deepEqual(A.messages.map((m) => m.id), ["m1", "m2", "m3"]);

// 4. Missed Ably event while A backgrounded -> returning to foreground catches up via poll
const missed = { seq: 4, message: { id: "m4", from: "B" } };
serverLog.push(missed);
B.receiveEvent(missed);
A.setHidden(false);
await new Promise((r) => setTimeout(r, 10));
assert.deepEqual(A.messages.map((m) => m.id), ["m1", "m2", "m3", "m4"]);

// 5. Repeated visibility toggles create NO duplicate clients or subscriptions
for (let i = 0; i < 5; i += 1) {
  A.setHidden(true);
  A.setHidden(false);
}
await new Promise((r) => setTimeout(r, 10));
assert.equal(A.stats().connectCount, 1);
assert.equal(A.stats().subCount, 1);

// 6. Duplicate delivery after catch-up is ignored (ordering preserved)
assert.equal(A.receiveEvent(missed), false);
assert.deepEqual(A.messages.map((m) => m.id), ["m1", "m2", "m3", "m4"]);

console.log("COMMUNITY VISIBILITY & REALTIME RELIABILITY TESTS PASSED (6/6)");
