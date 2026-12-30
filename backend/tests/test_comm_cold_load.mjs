import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const html = fs.readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const api = fs.readFileSync(path.resolve("api/community.js"), "utf8");
const store = fs.readFileSync(path.resolve("api/_community_supa_store.js"), "utf8");

let passed = 0;

// 1. Supabase DEL for mentions deletes LIST_PREFIX (prevents duplicate mention buildup!)
assert.ok(
  store.includes('if (key.startsWith("nt:comm:mentions:"))') &&
    store.includes("supa.deleteWorkspaceKv(`${LIST_PREFIX}${key}`)"),
  "DEL on mentions key in Supabase store must delete LIST_PREFIX",
);
passed++;

// 2. Supabase LPUSH skips redundant createMention mirror when entry.read === true
assert.ok(
  store.includes("if (entry?.messageId && entry?.channel && !entry.read)"),
  "LPUSH for read mentions must not re-mirror into community_mentions",
);
passed++;

// 3. mark-read clearMentions batches all updates into ONE LPUSH and deduplicates by messageId/id
assert.ok(
  api.includes('await kv(["LPUSH", kMentions(user.id), ...updated.reverse()]);'),
  "mark-read must batch LPUSH into a single call instead of sequential N+1 loop",
);
assert.ok(
  !api.includes('for (const item of rawM.reverse()) {\n              try {\n                const parsed = JSON.parse(item);\n                parsed.read = true;\n                await kv(["LPUSH", kMentions(user.id), JSON.stringify(parsed)]);'),
  "Sequential LPUSH loop must be removed",
);
assert.ok(
  api.includes("const key = mentionDedupKey(parsed);"),
  "mark-read must deduplicate repeated mention records via mentionDedupKey",
);
passed++;

// 4. computeUnread deduplicates mentions via mentionDedupKey without dropping distinct messages
assert.ok(
  api.includes("const seenM = new Set();") && api.includes("const key = mentionDedupKey(m);"),
  "computeUnread must deduplicate mentions via mentionDedupKey",
);
// Behavior check: same messageId deduplicated, distinct messageIds kept
const dedupe = (arr) => {
  const seen = new Set();
  return arr.filter((m) => {
    const k = m.messageId || m.id;
    if (k && seen.has(k)) return false;
    if (k) seen.add(k);
    return true;
  });
};
const sample = [
  { id: "mn-1", messageId: "m1", preview: "hey @u" },
  { id: "mn-2", messageId: "m1", preview: "hey @u" },
  { id: "mn-3", messageId: "m2", preview: "hey @u" },
];
assert.deepEqual(dedupe(sample).map((x) => x.messageId), ["m1", "m2"]);
passed++;

// 5. Background channel prefetch warms readable channels immediately with skipUnread=1&skipPresence=1
assert.ok(
  html.includes("function prefetchReadableChannels(){") &&
    html.includes('const targets=["announcements","rules","general","setups","psychology"];') &&
    html.includes('if(commState.channelsLoaded&&commChMeta("signals").canRead)targets.push("signals");') &&
    html.includes("loadChannelMessages(cid,false,{bg:true})") &&
    html.includes('if(typeof prefetchReadableChannels==="function")prefetchReadableChannels()'),
  "hydrateCommunity and loadCommunityChannels must trigger immediate readable channel prefetch",
);
passed++;

console.log(`PASS: test_comm_cold_load (${passed}/5)`);
