import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// In-memory Upstash Redis REST mock supporting GET/SET/DEL/INCR/EXPIRE/RPUSH/LPUSH/LRANGE/LTRIM/HSET/HGET/HGETALL/HDEL/EVAL
const kvStrings = new Map();
const kvLists = new Map();
const kvHashes = new Map();
const kvExpiry = new Map();

function sweepExpired(k) {
  const exp = kvExpiry.get(k);
  if (exp && Date.now() >= exp) {
    kvStrings.delete(k);
    kvExpiry.delete(k);
  }
}

function runRedisCommand(cmd) {
  const op = String(cmd[0] || "").toUpperCase();
  if (op === "GET") {
    sweepExpired(cmd[1]);
    return kvStrings.has(cmd[1]) ? kvStrings.get(cmd[1]) : null;
  }
  if (op === "MGET") {
    return cmd.slice(1).map((k) => {
      sweepExpired(k);
      return kvStrings.has(k) ? kvStrings.get(k) : null;
    });
  }
  if (op === "SET") {
    const k = cmd[1];
    const v = String(cmd[2]);
    let nx = false;
    let exSec = null;
    for (let i = 3; i < cmd.length; i += 1) {
      const f = String(cmd[i]).toUpperCase();
      if (f === "NX") nx = true;
      if (f === "EX") { exSec = Number(cmd[i + 1]); i += 1; }
    }
    sweepExpired(k);
    if (nx && kvStrings.has(k)) return null;
    kvStrings.set(k, v);
    if (exSec) kvExpiry.set(k, Date.now() + exSec * 1000);
    else kvExpiry.delete(k);
    return "OK";
  }
  if (op === "DEL") {
    let n = 0;
    for (let i = 1; i < cmd.length; i += 1) {
      const k = cmd[i];
      if (kvStrings.delete(k)) n += 1;
      if (kvLists.delete(k)) n += 1;
      if (kvHashes.delete(k)) n += 1;
      kvExpiry.delete(k);
    }
    return n;
  }
  if (op === "INCR") {
    sweepExpired(cmd[1]);
    const next = Number(kvStrings.get(cmd[1]) || 0) + 1;
    kvStrings.set(cmd[1], String(next));
    return next;
  }
  if (op === "EXPIRE") {
    kvExpiry.set(cmd[1], Date.now() + Number(cmd[2]) * 1000);
    return 1;
  }
  if (op === "RPUSH") {
    const arr = kvLists.get(cmd[1]) || [];
    for (let i = 2; i < cmd.length; i += 1) arr.push(String(cmd[i]));
    kvLists.set(cmd[1], arr);
    return arr.length;
  }
  if (op === "LPUSH") {
    const arr = kvLists.get(cmd[1]) || [];
    for (let i = 2; i < cmd.length; i += 1) arr.unshift(String(cmd[i]));
    kvLists.set(cmd[1], arr);
    return arr.length;
  }
  if (op === "LRANGE") {
    const arr = kvLists.get(cmd[1]) || [];
    let start = Number(cmd[2]);
    let stop = Number(cmd[3]);
    if (start < 0) start = Math.max(0, arr.length + start);
    if (stop < 0) stop = arr.length + stop;
    return arr.slice(Math.max(0, start), stop + 1);
  }
  if (op === "LTRIM") {
    const arr = kvLists.get(cmd[1]) || [];
    let start = Number(cmd[2]);
    let stop = Number(cmd[3]);
    if (start < 0) start = Math.max(0, arr.length + start);
    if (stop < 0) stop = arr.length + stop;
    kvLists.set(cmd[1], arr.slice(Math.max(0, start), stop + 1));
    return "OK";
  }
  if (op === "HSET") {
    const h = kvHashes.get(cmd[1]) || new Map();
    h.set(String(cmd[2]), String(cmd[3]));
    kvHashes.set(cmd[1], h);
    return 1;
  }
  if (op === "HGET") {
    const h = kvHashes.get(cmd[1]);
    return h && h.has(String(cmd[2])) ? h.get(String(cmd[2])) : null;
  }
  if (op === "HDEL") {
    const h = kvHashes.get(cmd[1]);
    return h && h.delete(String(cmd[2])) ? 1 : 0;
  }
  if (op === "HGETALL") {
    const h = kvHashes.get(cmd[1]);
    if (!h) return [];
    const out = [];
    for (const [k, v] of h.entries()) out.push(k, v);
    return out;
  }
  if (op === "EVAL") {
    const script = String(cmd[1] || "");
    if (script.includes("LTRIM") && script.includes("RPUSH")) {
      const idsKey = cmd[3];
      const msgKey = cmd[4];
      const msgJson = String(cmd[5]);
      const msgId = String(cmd[6]);
      const maxLen = Number(cmd[7]);
      kvStrings.set(msgKey, msgJson);
      const arr = kvLists.get(idsKey) || [];
      arr.push(msgId);
      let evicted = [];
      if (arr.length > maxLen) {
        const overflow = arr.length - maxLen;
        evicted = arr.slice(0, overflow);
        kvLists.set(idsKey, arr.slice(overflow));
      } else {
        kvLists.set(idsKey, arr);
      }
      return evicted;
    }
    // RELEASE_LOCK_LUA
    const lockKey = cmd[3];
    const token = cmd[4];
    if (kvStrings.get(lockKey) === token) {
      kvStrings.delete(lockKey);
      return 1;
    }
    return 0;
  }
  throw new Error(`Unsupported mock Redis op: ${op}`);
}

