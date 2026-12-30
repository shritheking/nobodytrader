/**
 * Phase SR3: Typing & Heartbeat Concurrency Regression Tests
 * - Rapid typing produces at most 1 in-flight HTTP typing request
 * - 3,000ms AbortController timeout aborts hung requests & resets in-flight state
 * - In-flight state resets reliably after success, failure, and abort
 * - typing=false transition during pending typing=true is reconciled (not lost)
 * - No unnecessary typing=false request when typing=true was never registered
 * - Heartbeat requests cannot overlap
 * - Existing Ably direct publish path remains untouched
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync("pipforge_trading_chart_v7.html", "utf8");
const start = html.indexOf("const commRt=");
const end = html.indexOf("function startCommHeartbeat(", start);
assert.ok(start > 0 && end > start, "Could not locate commRt/typing/heartbeat block");
const code = html.slice(start, end)
  .replace(/^const commRt=/, "var commRt=")
  .replace("let commTypingLastSent=", "var commTypingLastSent=");

function makeHarness({ fetchImpl, apiFetchImpl } = {}) {
  const timeouts = [];
  const ctx = vm.createContext({
    location: { hash: "#community" },
    U: { id: "u1", handle: "@a", name: "Alice" },
    ch: "general",
    sessionStorage: { getItem: () => "tab-1", setItem: () => {} },
    commState: { me: { id: "u1", handle: "@a", name: "Alice", muted: false }, typing: {}, seq: 0, unread: {}, hbInFlight: false },
    commChMeta: () => ({ canWrite: true }),
    document: { hidden: false, getElementById: () => null },
    patchCommTyping: () => {},
    patchCommMessages: () => {},
    patchCommChrome: () => {},
    patchCommMembers: () => {},
    applyCommMsg: () => false,
    loadCommunityMembers: () => {},
    restartCommPoll: () => {},
    pollCommunity: () => {},
    showToast: () => {},
    fetch: fetchImpl || (async () => ({ ok: true })),
    apiFetch: apiFetchImpl || (async () => ({ ok: true, data: {} })),
    AbortController,
    setTimeout: (fn, ms) => { const entry = { fn, ms, cleared: false }; timeouts.push(entry); return entry; },
    clearTimeout: (e) => { if (e && typeof e === "object") e.cleared = true; },
    setInterval: () => 1,
    clearInterval: () => {},
    Date, Math, JSON, Set, Map, Promise, String, Number, Boolean, Object, Array, Blob: class {},
  });
  vm.runInContext(code, ctx);
  return { ctx, timeouts };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

await test("Rapid typing produces max 1 in-flight request & reconciles pending typing=false", async () => {
  const requests = [];
  let resolveFirst;
  const h = makeHarness({
    fetchImpl: (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      if (requests.length === 1) {
        return new Promise((resolve) => { resolveFirst = () => resolve({ ok: true }); });
      }
      return Promise.resolve({ ok: true });
    },
  });
  h.ctx.commRt.provider = "supabase";
  h.ctx.sendTypingSignal(true);
  // While first typing=true is pending, simulate stop typing -> must queue, NOT overlap
  h.ctx.sendTypingSignal(false);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].typing, true);
  assert.equal(h.ctx.commTypingInFlight, true);

  resolveFirst();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(requests.length, 2, "Pending typing=false must reconcile after typing=true finishes");
  assert.equal(requests[1].typing, false);
  assert.equal(h.ctx.commTypingInFlight, false);
  assert.equal(h.ctx.commTypingActive, false);
});

await test("No unnecessary typing=false sent if typing=true was never registered", async () => {
  const requests = [];
  const h = makeHarness({
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return { ok: false };
    },
  });
  h.ctx.commRt.provider = "supabase";
  h.ctx.sendTypingSignal(false);
  assert.equal(requests.length, 0);

  // Failed typing=true must reset in-flight and NOT mark commTypingActive
  await h.ctx.sendHttpTyping("general", true);
  assert.equal(h.ctx.commTypingInFlight, false);
  assert.equal(h.ctx.commTypingActive, false);

  await h.ctx.sendHttpTyping("general", false);
  assert.equal(requests.length, 1, "Must not send typing=false after failed typing=true");
});

await test("Hung typing request aborts after 3,000ms and resets in-flight state", async () => {
  let aborted = false;
  const h = makeHarness({
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("AbortError"));
      });
    }),
  });
  const p = h.ctx.sendHttpTyping("general", true);
  const abortTimer = h.timeouts.find((t) => t.ms === 3000);
  assert.ok(abortTimer, "Expected 3,000ms AbortController timeout");
  abortTimer.fn();
  await p;
  assert.equal(aborted, true);
  assert.equal(h.ctx.commTypingInFlight, false);
});

await test("Heartbeat requests cannot overlap and reset hbInFlight on completion", async () => {
  let calls = 0;
  let resolveHb;
  const h = makeHarness({
    apiFetchImpl: () => {
      calls += 1;
      return new Promise((resolve) => { resolveHb = () => resolve({ ok: true, data: {} }); });
    },
  });
  const p1 = h.ctx.sendCommHeartbeat("online", false);
  const p2 = h.ctx.sendCommHeartbeat("online", true);
  assert.equal(calls, 1, "Second heartbeat must be skipped while first is in flight");
  resolveHb();
  await Promise.all([p1, p2]);
  assert.equal(h.ctx.commState.hbInFlight, false);
});

await test("Ably direct typing publish path remains untouched", async () => {
  let published = 0;
  let httpCalls = 0;
  const h = makeHarness({ fetchImpl: async () => { httpCalls += 1; return { ok: true }; } });
  h.ctx.commRt.provider = "ably";
  h.ctx.commRt.connected = true;
  h.ctx.commRt.typingChannels = new Set(["general"]);
  h.ctx.commRt.typingSubs = new Map([["general", { publish: async () => { published += 1; } }]]);
  h.ctx.sendTypingSignal(true);
  assert.equal(published, 1);
  assert.equal(httpCalls, 0);
});

console.log(`ALL ${passed} SR3 TYPING CONCURRENCY TESTS PASSED`);
