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
import vm from "node:vm";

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

test("patchCommMessages re-renders bubble when _confirming toggles Sending… → Confirming… → Failed / Delivered", () => {
  assert.ok(html.includes("${m._optimistic?1:0}|${m._confirming?1:0}|${m._failed?1:0}|"));
  const patchLine = html.split(/\r?\n/).find((l) => l.startsWith("function patchCommMessages("));
  assert.ok(patchLine, "patchCommMessages line missing");

  let rendered = [];
  const makeEl = (htmlStr) => {
    const el = {
      dataset: { mid: "c-1", sig: "" },
      html: htmlStr,
      replaceWith(next) {
        rendered = [next];
        el.replaced = true;
      },
      querySelectorAll: () => [],
    };
    return el;
  };
  const msEl = {
    scrollHeight: 100,
    scrollTop: 100,
    clientHeight: 100,
    firstElementChild: null,
    get lastElementChild() { return rendered[rendered.length - 1]; },
    insertAdjacentHTML(_pos, h) {
      const el = makeEl(h);
      rendered.push(el);
      msEl.firstElementChild = rendered[0];
    },
    querySelectorAll(sel) {
      if (sel === "[data-mid]") return rendered.slice();
      return [];
    },
  };

  const optMsg = {
    id: "c-1",
    clientMsgId: "c-1",
    channel: "general",
    userId: "u1",
    createdAt: "2026-12-30T05:00:00.000Z",
    seq: 91.5,
    _optimistic: true,
    _confirming: false,
    _failed: false,
  };
  const commState = {
    messages: { general: [optMsg] },
    hasMore: { general: false },
    reactOpenId: "",
  };
  const ctx = vm.createContext({
    ch: "general",
    commState,
    document: {
      getElementById: (id) => (id === "ms" ? msEl : null),
      createElement: () => ({
        _html: "",
        set innerHTML(v) { this._html = v; },
        get firstElementChild() { return makeEl(this._html); },
      }),
    },
    commMsInnerHtml: () => "",
    mh: (m) => (m._failed ? " · Failed" : m._confirming ? " · Confirming…" : m._optimistic ? " · Sending…" : "Delivered"),
  });
  vm.runInContext(patchLine, ctx);

  // 1. Initial optimistic render: Sending…
  ctx.patchCommMessages("general", true);
  assert.equal(rendered[0].html, " · Sending…");

  // 2. Flip _confirming = true (keeping _optimistic = true, _failed = false): must replace element with Confirming…
  const firstEl = rendered[0];
  optMsg._confirming = true;
  ctx.patchCommMessages("general", false);
  assert.equal(firstEl.replaced, true, "DOM node must be replaced when _confirming changes");
  assert.equal(rendered[0].html, " · Confirming…");

  // 3. Flip to Failed: must replace element with Failed
  const secondEl = rendered[0];
  optMsg._confirming = false;
  optMsg._optimistic = false;
  optMsg._failed = true;
  ctx.patchCommMessages("general", false);
  assert.equal(secondEl.replaced, true, "DOM node must be replaced when transitioning to Failed");
  assert.equal(rendered[0].html, " · Failed");

  // 4. Flip to persisted Delivered: must replace element with Delivered
  const thirdEl = rendered[0];
  optMsg._failed = false;
  optMsg.seq = 92;
  ctx.patchCommMessages("general", false);
  assert.equal(thirdEl.replaced, true, "DOM node must be replaced when transitioning to Delivered");
  assert.equal(rendered[0].html, "Delivered");
});

console.log(`ALL ${passed} SR3 SEND RECONCILIATION TESTS PASSED`);