globalThis.fetch = async (url, options = {}) => {
  if (String(url).startsWith("https://mock-kv.local")) {
    const cmd = JSON.parse(String(options.body || "[]"));
    const result = runRedisCommand(cmd);
    return { ok: true, status: 200, json: async () => ({ result }) };
  }
  throw new Error(`Unexpected fetch: ${url}`);
};

process.env.KV_REST_API_URL = "https://mock-kv.local";
process.env.KV_REST_API_TOKEN = "mock-kv-token";
process.env.AUTH_SECRET = "test-community-secret-key";
process.env.MENTOR_EMAILS = "mentor@example.com";
process.env.ADMIN_EMAILS = "admin@example.com";

const { default: communityHandler } = await import("../../api/community.js");

function makeSessionCookie(user) {
  const jti = `jti-${user.id}`;
  const exp = Math.floor(Date.now() / 1000) + 3600;
  kvStrings.set(`nt:user:${user.email}`, JSON.stringify({
    id: user.id,
    name: user.name,
    email: user.email,
    handle: user.handle,
    role: user.role || "member",
    tier: user.tier || "Free",
    status: "active",
    tokenVersion: 1,
  }));
  kvStrings.set(`nt:session:${jti}`, JSON.stringify({ userId: user.id, email: user.email, exp, tv: 1 }));
  runRedisCommand(["HSET", "nt:comm:memberships", user.id, JSON.stringify({ status: "active", rulesVersion: "2026.1", acceptedRulesAt: new Date().toISOString(), joinedAt: new Date().toISOString() })]);
  const payload = Buffer.from(JSON.stringify({
    sub: user.id, email: user.email, role: user.role || "member", jti, tv: 1, iat: Math.floor(Date.now() / 1000), exp,
  })).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${payload}`).digest("base64url");
  return `nt_session=${encodeURIComponent(`v1.${payload}.${sig}`)}`;
}

async function callApi({ method = "GET", query = {}, body = null, cookie = "", headers = {} }) {
  const qs = new URLSearchParams(query).toString();
  const req = {
    method,
    url: `/api/community${qs ? `?${qs}` : ""}`,
    headers: {
      host: "127.0.0.1",
      ...(method !== "GET" ? { origin: "http://127.0.0.1" } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: body || undefined,
  };
  let statusCode = 200;
  let jsonBody = null;
  const res = {
    setHeader() {},
    getHeader() { return undefined; },
    status(c) { statusCode = c; return this; },
    json(d) { jsonBody = d; return this; },
    end() { return this; },
  };
  await communityHandler(req, res);
  return { status: statusCode, body: jsonBody };
}

const mentor = { id: "u-mentor", name: "Mr Nobody", email: "mentor@example.com", handle: "@mrnobody", role: "mentor", tier: "VIP" };
const alice = { id: "u-alice", name: "Alice Trader", email: "alice@example.com", handle: "@alice", role: "member", tier: "Free" };
const bob = { id: "u-bob", name: "Bob FX", email: "bob@example.com", handle: "@bobfx", role: "member", tier: "Premium" };

const cMentor = makeSessionCookie(mentor);
const cAlice = makeSessionCookie(alice);
const cBob = makeSessionCookie(bob);

// 1. Unauthorized access attempts (unauthenticated + CSRF)
{
  const unauth = await callApi({ method: "GET", query: { action: "state", channel: "general" } });
  assert(unauth.status === 401, `Expected 401 unauth, got ${unauth.status}`);

  const csrf = await callApi({
    method: "POST",
    query: { action: "send" },
    cookie: cAlice,
    headers: { origin: "https://evil.example" },
    body: { channel: "general", text: "hack" },
  });
  assert(csrf.status === 403 && csrf.body.error === "csrf_rejected", `Expected CSRF 403, got ${csrf.status}`);
}

// 2. Channel access permissions
{
  // Free member cannot read #signals
  const sigFree = await callApi({ method: "GET", query: { action: "messages", channel: "signals" }, cookie: cAlice });
  assert(sigFree.status === 403, `Free member should not read #signals, got ${sigFree.status}`);

  // Premium member can read #signals but cannot write #signals
  const sigPremRead = await callApi({ method: "GET", query: { action: "messages", channel: "signals" }, cookie: cBob });
  assert(sigPremRead.status === 200, `Premium member should read #signals, got ${sigPremRead.status}`);
  const sigPremWrite = await callApi({ method: "POST", query: { action: "send" }, cookie: cBob, body: { channel: "signals", text: "buy" } });
  assert(sigPremWrite.status === 403, `Premium member should not write #signals, got ${sigPremWrite.status}`);

  // Member cannot post in #announcements or #rules; mentor can
  const annMember = await callApi({ method: "POST", query: { action: "send" }, cookie: cAlice, body: { channel: "announcements", text: "hi" } });
  assert(annMember.status === 403, `Member should not post in #announcements, got ${annMember.status}`);
  const annMentor = await callApi({ method: "POST", query: { action: "send" }, cookie: cMentor, body: { channel: "announcements", text: "Session starts at 17:30 UTC." } });
  assert(annMentor.status === 201, `Mentor should post in #announcements, got ${annMentor.status}`);
}

