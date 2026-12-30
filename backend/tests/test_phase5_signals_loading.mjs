import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const html = fs.readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const loadLine = html.split(/\r?\n/).find((l) => l.startsWith("async function loadChannelMessages("));
const innerLine = html.split(/\r?\n/).find((l) => l.startsWith("const commMsInnerHtml="));
const prefetchLine = html.split(/\r?\n/).find((l) => l.startsWith("function prefetchReadableChannels("));
assert.ok(loadLine && innerLine && prefetchLine);

let passed = 0;

function makeHarness({ channelsLoaded = true, signalsCanRead = false, responder = null } = {}) {
  const calls = [];
  const msgPatches = [];
  const chromePatches = [];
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
    document: { hidden: false },
    U: { id: "u1" },
    ch: "general",
    commState,
    commChMeta: (id) => ({ canRead: id === "signals" ? signalsCanRead : true }),
    readCommRoCache: () => null,
    writeCommRoCache: () => {},
    mergeCommMsgs: (a, b) => b,
    applyCommMsg: () => true,
    patchCommMessages: (cid) => msgPatches.push(cid),
    patchCommChrome: () => chromePatches.push(commState.error),
    mh: (m) => `<div>${m.text || m.id}</div>`,
    apiFetch: (url) => {
      const match = url.match(/channel=([^&]+)/);
      const cid = match ? decodeURIComponent(match[1]) : "";
      calls.push(cid);
      if (responder) return responder(cid, calls.length);
      return Promise.resolve({
        ok: true,
        status: 200,
        data: { ok: true, seq: 2, messages: [{ id: `m-${cid}`, channel: cid, text: `hi ${cid}` }], hasMore: false },
      });
    },
  });
  vm.runInContext(`${innerLine.replace(/^const /, "var ")}\n${loadLine}\n${prefetchLine}`, ctx);
  return { ctx, commState, calls, msgPatches, chromePatches };
}

// 1. Unauthorized Signals 403 clears loading state, marks denied, never caches, never shows "Loading messages…"
{
  const h = makeHarness({
    channelsLoaded: false,
    signalsCanRead: false,
    responder: () => Promise.resolve({ ok: false, status: 403, message: "You do not have access to this channel." }),
  });
  h.ctx.ch = "signals";
  await h.ctx.loadChannelMessages("signals", false);
  assert.equal(h.commState.loadingChannels.signals, false, "loadingChannels must be cleared on 403");
  assert.equal(h.commState._channelPromises.signals, undefined, "in-flight promise must be cleared on 403");
  assert.equal(h.commState.deniedChannels.signals, true, "deniedChannels must be set on 403");
  assert.equal(h.commState.loadedChannels.signals, undefined, "403 must never be cached in loadedChannels");
  assert.equal(h.commState.error, "You do not have access to this channel.");
  const rendered = h.ctx.commMsInnerHtml("signals");
  assert.equal(rendered.includes("Loading messages…"), false, "Unauthorized Signals must NOT show Loading messages…");
  assert.equal(h.msgPatches.includes("signals"), true, "patchCommMessages must re-run after 403 clears loading flag");

  // Repeat click must NOT repeatedly retry unauthorized request
  await h.ctx.loadChannelMessages("signals", false);
  assert.equal(h.calls.filter((c) => c === "signals").length, 1, "Must not repeatedly retry 403 channel");
  passed++;
}

// 2. When channelsLoaded=true and signals.canRead=false, skip network request immediately and show no Loading…
{
  const h = makeHarness({ channelsLoaded: true, signalsCanRead: false });
  h.ctx.ch = "signals";
  await h.ctx.loadChannelMessages("signals", false);
  assert.equal(h.calls.length, 0, "Must not hit network when channels metadata already denies Signals");
  assert.equal(h.ctx.commMsInnerHtml("signals").includes("Loading messages…"), false);
  passed++;
}

// 3. Authorized Signals loads normally and is prefetched once permissions are loaded
{
  const h = makeHarness({ channelsLoaded: true, signalsCanRead: true });
  h.ctx.prefetchReadableChannels();
  await Promise.all([new Promise((r) => setTimeout(r, 10))]);
  assert.equal(h.commState.loadedChannels.signals, true, "Authorized Signals must be prefetched");
  assert.equal(h.commState.deniedChannels.signals, undefined);
  assert.ok(h.calls.includes("signals"));
  passed++;
}

// 4. Active channel completion triggers prefetch of setups, psychology, rules, announcements (no mount storm)
{
  const h = makeHarness({ channelsLoaded: true, signalsCanRead: true });
  await h.ctx.loadChannelMessages("general", false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.commState.loadedChannels.general, true);
  assert.equal(h.commState.loadedChannels.setups, true, "setups must be prefetched right after active channel");
  assert.equal(h.commState.loadedChannels.psychology, true, "psychology must be prefetched right after active channel");
  assert.equal(h.commState.loadedChannels.rules, true, "rules must be prefetched right after active channel");
  assert.equal(h.commState.loadedChannels.announcements, true, "announcements must be prefetched right after active channel");
  assert.equal(h.commState.loadedChannels.signals, true, "authorized signals must be prefetched right after active channel");
  passed++;
}

// 5. Stale request error from earlier channel does NOT overwrite current channel UI error
{
  let resolveSetups;
  const h = makeHarness({
    channelsLoaded: true,
    signalsCanRead: false,
    responder: (cid) => {
      if (cid === "setups") {
        return new Promise((r) => { resolveSetups = r; });
      }
      return Promise.resolve({ ok: true, status: 200, data: { ok: true, seq: 2, messages: [{ id: "m-psy", text: "ok" }], hasMore: false } });
    },
  });
  h.ctx.ch = "setups";
  const pSetups = h.ctx.loadChannelMessages("setups", false);
  // Rapidly switch to psychology while setups is still in flight
  h.ctx.ch = "psychology";
  await h.ctx.loadChannelMessages("psychology", false);
  resolveSetups({ ok: false, status: 500, message: "setups boom" });
  await pSetups;
  assert.equal(h.commState.error, "", "Stale error from earlier channel must not overwrite current channel");
  passed++;
}

console.log(`PASS: test_phase5_signals_loading (${passed}/5)`);
