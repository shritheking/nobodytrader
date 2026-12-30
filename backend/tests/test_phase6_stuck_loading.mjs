import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const html = fs.readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const innerLine = html.split(/\r?\n/).find((l) => l.startsWith("const commMsInnerHtml=")).replace(/^const /, "var ");
const patchLine = html.split(/\r?\n/).find((l) => l.startsWith("function patchCommMessages("));
const loadLine = html.split(/\r?\n/).find((l) => l.startsWith("async function loadChannelMessages("));
const prefetchLine = html.split(/\r?\n/).find((l) => l.startsWith("function prefetchReadableChannels("));

let passed = 0;

function makeDomHarness({ channelsLoaded = true, signalsCanRead = false, responder }) {
  const msEl = {
    _html: "",
    get innerHTML() { return this._html; },
    set innerHTML(v) {
      this._html = v;
      this.firstElementChild = v && !v.includes("data-mid=") ? { dataset: {}, id: "" } : null;
    },
    scrollHeight: 100,
    scrollTop: 100,
    clientHeight: 100,
    firstElementChild: null,
    lastElementChild: { dataset: {} },
    insertAdjacentHTML(_pos, h) { this._html += h; },
    querySelectorAll: () => [],
  };
  const calls = [];
  const commState = {
    channelsLoaded,
    membershipLoaded: true,
    membership: { joined: true, status: "active" },
    loadingChannels: {},
    loadedChannels: {},
    deniedChannels: {},
    _channelPromises: {},
    messages: {},
    hasMore: {},
    unread: {},
    hasNewAnnouncement: false,
    unreadMentions: 0,
    mentions: [],
    seq: 1,
    error: "",
    loaded: false,
  };
  const ctx = vm.createContext({
    location: { hash: "#community" },
    document: { hidden: false, getElementById: (id) => (id === "ms" ? msEl : null) },
    U: { id: "u1" },
    ch: "general",
    commState,
    commChMeta: (id) => ({ canRead: id === "signals" ? signalsCanRead : true }),
    readCommRoCache: () => null,
    writeCommRoCache: () => {},
    mergeCommMsgs: (a, b) => b,
    applyCommMsg: () => true,
    patchCommChrome: () => {},
    mh: (m) => `<div data-mid="${m.id}">${m.text}</div>`,
    apiFetch: (url) => {
      const match = url.match(/channel=([^&]+)/);
      const cid = match ? decodeURIComponent(match[1]) : "";
      calls.push(cid);
      return responder(cid, calls.length);
    },
  });
  vm.runInContext(`${innerLine}\n${patchLine}\n${loadLine}\n${prefetchLine}`, ctx);
  return { ctx, commState, msEl, calls };
}

// 1. EXACT BUG REPRO: Empty Setups channel MUST transition Loading messages… → No messages in this channel yet. automatically
{
  const h = makeDomHarness({
    responder: () => Promise.resolve({ ok: true, status: 200, data: { ok: true, seq: 10, messages: [], hasMore: false } }),
  });
  h.ctx.ch = "setups";
  const p = h.ctx.loadChannelMessages("setups", false);
  assert.ok(h.msEl.innerHTML.includes("Loading messages…"), "Must show Loading messages… while pending");
  await p;
  assert.equal(h.commState.loadingChannels.setups, false);
  assert.equal(h.commState.loadedChannels.setups, true);
  assert.ok(h.msEl.innerHTML.includes("No messages in this channel yet."), "Must immediately replace Loading… with No messages without another click");
  assert.equal(h.msEl.innerHTML.includes("Loading messages…"), false);
  passed++;
}

// 2. Psychology with messages renders immediately when resolved
{
  const h = makeDomHarness({
    responder: () => Promise.resolve({
      ok: true,
      status: 200,
      data: { ok: true, seq: 11, messages: [{ id: "m-psy-1", channel: "psychology", text: "Stay disciplined", createdAt: "2026-12-30T05:00:00Z" }], hasMore: false },
    }),
  });
  h.ctx.ch = "psychology";
  await h.ctx.loadChannelMessages("psychology", false);
  assert.ok(h.msEl.innerHTML.includes("Stay disciplined"), "Psychology messages must render immediately");
  assert.equal(h.msEl.innerHTML.includes("Loading messages…"), false);
  passed++;
}

// 3. Unauthorized Signals 403 shows NO Loading messages… and NO No messages…
{
  const h = makeDomHarness({
    channelsLoaded: false,
    signalsCanRead: false,
    responder: () => Promise.resolve({ ok: false, status: 403, message: "You do not have access to this channel." }),
  });
  h.ctx.ch = "signals";
  await h.ctx.loadChannelMessages("signals", false);
  assert.equal(h.commState.loadingChannels.signals, false);
  assert.equal(h.commState.deniedChannels.signals, true);
  assert.equal(h.commState.loadedChannels.signals, undefined);
  assert.equal(h.commState.error, "You do not have access to this channel.");
  assert.equal(h.msEl.innerHTML, "", "Denied Signals message area must be empty (no Loading… or No messages…)");
  passed++;
}

// 4. Network error clears Loading messages…, sets error, and does NOT falsely say No messages…
{
  let attempt = 0;
  const h = makeDomHarness({
    responder: () => {
      attempt += 1;
      if (attempt === 1) return Promise.resolve({ ok: false, status: 502, message: "Server unavailable" });
      return Promise.resolve({ ok: true, status: 200, data: { ok: true, seq: 12, messages: [], hasMore: false } });
    },
  });
  h.ctx.ch = "rules";
  await h.ctx.loadChannelMessages("rules", false);
  assert.equal(h.commState.loadingChannels.rules, false);
  assert.equal(h.commState.loadedChannels.rules, undefined);
  assert.equal(h.commState.error, "Server unavailable");
  assert.equal(h.msEl.innerHTML, "", "Error state must not show Loading… or No messages…");

  await h.ctx.loadChannelMessages("rules", false);
  assert.equal(h.commState.error, "");
  assert.ok(h.msEl.innerHTML.includes("No messages in this channel yet."), "Retry success must render immediately");
  passed++;
}

// 5. Out-of-order resolution when switching channels never overwrites active channel UI
{
  let resolveSetups;
  const h = makeDomHarness({
    responder: (cid) => {
      if (cid === "setups") return new Promise((r) => { resolveSetups = r; });
      return Promise.resolve({ ok: true, status: 200, data: { ok: true, seq: 13, messages: [{ id: "m-psy", channel: "psychology", text: "PSY", createdAt: "2026-12-30T05:00:00Z" }], hasMore: false } });
    },
  });
  h.ctx.ch = "setups";
  const pSetups = h.ctx.loadChannelMessages("setups", false);
  h.ctx.ch = "psychology";
  await h.ctx.loadChannelMessages("psychology", false);
  resolveSetups({ ok: true, status: 200, data: { ok: true, seq: 14, messages: [{ id: "m-set", channel: "setups", text: "SET", createdAt: "2026-12-30T05:00:00Z" }], hasMore: false } });
  await pSetups;
  assert.ok(h.msEl.innerHTML.includes("PSY"), "Active channel content must remain visible");
  assert.equal(h.msEl.innerHTML.includes("SET"), false, "Late response for previous channel must not overwrite active UI");
  passed++;
}

console.log(`PASS: test_phase6_stuck_loading (${passed}/5)`);