// 3. Two users messaging each other + duplicate prevention + persistence + replies + reactions + mentions + edit
let msgAlice1;
{
  const bobInit = await callApi({ method: "GET", query: { action: "state", channel: "general" }, cookie: cBob });
  assert(bobInit.status === 200, "Bob state load failed");
  const startSeq = bobInit.body.seq;

  const send1 = await callApi({
    method: "POST",
    query: { action: "send" },
    cookie: cAlice,
    body: { channel: "general", text: "Hello @bobfx watching EURUSD!", clientMsgId: "dup-1" },
  });
  assert(send1.status === 201, `Alice send failed: ${send1.status}`);
  msgAlice1 = send1.body.message;

  // Duplicate clientMsgId returns existing message without creating duplicate
  const sendDup = await callApi({
    method: "POST",
    query: { action: "send" },
    cookie: cAlice,
    body: { channel: "general", text: "Hello @bobfx watching EURUSD!", clientMsgId: "dup-1" },
  });
  assert(sendDup.status === 200 && sendDup.body.duplicate === true && sendDup.body.message.id === msgAlice1.id, "Duplicate prevention failed");

  // Bob polls from startSeq and receives Alice's message + mention notification
  const pollBob = await callApi({ method: "GET", query: { action: "poll", channel: "general", sinceSeq: startSeq }, cookie: cBob });
  assert(pollBob.status === 200, "Bob poll failed");
  assert(pollBob.body.events.some((e) => e.message?.id === msgAlice1.id), "Bob did not receive Alice message on poll");
  assert(pollBob.body.unreadMentions >= 1, "Bob should have unread mention notification");
  assert(pollBob.body.hasNewAnnouncement === true, "Bob should see new announcement indicator");

  // Bob replies and reacts
  const replyBob = await callApi({
    method: "POST",
    query: { action: "send" },
    cookie: cBob,
    body: { channel: "general", text: "Copy that Alice!", replyToId: msgAlice1.id },
  });
  assert(replyBob.status === 201 && replyBob.body.message.replyTo?.id === msgAlice1.id, "Reply failed");

  const reactBob = await callApi({
    method: "POST",
    query: { action: "react" },
    cookie: cBob,
    body: { messageId: msgAlice1.id, emoji: "🔥" },
  });
  assert(reactBob.status === 200 && reactBob.body.message.reactions["🔥"].includes(bob.id), "Reaction failed");

  // Cross-user edit forbidden; author edit allowed
  const badEdit = await callApi({ method: "PATCH", cookie: cBob, body: { messageId: msgAlice1.id, text: "tampered" } });
  assert(badEdit.status === 403, "Cross-user edit must be 403");
  const goodEdit = await callApi({ method: "PATCH", cookie: cAlice, body: { messageId: msgAlice1.id, text: "Hello @bobfx watching EURUSD M15!" } });
  assert(goodEdit.status === 200 && goodEdit.body.message.editedAt, "Author edit failed");
}

// 4. Simultaneous messages & pagination
{
  const [r1, r2] = await Promise.all([
    callApi({ method: "POST", query: { action: "send" }, cookie: cAlice, body: { channel: "setups", text: "Simultaneous A" } }),
    callApi({ method: "POST", query: { action: "send" }, cookie: cBob, body: { channel: "setups", text: "Simultaneous B" } }),
  ]);
  assert(r1.status === 201 && r2.status === 201 && r1.body.message.id !== r2.body.message.id, "Simultaneous sends failed");

  // Pagination check
  const page1 = await callApi({ method: "GET", query: { action: "messages", channel: "setups", limit: 1 }, cookie: cAlice });
  assert(page1.status === 200 && page1.body.messages.length === 1 && page1.body.hasMore === true, "Pagination page 1 failed");
  const page2 = await callApi({ method: "GET", query: { action: "messages", channel: "setups", limit: 1, before: page1.body.messages[0].id }, cookie: cAlice });
  assert(page2.status === 200 && page2.body.messages.length === 1 && page2.body.messages[0].id !== page1.body.messages[0].id, "Pagination page 2 failed");
}

