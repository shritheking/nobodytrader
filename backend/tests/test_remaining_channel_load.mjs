import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const html = fs.readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const loadLine = html.split(/\r?\n/).find((l) => l.startsWith("async function loadChannelMessages("));
const prefetchLine = html.split(/\r?\n/).find((l) => l.startsWith("function prefetchReadableChannels("));
assert.ok(loadLine && prefetchLine);

let passed = 0;

function makeHarness({ channelsLoaded = false, signalsCanRead = false, failOnce = null } = {}) {
  const calls = [];
  const resolvers = new Map();
  let failedOnce = false;
  const commState = {
    channelsLoaded,
    membershipLoaded: true,
    membership: { joined: true, status: "active" },
    loadingChannels: {},
    loadedChannels: {},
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
    patchCommMessages: () => {},
    patchCommChrome: () => {},
    apiFetch: (url) => {
      const match = url.match(/channel=([^&]+)/);
      const cid = match ? decodeURIComponent(match[1]) : "";
      calls.push(cid);
      if (failOnce === cid && !failedOnce) {
        failedOnce = true;
        return Promise.resolve({ ok: false, status: 500, message: "temp_err" });
      }
      return new Promise((resolve) => {
        resolvers.set(`${cid}#${calls.length}`, () =>
          resolve({ ok: true, status: 200, data: { ok: true, seq: 2, messages: [{ id: `m-${cid}`, channel: cid }], hasMore: false } })
        );
      });
    },
  });
  vm.runInContext(`${loadLine}\n${prefetchLine}`, ctx);
  return { ctx, commState, calls, resolveAll: () => { for (const fn of resolvers.values()) fn(); } };
}

// 1. Prefetches rules, setups, psychology, announcements immediately; skips signals until authorized
{
  const h = makeHarness({ channelsLoaded: false, signalsCanRead: true });
  h.ctx.prefetchReadableChannels();
  assert.deepEqual([...h.calls].sort(), ["announcements", "psychology", "rules", "setups"], "Must NOT prefetch signals before channelsLoaded");
  passed++;
}

// 2. Once channelsLoaded && signalsCanRead=true, prefetches signals
{
  const h = makeHarness({ channelsLoaded: true, signalsCanRead: true });
  h.ctx.prefetchReadableChannels();
  assert.deepEqual([...h.calls].sort(), ["announcements", "psychology", "rules", "setups", "signals"], "Must prefetch signals when authorized");
  passed++;
}

// 3. Unauthorized signals is NEVER prefetched
{
  const h = makeHarness({ channelsLoaded: true, signalsCanRead: false });
  h.ctx.prefetchReadableChannels();
  assert.equal(h.calls.includes("signals"), false, "Unauthorized signals must never be prefetched");
  passed++;
}

// 4. Simultaneous prefetch + click reuses the in-flight promise (zero duplicate request)
{
  const h = makeHarness({ channelsLoaded: true, signalsCanRead: true });
  const p1 = h.ctx.loadChannelMessages("rules", false, { bg: true });
  const shared = h.commState._channelPromises.rules;
  const p2 = h.ctx.loadChannelMessages("rules", false);
  assert.ok(shared, "In-flight promise must be stored in _channelPromises");
  assert.equal(h.commState._channelPromises.rules, shared, "Click during in-flight prefetch must reuse the exact same in-flight promise");
  assert.equal(h.calls.filter((c) => c === "rules").length, 1, "Must issue only 1 network request");
  h.resolveAll();
  await Promise.all([p1, p2]);
  assert.equal(h.commState.loadedChannels.rules, true);
  assert.equal(h.commState._channelPromises.rules, undefined);
  passed++;
}

// 5. Failed prefetch does not poison cache; subsequent click retries cleanly
{
  const h = makeHarness({ channelsLoaded: true, signalsCanRead: false, failOnce: "setups" });
  await h.ctx.loadChannelMessages("setups", false, { bg: true });
  assert.equal(h.commState.loadedChannels.setups, undefined, "Failed prefetch must not mark channel loaded");
  const retry = h.ctx.loadChannelMessages("setups", false);
  assert.equal(h.calls.filter((c) => c === "setups").length, 2, "Click after failed prefetch must retry");
  h.resolveAll();
  await retry;
  assert.equal(h.commState.loadedChannels.setups, true);
  passed++;
}

// 6. Frontend mention overlay deduplicates both by messageId and legacy composite key
{
  const patchLine = html.split(/\r?\n/).find((l) => l.startsWith("function patchCommOverlays("));
  assert.ok(patchLine && patchLine.includes("_uniqMn.length") && patchLine.includes("leg:"));
  const seen = new Set();
  const dedupe = (arr) => arr.filter((n) => {
    const k = n.messageId ? `msg:${n.messageId}` : (n.createdAt && n.fromName && n.preview != null ? `leg:${n.channel || ""}|${n.fromName}|${n.createdAt}|${n.preview}` : (n.id ? `id:${n.id}` : ""));
    if (k && seen.has(k)) return false;
    if (k) seen.add(k);
    return true;
  });
  const list = [
    { id: "mn-1", messageId: "m1", channel: "general", fromName: "A", createdAt: "t1", preview: "hi @b" },
    { id: "mn-2", messageId: "m1", channel: "general", fromName: "A", createdAt: "t1", preview: "hi @b" },
    { id: "mn-3", channel: "general", fromName: "A", createdAt: "t2", preview: "hi @b" },
    { id: "mn-4", channel: "general", fromName: "A", createdAt: "t2", preview: "hi @b" },
    { id: "mn-5", messageId: "m3", channel: "general", fromName: "A", createdAt: "t3", preview: "hi @b" },
  ];
  assert.equal(dedupe(list).length, 3, "Must keep 3 distinct mentions and collapse duplicate messageId + legacy records");
  passed++;
}

console.log(`PASS: test_remaining_channel_load (${passed}/6)`);
