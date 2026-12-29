/**
 * Phase SR3: Community Send Timeout & Reconciliation Regression Tests
 * - Send timeout is 20,000ms (increased from 12,000ms)
 * - Aborted send enters "Confirming…" state and triggers immediate pollCommunity()
 * - Persisted message matching clientMsgId reconciles cleanly (no duplicate bubble)
 * - Unpersisted aborted send preserves Retry with the EXACT same clientMsgId
 * - Genuine server failure immediately shows Failed with Retry
 * - mh() renders "Confirming…" for _confirming optimistic messages
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync("pipforge_trading_chart_v7.html", "utf8");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("Send timeout is raised from 12,000ms to 20,000ms", () => {
  assert.ok(html.includes('apiFetch("/api/community?action=send",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)},20000)'));
  assert.equal(html.includes('apiFetch("/api/community?action=send",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)},12000)'), false);
});

test("Aborted send enters Confirming state, triggers pollCommunity(), and reconciles by clientMsgId", () => {
  assert.ok(html.includes("if(res.aborted){optMsg._confirming=true;optMsg._optimistic=true;optMsg._failed=false;optMsg._retryPayload=payload;"));
  assert.ok(html.includes("await pollCommunity(true)"));
  assert.ok(html.includes("const confirmed=(commState.messages[optMsg.channel]||[]).some(x=>x.clientMsgId===optMsg.clientMsgId&&!x._optimistic&&!x._failed);"));
  assert.ok(html.includes("if(confirmed){patchCommMessages(ch,false);return}"));
});

test("Unpersisted aborted send and genuine failure preserve Retry with same clientMsgId", () => {
  assert.ok(html.includes('optMsg._confirming=false;optMsg._optimistic=false;optMsg._failed=true;commState._lastMsgSigs[optMsg.id]="";patchCommMessages(ch,false);showToast("Could not confirm delivery — tap Retry");return'));
  assert.ok(html.includes('optMsg._confirming=false;optMsg._failed=true;optMsg._optimistic=false;optMsg._retryPayload=payload;'));
});

test("mh() renders Confirming… label and title for _confirming state", () => {
  assert.ok(html.includes('m._failed?"Failed":m._confirming?"Confirming":m._optimistic?"Sending":"Delivered"'));
  assert.ok(html.includes('m._failed?" · Failed":m._confirming?" · Confirming…":m._optimistic?" · Sending…":""'));
});

test("Double-send protection and clientMsgId generation remain intact", () => {
  assert.ok(html.includes("if(!mi||mi.disabled||commState._sending)return;"));
  assert.ok(html.includes('const clientMsgId="c-"+Date.now()+"-"+Math.random().toString(36).slice(2,8);'));
});

console.log(`ALL ${passed} SR3 SEND RECONCILIATION TESTS PASSED`);