// 5. Search & Member presence
{
  const srch = await callApi({ method: "GET", query: { action: "search", q: "M15" }, cookie: cAlice });
  assert(srch.status === 200 && srch.body.results.some((m) => m.id === msgAlice1.id), "Message search failed");

  const mems = await callApi({ method: "GET", query: { action: "members", q: "Alice" }, cookie: cBob });
  assert(mems.status === 200 && mems.body.members.some((m) => m.id === alice.id && m.online === true), "Member presence/search failed");
}

// 6. Moderator permissions, mute, ban, and audit log
{
  // Member cannot delete Bob's message or moderate
  const nonModMod = await callApi({ method: "POST", query: { action: "moderate" }, cookie: cAlice, body: { modAction: "mute", targetUserId: bob.id } });
  assert(nonModMod.status === 403, "Non-mod moderate must be 403");

  // Mentor promotes Bob to moderator
  const prom = await callApi({ method: "POST", query: { action: "moderate" }, cookie: cMentor, body: { modAction: "set_role", targetUserId: bob.id, role: "moderator" } });
  assert(prom.status === 200 && prom.body.role === "moderator", "Role promotion failed");

  // Moderator deletes Alice's message
  const modDel = await callApi({ method: "DELETE", cookie: cBob, body: { messageId: msgAlice1.id, reason: "Test removal" } });
  assert(modDel.status === 200 && modDel.body.message.deletedAt, "Moderator delete failed");

  // Moderator mutes Alice -> Alice cannot send
  const muteRes = await callApi({ method: "POST", query: { action: "moderate" }, cookie: cBob, body: { modAction: "mute", targetUserId: alice.id, minutes: 30, reason: "Spam" } });
  assert(muteRes.status === 200, "Mute failed");
  const mutedSend = await callApi({ method: "POST", query: { action: "send" }, cookie: cAlice, body: { channel: "general", text: "blocked" } });
  assert(mutedSend.status === 403 && mutedSend.body.error === "user_muted", "Muted user should not send");

  // Unmute then ban Alice -> Alice blocked on read too
  await callApi({ method: "POST", query: { action: "moderate" }, cookie: cBob, body: { modAction: "unmute", targetUserId: alice.id } });
  const banRes = await callApi({ method: "POST", query: { action: "moderate" }, cookie: cBob, body: { modAction: "ban", targetUserId: alice.id, reason: "Rule breach" } });
  assert(banRes.status === 200, "Ban failed");
  const bannedRead = await callApi({ method: "GET", query: { action: "state", channel: "general" }, cookie: cAlice });
  assert(bannedRead.status === 403 && bannedRead.body.error === "community_banned", "Banned user should be 403");
  await callApi({ method: "POST", query: { action: "moderate" }, cookie: cBob, body: { modAction: "unban", targetUserId: alice.id } });

  // Audit log accessible to moderator, denied to member
  const auditDenied = await callApi({ method: "GET", query: { action: "audit" }, cookie: cAlice });
  assert(auditDenied.status === 403, "Member must not read audit log");
  const auditOk = await callApi({ method: "GET", query: { action: "audit" }, cookie: cBob });
  assert(auditOk.status === 200 && auditOk.body.logs.length >= 4, "Audit log should record moderation actions");
}

