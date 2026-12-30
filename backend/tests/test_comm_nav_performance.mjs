import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const html = fs.readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const api = fs.readFileSync(path.resolve("api/community.js"), "utf8");

let passed = 0;

// 1. Mentions button opens immediately (0ms) without awaiting mark-read
assert.ok(
  html.includes('if($("commMentionBtn"))$("commMentionBtn").onclick=()=>{commState.showMentions=!commState.showMentions;const shouldClear=commState.showMentions&&commState.unreadMentions>0;if(shouldClear){commState.unreadMentions=0;commState.mentions=(commState.mentions||[]).map(x=>({...x,read:true}));apiFetch("/api/community?action=mark-read"'),
  "Mentions button must render immediately without blocking on mark-read",
);
passed++;

// 2. Search runs all accessible channels in parallel (Promise.all) and shows instant Searching… + guards stale responses
assert.ok(
  api.includes("const loaded = await Promise.all(channelsToSearch.map((chId) => loadChannelMessages(chId, 200)));"),
  "Backend search must fetch channels in parallel instead of sequential loop",
);
assert.ok(
  html.includes("Searching…") && html.includes("if(commState.searchQ!==q)return;"),
  "Frontend search must show Searching… immediately and ignore stale responses",
);
passed++;

// 3. computeUnread batches kChLastSeq with kvMget in a single parallel wave
assert.ok(
  api.includes("checks.length ? kvMget(checks.map((id) => kChLastSeq(id))) : Promise.resolve([])") &&
    api.includes('kv(["LRANGE", kMentions(userId), 0, 49])'),
  "computeUnread must batch read/lastSeq/mentions in one parallel wave",
);
passed++;

// 4. action=messages supports skipUnread=1 & skipPresence=1 for background prefetch and pagination, preserving auth
assert.ok(
  api.includes('const skipUnread = action === "messages" && (url.searchParams.get("skipUnread") === "1" || Boolean(beforeId));') &&
    api.includes('const skipPresence = action === "messages" && (url.searchParams.get("skipPresence") === "1" || Boolean(beforeId));') &&
    api.includes("if (!beforeId && !skipUnread) {"),
  "action=messages must support skipUnread/skipPresence without skipping read receipt logic on normal loads",
);
assert.ok(
  api.includes("if (!canReadChannel(channelId, role, user.tier))"),
  "action=messages must preserve strict channel authorization",
);
assert.ok(
  html.includes('loadChannelMessages("announcements",false,{bg:true})') &&
    html.includes("&skipUnread=1&skipPresence=1"),
  "Background announcements prefetch and pagination must pass skipUnread=1&skipPresence=1",
);
passed++;

// 5. Repeat channel switching reuses in-memory cache and never caches private/writable channels in localStorage
{
  const loadLine = html.split(/\r?\n/).find((l) => l.startsWith("async function loadChannelMessages("));
  const roLine = html.split(/\r?\n/).find((l) => l.startsWith("const COMM_RO_CH="));
  assert.ok(loadLine && roLine);
  assert.ok(roLine.includes('new Set(["rules","announcements"])'), "Only rules & announcements may use localStorage cache");

  const calls = [];
  const commState = {
    loadingChannels: {},
    loadedChannels: {},
    messages: {},
    hasMore: {},
    unread: { general: 1 },
    hasNewAnnouncement: false,
    unreadMentions: 0,
    mentions: [],
    seq: 10,
    error: "",
    loaded: false,
  };
  const ctx = vm.createContext({
    U: { id: "u1" },
    ch: "general",
    commState,
    readCommRoCache: () => null,
    writeCommRoCache: () => {},
    mergeCommMsgs: (a, b) => b,
    applyCommMsg: () => true,
    patchCommMessages: () => {},
    patchCommChrome: () => {},
    apiFetch: async (url) => {
      calls.push(url);
      if (url.includes("channel=signals")) {
        return { ok: false, status: 403, message: "No access" };
      }
      return { ok: true, status: 200, data: { ok: true, seq: 11, messages: [{ id: "m1", channel: "general" }], hasMore: false } };
    },
  });
  vm.runInContext(loadLine, ctx);

  await ctx.loadChannelMessages("general", false);
  await ctx.loadChannelMessages("general", false);
  assert.equal(calls.length, 1, "Second switch to loaded channel must reuse in-memory cache (0 extra requests)");

  await ctx.loadChannelMessages("announcements", false, { bg: true });
  assert.ok(calls[1].includes("skipUnread=1&skipPresence=1"), "Background prefetch must include skipUnread=1&skipPresence=1");

  await ctx.loadChannelMessages("signals", false);
  assert.equal(commState.loadedChannels.signals, undefined, "Unauthorized channel must never be marked loaded/cached");
  passed++;
}

// 6. Voice room, members panel, and locked-channel meta remain intact
assert.ok(html.includes('commState.liveLoadedAt&&(Date.now()-commState.liveLoadedAt<30000)'), "Voice room 30s cache intact");
assert.ok(html.includes('data-room="1"'), "Voice room Join button intact");
assert.ok(html.includes("function patchCommMembers()"), "Members panel renderer intact");
assert.ok(html.includes('cm.locked?`<span class="cn-lock"'), "Locked channel indicator intact");
passed++;

console.log(`PASS: test_comm_nav_performance (${passed}/6)`);
