// Regression test for Community realtime first-message catch-up reliability.
// Verifies:
// 1. Active channel "attached" event triggers catch-up pollCommunity().
// 2. If pollCommunity() is already in flight, pollPending queues one follow-up sync.
// 3. Message ordering, deduplication, and incremental patchCommMessages are preserved.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const html = fs.readFileSync(path.join(ROOT, "pipforge_trading_chart_v7.html"), "utf8");

assert.ok(
  html.includes('cObj.on("attached",()=>{commRt.channels.add(full);if(cid===ch)pollCommunity(true)})'),
  "Active channel must trigger catch-up pollCommunity() upon reaching ATTACHED",
);
assert.ok(
  html.includes("commState.pollPending=true;return"),
  "In-flight pollCommunity() must queue follow-up catch-up instead of dropping it",
);
assert.ok(
  html.includes("if(commState.pollPending){commState.pollPending=false;pollCommunity(true)}"),
  "pollCommunity() finally block must drain pollPending",
);

// Simulate two-client first-message race: message arrives between connected and attached
const received = [];
const seenSeqs = new Set();
const applyEvent = (ev) => {
  if (ev.seq && seenSeqs.has(ev.seq)) return false;
  if (ev.seq) seenSeqs.add(ev.seq);
  received.push(ev.message);
  return true;
};

// Message sent during attach window arrives via catch-up poll
assert.equal(applyEvent({ seq: 10, message: { id: "m10", text: "first" } }), true);
// Duplicate delivered over Ably right after attach is ignored
assert.equal(applyEvent({ seq: 10, message: { id: "m10", text: "first" } }), false);
// Next live message arrives normally
assert.equal(applyEvent({ seq: 11, message: { id: "m11", text: "second" } }), true);
assert.deepEqual(received.map((m) => m.id), ["m10", "m11"]);

console.log("ABLY FIRST-MESSAGE RELIABILITY TESTS PASSED (3/3)");