// 7. Reconnection missed-messages & resyncRequired
{
  const beforeSleep = await callApi({ method: "GET", query: { action: "state", channel: "general" }, cookie: cBob });
  const seqBefore = beforeSleep.body.seq;
  await callApi({ method: "POST", query: { action: "send" }, cookie: cAlice, body: { channel: "general", text: "While Bob was offline 1" } });
  await callApi({ method: "POST", query: { action: "send" }, cookie: cAlice, body: { channel: "general", text: "While Bob was offline 2" } });
  const reconn = await callApi({ method: "GET", query: { action: "poll", channel: "general", sinceSeq: seqBefore }, cookie: cBob });
  assert(reconn.status === 200 && reconn.body.events.length >= 2, "Reconnect poll missed messages");
  assert(reconn.body.me && typeof reconn.body.me.muted === "boolean" && Array.isArray(reconn.body.channels), "Poll must include me and channels");

  // Idle poll fast-path (unchanged: true) vs includeMembers=1
  const idlePoll = await callApi({ method: "GET", query: { action: "poll", channel: "general", sinceSeq: reconn.body.seq }, cookie: cBob });
  assert(idlePoll.status === 200 && idlePoll.body.unchanged === true && idlePoll.body.events.length === 0, "Idle poll should fast-path unchanged=true");
  const memberPoll = await callApi({ method: "GET", query: { action: "poll", channel: "general", sinceSeq: reconn.body.seq, includeMembers: "1" }, cookie: cBob });
  assert(memberPoll.status === 200 && Array.isArray(memberPoll.body.members) && memberPoll.body.members.length >= 2, "includeMembers=1 should return members");

  // Regression: NaN sinceSeq / limit / mute minutes + moderator hierarchy + non-existent target
  const nanPoll = await callApi({ method: "GET", query: { action: "poll", channel: "general", sinceSeq: "abc" }, cookie: cBob });
  assert(nanPoll.status === 200 && nanPoll.body.events.length >= 1, "NaN sinceSeq should default to 0");
  const nanMsg = await callApi({ method: "GET", query: { action: "messages", channel: "general", limit: "abc" }, cookie: cBob });
  assert(nanMsg.status === 200 && nanMsg.body.messages.length >= 1, "NaN limit should default to 50");
  const nanMute = await callApi({ method: "POST", query: { action: "moderate" }, cookie: cBob, body: { modAction: "mute", targetUserId: alice.id, minutes: "not-a-num" } });
  assert(nanMute.status === 200 && Number.isFinite(nanMute.body.expiresAt), "NaN mute minutes must default safely");
  await callApi({ method: "POST", query: { action: "moderate" }, cookie: cBob, body: { modAction: "unmute", targetUserId: alice.id } });
  const unknownTarget = await callApi({ method: "POST", query: { action: "moderate" }, cookie: cBob, body: { modAction: "ban", targetUserId: "u-unknown" } });
  assert(unknownTarget.status === 404, `Unknown moderation target should be 404, got ${unknownTarget.status}`);
  const modMentor = await callApi({ method: "POST", query: { action: "moderate" }, cookie: cBob, body: { modAction: "ban", targetUserId: mentor.id } });
  assert(modMentor.status === 403, `Moderator must not ban mentor, got ${modMentor.status}`);
  const selfRole = await callApi({ method: "POST", query: { action: "moderate" }, cookie: cMentor, body: { modAction: "set_role", targetUserId: mentor.id, role: "member" } });
  assert(selfRole.status === 400, `Self set_role must be 400, got ${selfRole.status}`);
}

// 8. Rate limiting (send + search)
{
  kvStrings.delete(`nt:comm:rl:send:${alice.id}`);
  process.env.COMM_RATE_SEND = "2";
  const s1 = await callApi({ method: "POST", query: { action: "send" }, cookie: cAlice, body: { channel: "psychology", text: "RL 1" } });
  const s2 = await callApi({ method: "POST", query: { action: "send" }, cookie: cAlice, body: { channel: "psychology", text: "RL 2" } });
  const s3 = await callApi({ method: "POST", query: { action: "send" }, cookie: cAlice, body: { channel: "psychology", text: "RL 3" } });
  assert(s1.status === 201 && s2.status === 201 && s3.status === 429, `Expected 429 rate_limited, got ${s1.status},${s2.status},${s3.status}`);
  process.env.COMM_RATE_SEND = "50";
  kvStrings.delete(`nt:comm:rl:send:${alice.id}`);

  kvStrings.delete(`nt:comm:rl:search:${alice.id}`);
  process.env.COMM_RATE_SEARCH = "1";
  const q1 = await callApi({ method: "GET", query: { action: "search", q: "Simultaneous" }, cookie: cAlice });
  const q2 = await callApi({ method: "GET", query: { action: "search", q: "Simultaneous" }, cookie: cAlice });
  assert(q1.status === 200 && q2.status === 429, `Expected search 429, got ${q1.status},${q2.status}`);
  process.env.COMM_RATE_SEARCH = "50";
  kvStrings.delete(`nt:comm:rl:search:${alice.id}`);
}

// 8b. Message storage lifecycle & cleanup (>1000 messages, concurrent sends, pagination, polling, mentions)
{
  process.env.COMM_RATE_SEND = "5000";
  kvStrings.delete(`nt:comm:rl:send:${alice.id}`);
  kvStrings.delete(`nt:comm:rl:send:${bob.id}`);

  // Send 1005 messages in #psychology, including a mention of @bobfx on message #1 (which will be evicted)
  const firstRes = await callApi({
    method: "POST",
    query: { action: "send" },
    cookie: cAlice,
    body: { channel: "psychology", text: "Oldest message @bobfx will be evicted" },
  });
  assert(firstRes.status === 201, "Failed first lifecycle message");
  const firstEvictedId = firstRes.body.message.id;
  const bobMentionsBefore = (await callApi({ method: "GET", query: { action: "poll", channel: "general", sinceSeq: 0 }, cookie: cBob })).body.unreadMentions;

  const sentIds = [firstEvictedId];
  for (let i = 1; i < 1005; i += 1) {
    const r = await callApi({
      method: "POST",
      query: { action: "send" },
      cookie: cAlice,
      body: { channel: "psychology", text: `Lifecycle msg ${i}` },
    });
    assert(r.status === 201, `Failed lifecycle msg ${i}: ${r.status}`);
    sentIds.push(r.body.message.id);
  }

  // Concurrent batch of 20 sends pushing further past 1000
  const pollBeforeConcurrent = await callApi({ method: "GET", query: { action: "state", channel: "psychology" }, cookie: cBob });
  const seqBeforeConcurrent = pollBeforeConcurrent.body.seq;
  const concurrentResults = await Promise.all(
    Array.from({ length: 20 }, (_, idx) =>
      callApi({
        method: "POST",
        query: { action: "send" },
        cookie: idx % 2 === 0 ? cAlice : cBob,
        body: { channel: "psychology", text: `Concurrent cleanup msg ${idx}` },
      }),
    ),
  );
  assert(concurrentResults.every((r) => r.status === 201), "Concurrent cleanup sends failed");
  for (const r of concurrentResults) sentIds.push(r.body.message.id);
  await new Promise((r) => setTimeout(r, 30));

  const retainedIds = kvLists.get("nt:comm:ch:psychology:ids") || [];
  assert(retainedIds.length === 1000, `Expected exactly 1000 retained IDs, got ${retainedIds.length}`);

  const expectedEvicted = sentIds.slice(0, sentIds.length - 1000);
  const expectedRetained = sentIds.slice(sentIds.length - 1000);
  assert(!kvStrings.has(`nt:comm:msg:${firstEvictedId}`), "Evicted first message record must be deleted");
  for (const evId of expectedEvicted) {
    assert(!kvStrings.has(`nt:comm:msg:${evId}`), `Unreferenced message ${evId} was not cleaned up`);
  }
  const retainedSet = new Set(retainedIds);
  assert(retainedSet.size === 1000, `Expected 1000 unique retained IDs, got ${retainedSet.size}`);
  for (const retId of expectedRetained) {
    assert(retainedSet.has(retId), `Retained ID ${retId} missing from channel list`);
    assert(kvStrings.has(`nt:comm:msg:${retId}`), `Active retained message ${retId} was deleted!`);
  }

  // Pagination & polling after cleanup
  const pageLatest = await callApi({ method: "GET", query: { action: "messages", channel: "psychology", limit: 20 }, cookie: cBob });
  assert(pageLatest.status === 200 && pageLatest.body.messages.length === 20 && pageLatest.body.hasMore === true, "Post-cleanup latest page failed");
  const pageOlder = await callApi({ method: "GET", query: { action: "messages", channel: "psychology", limit: 20, before: pageLatest.body.messages[0].id }, cookie: cBob });
  assert(pageOlder.status === 200 && pageOlder.body.messages.length === 20, "Post-cleanup older page failed");
  const pollAfter = await callApi({ method: "GET", query: { action: "poll", channel: "psychology", sinceSeq: seqBeforeConcurrent }, cookie: cBob });
  assert(pollAfter.status === 200 && pollAfter.body.events.length === 20, `Expected 20 poll events after concurrent sends, got ${pollAfter.body.events.length}`);

  // Mention notifications remain unaffected even though firstEvictedId was deleted
  assert(pollAfter.body.unreadMentions >= bobMentionsBefore, "Mention notification count should remain intact after message eviction");
  assert(pollAfter.body.mentions.some((m) => m.messageId === firstEvictedId), "Mention notification record should remain intact after message eviction");
}

// 9. Chrome E2E: two independent browser contexts messaging each other & persisting across refresh
const pwPath = String(process.env.PW_CORE_PATH || "").trim();
const chromePath = String(process.env.CHROME_PATH || "").trim();
if (pwPath && chromePath && existsSync(chromePath)) {
  const { chromium } = require(path.resolve(pwPath));
  const html = readFileSync("pipforge_trading_chart_v7.html", "utf8");
  const server = createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/" || u.pathname === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    if (u.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
    if (u.pathname === "/api/auth/me") {
      const m = String(req.headers.cookie || "").match(/nt_session=([^;]+)/);
      if (!m) { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, user: null })); return; }
      const raw = decodeURIComponent(m[1]).split(".")[1];
      const p = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
      const uRec = JSON.parse(kvStrings.get(`nt:user:${p.email}`));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, user: { id: uRec.id, name: uRec.name, email: uRec.email, handle: uRec.handle, role: uRec.role, tier: uRec.tier } }));
      return;
    }
    if (u.pathname === "/api/sessions") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        ok: true,
        sessions: [{
          id: "ses-live-1",
          title: "London Live Room",
          meetingProvider: "google_meet",
          googleMeetUri: "https://meet.google.com/abc-defg-hij",
          status: "LIVE",
        }],
      }));
      return;
    }
    if (u.pathname === "/api/community") {
      let rawBody = "";
      for await (const ch of req) rawBody += ch;
      let parsedBody = {};
      if (rawBody) { try { parsedBody = JSON.parse(rawBody); } catch {} }
      const fakeReq = { method: req.method, url: req.url, headers: req.headers, body: parsedBody };
      let code = 200;
      const fakeRes = {
        setHeader(k, v) { res.setHeader(k, v); },
        getHeader(k) { return res.getHeader(k); },
        status(c) { code = c; return this; },
        json(d) { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(d)); return this; },
        end() { res.writeHead(code); res.end(); return this; },
      };
      await communityHandler(fakeReq, fakeRes);
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, executablePath: chromePath, args: ["--no-sandbox"] });
  try {
    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    await ctx1.addCookies([{ name: "nt_session", value: decodeURIComponent(cAlice.split("=")[1]), url: baseUrl }]);
    await ctx2.addCookies([{ name: "nt_session", value: decodeURIComponent(cBob.split("=")[1]), url: baseUrl }]);
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();
    const p1Errors = [];
    p1.on("console", (m) => { if (m.type() === "error") p1Errors.push(m.text()); });
    p1.on("pageerror", (e) => p1Errors.push(e.message));

    let sessionsReqCount = 0;
    await p1.route("**/api/sessions", async (route) => {
      sessionsReqCount += 1;
      await route.continue();
    });

    await p1.goto(`${baseUrl}/#community`, { waitUntil: "domcontentloaded" });
    await p2.goto(`${baseUrl}/#community`, { waitUntil: "domcontentloaded" });
    try {
      await p1.waitForSelector("#mi:not([disabled])", { timeout: 6000 });
    } catch (err) {
      const dbg = await p1.evaluate(() => ({
        U,
        me: commState.me,
        err: commState.error,
        chLen: commState.channels.length,
        miDis: document.getElementById("mi")?.disabled,
        banner: document.getElementById("commBannerWrap")?.textContent,
      }));
      throw new Error(`p1 #mi disabled: ${JSON.stringify(dbg)} | errors=${JSON.stringify(p1Errors)}`);
    }
    await p2.waitForSelector("#mi:not([disabled])", { timeout: 6000 });

    // Live class room should load with Google Meet info and cache across channel switches
    await p1.waitForFunction(() => document.querySelector(".dc-vc-top")?.textContent?.includes("London Live Room"));

    // Focus composer and type draft while polling & receiving message from p2
    await p1.focus("#mi");
    await p1.fill("#mi", "Draft while polling");
    const composerIdentityBefore = await p1.evaluate(() => {
      window.__origMi = document.getElementById("mi");
      window.__appRedraws = 0;
      const obs = new MutationObserver((muts) => {
        for (const m of muts) {
          if (m.target.id === "app") window.__appRedraws += 1;
        }
      });
      obs.observe(document.getElementById("app"), { childList: true });
      return true;
    });
    assert(composerIdentityBefore, "Failed to attach observer");

    const uniqueMsg = `Cross-browser live hello ${Date.now()}`;
    await p2.fill("#mi", uniqueMsg);
    await p2.click("#csd");
    await p1.waitForFunction((t) => document.querySelector("#ms")?.textContent?.includes(t), uniqueMsg, { timeout: 6000 });

    // Verify composer element identity, focus, typed draft, and zero full #app redraws!
    const stability = await p1.evaluate(() => ({
      sameComposerNode: document.getElementById("mi") === window.__origMi,
      stillFocused: document.activeElement === window.__origMi,
      draftValue: document.getElementById("mi")?.value,
      appRedraws: window.__appRedraws,
    }));
    assert(stability.sameComposerNode, "Composer DOM node was recreated during polling!");
    assert(stability.stillFocused, "Composer lost focus during polling!");
    assert(stability.draftValue === "Draft while polling", `Typed draft lost: ${stability.draftValue}`);
    assert(stability.appRedraws === 0, `Full #app DOM redraw occurred (${stability.appRedraws})!`);

    // Repeated channel switching should not recreate composer or re-fetch /api/sessions
    await p1.click('[data-ch="announcements"]');
    await p1.waitForFunction(() => document.getElementById("commHdrTitle")?.textContent === "announcements");
    await p1.click('[data-ch="setups"]');
    await p1.waitForFunction(() => document.getElementById("commHdrTitle")?.textContent === "setups");
    await p1.click('[data-ch="general"]');
    await p1.waitForFunction(() => document.getElementById("commHdrTitle")?.textContent === "general");
    const afterSwitchSameNode = await p1.evaluate(() => document.getElementById("mi") === window.__origMi);
    assert(afterSwitchSameNode, "Channel switching recreated #app / composer!");
    assert(sessionsReqCount === 1, `Expected 1 cached /api/sessions call, got ${sessionsReqCount}`);

    // Mobile & Desktop overflow checks
    for (const vp of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) {
      await p1.setViewportSize(vp);
      const ov = await p1.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert(!ov, `Community horizontal overflow at ${vp.width}x${vp.height}`);
    }
    assert(p1Errors.length === 0, `Console/page errors in Community E2E: ${p1Errors.join("; ")}`);

    // Refresh p2 and confirm persistence
    await p2.reload({ waitUntil: "domcontentloaded" });
    await p2.waitForFunction((t) => document.querySelector("#ms")?.textContent?.includes(t), uniqueMsg, { timeout: 6000 });
  } finally {
    await browser.close();
    server.close();
  }
}

console.log("TEST 12: Ably MAU server identity (?clientType=server) & token capabilities");
{
  const prevKey = process.env.ABLY_API_KEY;
  const prevRest = process.env.ABLY_REST_URL;
  process.env.ABLY_API_KEY = "testApp.testKey:testSecret123456";
  process.env.ABLY_REST_URL = "https://mock-ably.local";
  const ablyCalls = [];
  const origF = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const s = String(url);
    if (s.startsWith("https://mock-ably.local")) {
      const body = init?.body ? JSON.parse(init.body) : {};
      ablyCalls.push({ url: s, body });
      if (s.includes("/requestToken")) {
        return new Response(JSON.stringify({ token: "mock-ably-token", expires: Date.now() + 3600000 }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (s.includes("/messages")) {
        if (!s.includes("clientType=server")) {
          return new Response(JSON.stringify({ error: { code: 40169, message: "Missing clientType=server" } }), { status: 401, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ channel: "ok" }), { status: 201, headers: { "content-type": "application/json" } });
      }
    }
    return origF(url, init);
  };
  try {
    // Token issuance preserves user clientId and keeps message channels subscribe-only
    const tokRes = await callApi({ method: "GET", query: { action: "realtime-token" }, cookie: cAlice });
    assert(tokRes.status === 200 && tokRes.body.ok && tokRes.body.enabled, "realtime-token failed");
    const reqTokCall = ablyCalls.find((c) => c.url.includes("/requestToken"));
    assert(reqTokCall && reqTokCall.body.clientId === alice.id, "tokenRequest must retain authenticated user clientId");
    const cap = JSON.parse(reqTokCall.body.capability || "{}");
    assert(JSON.stringify(cap["nt:comm:general"]) === JSON.stringify(["subscribe"]), "Message channel must be subscribe-only for browser clients");
    assert(JSON.stringify(cap["nt:comm:announcements"]) === JSON.stringify(["subscribe"]), "Announcements message channel must be subscribe-only");
    assert(JSON.stringify(cap["nt:comm:typing:general"]) === JSON.stringify(["subscribe", "publish"]), "Writable typing channel must allow subscribe+publish");
    assert(JSON.stringify(cap["nt:comm:typing:announcements"]) === JSON.stringify(["subscribe"]), "Read-only typing channel must be subscribe-only for members");

    // Server message publish & typing publish MUST pass ?clientType=server (no 40169)
    const msgRes = await callApi({
      method: "POST",
      query: { action: "send" },
      cookie: cAlice,
      body: { channel: "general", text: "MAU server identity test", clientMsgId: "mau-msg-1" },
    });
    assert(msgRes.status === 201 && msgRes.body.ok, "send failed");
    const typRes = await callApi({
      method: "POST",
      query: { action: "typing" },
      cookie: cAlice,
      body: { channel: "general", typing: true },
    });
    assert(typRes.status === 200 && typRes.body.ok, "typing failed");
    await new Promise((r) => setTimeout(r, 30));

    const msgPub = ablyCalls.find((c) => c.url.includes("/channels/nt%3Acomm%3Ageneral/messages"));
    const typPub = ablyCalls.find((c) => c.url.includes("/channels/nt%3Acomm%3Atyping%3Ageneral/messages"));
    assert(msgPub && msgPub.url.includes("clientType=server"), `Message publish missing ?clientType=server: ${msgPub?.url}`);
    assert(typPub && typPub.url.includes("clientType=server"), `Typing publish missing ?clientType=server: ${typPub?.url}`);
  } finally {
    globalThis.fetch = origF;
    if (prevKey === undefined) delete process.env.ABLY_API_KEY; else process.env.ABLY_API_KEY = prevKey;
    if (prevRest === undefined) delete process.env.ABLY_REST_URL; else process.env.ABLY_REST_URL = prevRest;
  }
}

console.log("COMMUNITY REAL-TIME & SECURITY TESTS PASSED");
