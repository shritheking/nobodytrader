// Real-time multi-user Community API backed by Upstash Redis.
// Supports channels, role-based access, persistent messages, pagination,
// replies, reactions, edits/deletions, mentions, search, member presence,
// moderation (mute/ban/audit), unread/mention notifications, and polling sync.

import { createHmac } from "node:crypto";
import { put as blobPut, get as blobGet } from "@vercel/blob";
import { generateClientTokenFromReadWriteToken } from "@vercel/blob/client";
import {
  authPayload,
  bodyErrorResponse,
  cors,
  currentUser,
  kv as redisKv,
  kvConfigured,
  kvMget as redisKvMget,
  notConfigured,
  randomUUID,
  readBody,
  requireTrustedOrigin,
  roleForEmail,
  withKvLock as redisWithKvLock,
} from "./_workspace.js";
import { dbConfigured, dbNotConfiguredResponse } from "./_db.js";
import {
  issueSupabaseRealtimeToken,
  publishSupabaseRealtimeEvent,
  realtimeProvider,
} from "./_supa_realtime.js";
import { communityKv, communityKvMget, withCommunityLock } from "./_community_supa_store.js";
import { commPreflightAtomic, getCommRequestContextAtomic } from "./_supabase_repo.js";

function useSupabaseBackend() {
  return String(process.env.DATA_BACKEND || "").trim().toLowerCase() === "supabase";
}

function kv(command) {
  return useSupabaseBackend() ? communityKv(command) : redisKv(command);
}

function kvMget(keys) {
  return useSupabaseBackend() ? communityKvMget(keys) : redisKvMget(keys);
}

function withKvLock(lockKey, fn, opts) {
  return useSupabaseBackend() ? withCommunityLock(lockKey, fn) : redisWithKvLock(lockKey, fn, opts);
}

export const config = { api: { bodyParser: false } };

export const CHANNELS = {
  announcements: {
    id: "announcements",
    group: "info",
    label: "announcements",
    description: "Official mentor & admin announcements",
    readRoles: ["member", "moderator", "mentor", "admin"],
    writeRoles: ["mentor", "admin"],
    restrictedTiers: null,
  },
  rules: {
    id: "rules",
    group: "info",
    label: "rules",
    description: "Community guidelines and risk rules",
    readRoles: ["member", "moderator", "mentor", "admin"],
    writeRoles: ["mentor", "admin"],
    restrictedTiers: null,
  },
  general: {
    id: "general",
    group: "trading",
    label: "general",
    description: "General market discussion",
    readRoles: ["member", "moderator", "mentor", "admin"],
    writeRoles: ["member", "moderator", "mentor", "admin"],
    restrictedTiers: null,
  },
  setups: {
    id: "setups",
    group: "trading",
    label: "setups",
    description: "Chart setups & liquidity analysis",
    readRoles: ["member", "moderator", "mentor", "admin"],
    writeRoles: ["member", "moderator", "mentor", "admin"],
    restrictedTiers: null,
  },
  signals: {
    id: "signals",
    group: "trading",
    label: "signals",
    description: "Premium & mentor trade ideas (educational)",
    readRoles: ["member", "moderator", "mentor", "admin"],
    writeRoles: ["moderator", "mentor", "admin"],
    restrictedTiers: ["Premium", "VIP"],
  },
  psychology: {
    id: "psychology",
    group: "trading",
    label: "psychology",
    description: "Trading discipline, mindset & journaling",
    readRoles: ["member", "moderator", "mentor", "admin"],
    writeRoles: ["member", "moderator", "mentor", "admin"],
    restrictedTiers: null,
  },
};

const ALLOWED_EMOJIS = new Set(["👍", "❤️", "😂", "🔥", "👏", "😮", "😢", "🎯", "📈", "📉", "💡"]);
const PRESENCE_TTL_MS = 45_000;
const PRESENCE_IDLE_TTL_MS = 120_000;
const EVENT_WINDOW = 300;
const DEFAULT_MAX_CHANNEL_IDS = 1000;
const MAX_MESSAGE_LEN = 2000;
const MAX_SEARCH_LEN = 100;

function maxChannelIds() {
  const v = Number(process.env.COMM_MAX_CHANNEL_IDS || DEFAULT_MAX_CHANNEL_IDS);
  return Number.isFinite(v) && v >= 1 ? Math.floor(v) : DEFAULT_MAX_CHANNEL_IDS;
}

const PUSH_AND_TRIM_LUA = `
redis.call('SET', KEYS[2], ARGV[1])
local len = redis.call('RPUSH', KEYS[1], ARGV[2])
local maxLen = tonumber(ARGV[3])
if len > maxLen then
  local overflow = len - maxLen
  local evicted = redis.call('LRANGE', KEYS[1], 0, overflow - 1)
  redis.call('LTRIM', KEYS[1], overflow, -1)
  return evicted
end
return {}
`;

const K_SEQ = "nt:comm:seq";
const K_EVENTS = "nt:comm:events";
const K_MEMBERS = "nt:comm:members";
const K_MOD_ROLES = "nt:comm:mod_roles";
const K_BANS = "nt:comm:bans";
const K_MUTES = "nt:comm:mutes";
const K_MEMBERSHIPS = "nt:comm:memberships";
const COMM_RULES_VERSION = "2026.1";
const kUploadPending = (id) => `nt:comm:up:${id}`;
const K_AUDIT = "nt:comm:audit";
const K_PRESENCE = "nt:comm:presence";
const K_SEEDED = "nt:comm:seeded";
const kChIds = (ch) => `nt:comm:ch:${ch}:ids`;
const kChLastSeq = (ch) => `nt:comm:ch:${ch}:last_seq`;
const kMsg = (id) => `nt:comm:msg:${id}`;
const kRead = (uid) => `nt:comm:read:${uid}`;
const kTyping = (channelId) => `nt:comm:typing:${channelId}`;
const TYPING_TTL_MS = 4500;
const TYPING_REDIS_EX_SEC = 6;

async function setEphemeralTyping(channelId, user, isTyping) {
  try {
    const key = kTyping(channelId);
    if (!isTyping) {
      await kv(["HDEL", key, user.id]);
      return;
    }
    const payload = JSON.stringify({
      userId: user.id,
      handle: String(user.handle || "").slice(0, 48),
      name: String(user.name || "Trader").slice(0, 64),
      expiresAt: Date.now() + TYPING_TTL_MS,
    });
    await Promise.all([
      kv(["HSET", key, user.id, payload]),
      kv(["EXPIRE", key, String(TYPING_REDIS_EX_SEC)]),
    ]);
  } catch { /* typing is ephemeral best-effort */ }
}

async function getEphemeralTyping(channelId, excludeUserId) {
  try {
    const raw = await kv(["HGETALL", kTyping(channelId)]);
    if (!raw) return [];
    const now = Date.now();
    const out = [];
    const pairs = Array.isArray(raw)
      ? raw.reduce((acc, v, i, a) => (i % 2 === 0 ? (acc.push([v, a[i + 1]]), acc) : acc), [])
      : Object.entries(raw);
    for (const [uid, val] of pairs) {
      if (!val || uid === excludeUserId) continue;
      let parsed = null;
      try { parsed = typeof val === "string" ? JSON.parse(val) : val; } catch { continue; }
      if (!parsed || !parsed.userId || parsed.userId === excludeUserId) continue;
      if (Number(parsed.expiresAt || 0) <= now) continue;
      out.push({
        userId: String(parsed.userId),
        handle: String(parsed.handle || ""),
        name: String(parsed.name || "Trader"),
        expiresAt: Number(parsed.expiresAt),
      });
    }
    return out;
  } catch {
    return [];
  }
}
const kMentions = (uid) => `nt:comm:mentions:${uid}`;
const kAttachment = (id) => `nt:comm:att:${id}`;
const kAvatarMeta = (uid) => `nt:comm:avatar:${uid}`;

function sanitizeText(raw, maxLen) {
  return String(raw ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim()
    .slice(0, maxLen);
}

function avatarColorFor(seed) {
  const palette = ["#d97706", "#0284c7", "#059669", "#7c3aed", "#0d9488", "#e11d48", "#4f46e5", "#0ea5e9"];
  let h = 0;
  const s = String(seed || "trader");
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

function displayRoleLabel(role) {
  if (role === "admin" || role === "mentor") return "Mentor";
  if (role === "moderator") return "Mod";
  return "Member";
}

async function resolveCommunityRole(user) {
  if (!user) return "member";
  if (user.role === "admin" || user.role === "mentor") return user.role;
  const modOverride = await kv(["HGET", K_MOD_ROLES, user.id]).catch(() => null);
  if (modOverride === "moderator") return "moderator";
  return "member";
}

function isModOrHigher(role) {
  return role === "moderator" || role === "mentor" || role === "admin";
}

function isMentorOrAdmin(role) {
  return role === "mentor" || role === "admin";
}

function canReadChannel(channelId, role, tier) {
  const ch = CHANNELS[channelId];
  if (!ch) return false;
  if (!ch.readRoles.includes(role)) return false;
  if (ch.restrictedTiers && !isModOrHigher(role)) {
    return ch.restrictedTiers.includes(String(tier || "Free"));
  }
  return true;
}

function canWriteChannel(channelId, role, tier) {
  const ch = CHANNELS[channelId];
  if (!ch) return false;
  if (!canReadChannel(channelId, role, tier)) return false;
  return ch.writeRoles.includes(role);
}

async function checkRateLimit(userId, action, maxCount, windowSec) {
  const limit = Number(process.env[`COMM_RATE_${action.toUpperCase()}`] || maxCount);
  const key = `nt:comm:rl:${action}:${userId}`;
  const count = Number(await kv(["INCR", key]));
  if (count === 1) await kv(["EXPIRE", key, windowSec]);
  return count <= limit;
}

async function getBanRecord(userId) {
  const raw = await kv(["HGET", K_BANS, userId]);
  if (!raw) return null;
  try {
    const rec = JSON.parse(raw);
    if (rec.expiresAt && Date.now() > Number(rec.expiresAt)) {
      await kv(["HDEL", K_BANS, userId]);
      return null;
    }
    return rec;
  } catch {
    return null;
  }
}

async function getMembershipRecord(userId, role = "member") {
  const raw = await kv(["HGET", K_MEMBERSHIPS, userId]);
  if (raw) {
    try {
      const rec = JSON.parse(raw);
      return {
        status: rec.status || "active",
        joined: rec.status === "active",
        rulesVersion: rec.rulesVersion || COMM_RULES_VERSION,
        acceptedRulesAt: rec.acceptedRulesAt || null,
        joinedAt: rec.joinedAt || null,
      };
    } catch { /* fallback */ }
  }
  if (isMentorOrAdmin(role)) {
    return { status: "active", joined: true, rulesVersion: COMM_RULES_VERSION, acceptedRulesAt: null, joinedAt: null };
  }
  return { status: "none", joined: false, rulesVersion: COMM_RULES_VERSION, acceptedRulesAt: null, joinedAt: null };
}

async function getMuteRecord(userId) {
  const raw = await kv(["HGET", K_MUTES, userId]);
  if (!raw) return null;
  try {
    const rec = JSON.parse(raw);
    if (rec.expiresAt && Date.now() > Number(rec.expiresAt)) {
      await kv(["HDEL", K_MUTES, userId]);
      return null;
    }
    return rec;
  } catch {
    return null;
  }
}

async function hgetallMap(key) {
  const raw = await kv(["HGETALL", key]);
  const out = {};
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i += 2) out[raw[i]] = raw[i + 1];
  } else if (raw && typeof raw === "object") {
    Object.assign(out, raw);
  }
  return out;
}

function computePresenceStatus(pres, now = Date.now()) {
  if (!pres || typeof pres !== "object") return { online: false, status: "offline", channel: null, lastSeen: null };
  const tabs = pres.tabs && typeof pres.tabs === "object" ? pres.tabs : null;
  let bestState = "offline";
  let bestLastSeen = Number(pres.lastSeen || 0);
  let bestChannel = pres.channel || "general";
  if (tabs) {
    let newestOnline = 0;
    let newestIdle = 0;
    for (const t of Object.values(tabs)) {
      if (!t || typeof t !== "object") continue;
      const ls = Number(t.lastSeen || 0);
      const age = now - ls;
      if (age <= PRESENCE_TTL_MS && t.state !== "idle") {
        if (ls > newestOnline) {
          newestOnline = ls;
          bestState = "online";
          bestChannel = t.channel || bestChannel;
        }
      } else if (age <= PRESENCE_IDLE_TTL_MS) {
        if (ls > newestIdle && bestState !== "online") {
          newestIdle = ls;
          bestState = "idle";
          bestChannel = t.channel || bestChannel;
        }
      }
      if (ls > bestLastSeen) bestLastSeen = ls;
    }
  } else {
    const age = now - bestLastSeen;
    if (age <= PRESENCE_TTL_MS && pres.state !== "idle") bestState = "online";
    else if (age <= PRESENCE_IDLE_TTL_MS) bestState = "idle";
  }
  return {
    online: bestState !== "offline",
    status: bestState,
    channel: bestState !== "offline" ? bestChannel : null,
    lastSeen: bestLastSeen || null,
  };
}

async function upsertMemberAndPresence(user, role, channelId, opts = {}) {
  const now = Date.now();
  const safeChannel = CHANNELS[channelId] ? channelId : "general";
  const tabId = sanitizeText(opts.tabId || "default", 48) || "default";
  const tabState = opts.state === "idle" ? "idle" : "online";
  const member = {
    id: user.id,
    name: String(user.name || "Trader"),
    handle: String(user.handle || ""),
    role,
    roleLabel: displayRoleLabel(role),
    tier: String(user.tier || "Free"),
    avatarColor: avatarColorFor(user.id || user.name),
    avatarUrl: String(user.avatarUrl || ""),
    joinedAt: user.createdAt || new Date().toISOString(),
  };

  let existingTabs = {};
  let prevStatus = "offline";
  try {
    const prevRaw = await kv(["HGET", K_PRESENCE, user.id]);
    if (prevRaw) {
      const prevPres = JSON.parse(prevRaw);
      prevStatus = computePresenceStatus(prevPres, now).status;
      if (prevPres.tabs && typeof prevPres.tabs === "object") {
        for (const [tid, t] of Object.entries(prevPres.tabs)) {
          if (t && now - Number(t.lastSeen || 0) <= PRESENCE_IDLE_TTL_MS) {
            existingTabs[tid] = t;
          }
        }
      }
    }
  } catch { /* ignore */ }

  existingTabs[tabId] = { channel: safeChannel, state: tabState, lastSeen: now };
  const presence = {
    userId: user.id,
    channel: safeChannel,
    state: tabState,
    lastSeen: now,
    tabs: existingTabs,
  };
  const nextStatus = computePresenceStatus(presence, now).status;
  const writes = [kv(["HSET", K_PRESENCE, user.id, JSON.stringify(presence)])];
  if (!opts.skipMemberWrite) {
    writes.push(kv(["HSET", K_MEMBERS, user.id, JSON.stringify(member)]));
  }
  await Promise.all(writes);
  if (prevStatus !== nextStatus && opts.broadcast !== false) {
    publishRealtimeEvent({
      seq: Date.now(),
      type: "presence",
      channel: "general",
      userId: user.id,
      status: nextStatus,
      online: nextStatus !== "offline",
    }).catch(() => {});
  }
  return { ...member, presenceStatus: nextStatus };
}

async function removePresenceTab(userId, tabId) {
  const now = Date.now();
  const safeTab = sanitizeText(tabId || "default", 48) || "default";
  let prevPres = null;
  try {
    const raw = await kv(["HGET", K_PRESENCE, userId]);
    if (raw) prevPres = JSON.parse(raw);
  } catch { prevPres = null; }
  if (!prevPres) return { online: false, status: "offline" };
  const nextTabs = {};
  if (prevPres.tabs && typeof prevPres.tabs === "object") {
    for (const [tid, t] of Object.entries(prevPres.tabs)) {
      if (tid === safeTab) continue;
      if (t && now - Number(t.lastSeen || 0) <= PRESENCE_IDLE_TTL_MS) {
        nextTabs[tid] = t;
      }
    }
  }
  const hasTabs = Object.keys(nextTabs).length > 0;
  if (!hasTabs) {
    await kv(["HDEL", K_PRESENCE, userId]);
    publishRealtimeEvent({ seq: Date.now(), type: "presence", channel: "general", userId, status: "offline", online: false }).catch(() => {});
    return { online: false, status: "offline" };
  }
  const nextPres = { ...prevPres, tabs: nextTabs };
  const st = computePresenceStatus(nextPres, now);
  await kv(["HSET", K_PRESENCE, userId, JSON.stringify(nextPres)]);
  return st;
}

let _commSeedCache = { url: "", ts: 0 };

async function ensureCommunitySeeded() {
  const kvUrl = process.env.KV_REST_API_URL?.trim() || "";
  if (_commSeedCache.url === kvUrl && Date.now() - _commSeedCache.ts < 60_000) return;
  const seeded = await kv(["GET", K_SEEDED]);
  if (seeded === "1") {
    _commSeedCache = { url: kvUrl, ts: Date.now() };
    return;
  }
  await withKvLock("nt:comm:lock:seed", async () => {
    if ((await kv(["GET", K_SEEDED])) === "1") {
      _commSeedCache = { url: kvUrl, ts: Date.now() };
      return;
    }
    const starter = [
      {
        channel: "announcements",
        text: "Welcome to the NobodyTrader Community. Read #rules before posting.",
      },
      {
        channel: "rules",
        text: "1. Be respectful. 2. No unauthorized signal selling or spam. 3. Educational discussion only — manage your own risk.",
      },
    ];
    for (const item of starter) {
      const seq = Number(await kv(["INCR", K_SEQ]));
      const id = `cmsg-seed-${item.channel}`;
      const msg = {
        id,
        channel: item.channel,
        userId: "system-mentor",
        authorName: "Mr Nobody",
        authorHandle: "@mrnobody",
        authorRole: "mentor",
        authorRoleLabel: "Mentor",
        authorTier: "VIP",
        avatarColor: "#d97706",
        text: item.text,
        replyTo: null,
        mentions: [],
        reactions: {},
        editedAt: null,
        deletedAt: null,
        deletedBy: null,
        createdAt: new Date().toISOString(),
        seq,
      };
      await Promise.all([
        kv(["SET", kMsg(id), JSON.stringify(msg)]),
        kv(["RPUSH", kChIds(item.channel), id]),
        kv(["SET", kChLastSeq(item.channel), String(seq)]),
      ]);
    }
    await kv(["SET", K_SEEDED, "1"]);
    _commSeedCache = { url: kvUrl, ts: Date.now() };
  });
}

const ABLY_CHANNEL_PREFIX = "nt:comm:";

function parseAblyConfig() {
  const raw = String(process.env.ABLY_API_KEY || "").trim();
  const colonIdx = raw.indexOf(":");
  if (!raw || colonIdx <= 0 || colonIdx === raw.length - 1) return null;
  const keyName = raw.slice(0, colonIdx);
  const keySecret = raw.slice(colonIdx + 1);
  const restUrl = String(process.env.ABLY_REST_URL || "https://rest.ably.io").replace(/\/+$/, "");
  const wsUrl = String(process.env.ABLY_WS_URL || "wss://realtime.ably.io").replace(/\/+$/, "");
  return { raw, keyName, keySecret, restUrl, wsUrl };
}

function ablyChannelName(channelId) {
  return `${ABLY_CHANNEL_PREFIX}${channelId}`;
}

function permittedChannelsFor(role, tier) {
  return Object.keys(CHANNELS).filter((id) => canReadChannel(id, role, tier));
}

const ABLY_TYPING_PREFIX = "nt:comm:typing:";
function ablyTypingChannelName(channelId) {
  return `${ABLY_TYPING_PREFIX}${channelId}`;
}

function buildAblyCapability(permittedChannels, writableChannels = []) {
  const cap = {};
  const writableSet = new Set(writableChannels);
  for (const id of permittedChannels) {
    cap[ablyChannelName(id)] = ["subscribe"];
    cap[ablyTypingChannelName(id)] = writableSet.has(id) ? ["subscribe", "publish"] : ["subscribe"];
  }
  return JSON.stringify(cap);
}

async function issueAblyToken(user, role) {
  const cfg = parseAblyConfig();
  if (!cfg) return { enabled: false, reason: "realtime_not_configured" };
  const channels = permittedChannelsFor(role, user.tier);
  if (!channels.length) return { enabled: false, reason: "no_permitted_channels" };
  const writableChannels = channels.filter((id) => canWriteChannel(id, role, user.tier));

  const ttl = 3600 * 1000;
  const timestamp = Date.now();
  const nonce = randomUUID().replace(/-/g, "").slice(0, 16);
  const clientId = String(user.id);
  const capability = buildAblyCapability(channels, writableChannels);
  const signText = `${cfg.keyName}\n${ttl}\n${capability}\n${clientId}\n${timestamp}\n${nonce}\n`;
  const mac = createHmac("sha256", cfg.keySecret).update(signText, "utf8").digest("base64");

  const tokenReq = { keyName: cfg.keyName, ttl, capability, clientId, timestamp, nonce, mac };
  const resp = await fetch(`${cfg.restUrl}/keys/${encodeURIComponent(cfg.keyName)}/requestToken`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(tokenReq),
    signal: AbortSignal.timeout(3000),
  });
  if (!resp.ok) {
    return { enabled: false, reason: "provider_token_error", status: resp.status };
  }
  const details = await resp.json();
  if (!details || !details.token) {
    return { enabled: false, reason: "provider_token_invalid" };
  }
  return {
    enabled: true,
    provider: "ably",
    wsUrl: cfg.wsUrl,
    token: details.token,
    expires: Number(details.expires || timestamp + ttl),
    channels,
    typingChannels: writableChannels,
    channelPrefix: ABLY_CHANNEL_PREFIX,
    typingPrefix: ABLY_TYPING_PREFIX,
  };
}

function runInBackground(promise) {
  const p = Promise.resolve(promise).catch(() => {});
  try {
    const ctxSym = Symbol.for("@vercel/request-context");
    const wu = globalThis[ctxSym]?.get?.()?.waitUntil;
    if (typeof wu === "function") {
      wu(p);
      return;
    }
  } catch { /* ignore */ }
}

async function publishAblyEvent(ev) {
  const cfg = parseAblyConfig();
  if (!cfg || !ev || !ev.channel) return false;
  const auth = Buffer.from(cfg.raw, "utf8").toString("base64");
  const chName = encodeURIComponent(ev.type === "typing" ? ablyTypingChannelName(ev.channel) : ablyChannelName(ev.channel));
  const payload = JSON.stringify({
    name: String(ev.type || "event"),
    id: `seq-${ev.seq}`,
    data: ev,
  });
  const t0 = performance.now();
  let lastStatus = null;
  let lastAblyCode = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const resp = await fetch(`${cfg.restUrl}/channels/${chName}/messages?clientType=server`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/json",
        },
        body: payload,
        signal: AbortSignal.timeout(1200),
      });
      if (resp.ok) {
        const ablyMs = Math.round(performance.now() - t0);
        if (ablyMs > 400) console.log("[comm:perf]", JSON.stringify({ stage: "ably_publish", type: ev.type, ablyMs }));
        return true;
      }
      lastStatus = resp.status;
      try {
        const errBody = await resp.json();
        if (errBody && errBody.error && errBody.error.code != null) lastAblyCode = errBody.error.code;
      } catch { /* ignore */ }
      if (resp.status >= 400 && resp.status < 500) break;
    } catch { /* retry once on transient network/timeout */ }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 250));
  }
  console.log("[comm:perf]", JSON.stringify({ stage: "ably_publish_failed", type: ev.type, status: lastStatus, ablyCode: lastAblyCode, ablyMs: Math.round(performance.now() - t0) }));
  return false;
}

async function issueRealtimeToken(user, role) {
  if (realtimeProvider() === "supabase") {
    const channels = permittedChannelsFor(role, user.tier);
    const writableChannels = channels.filter((id) => canWriteChannel(id, role, user.tier));
    return issueSupabaseRealtimeToken({ user, role, channels, writableChannels });
  }
  return issueAblyToken(user, role);
}

async function publishRealtimeEvent(ev) {
  if (realtimeProvider() === "supabase") {
    return publishSupabaseRealtimeEvent(ev);
  }
  return publishAblyEvent(ev);
}

async function appendEvent(ev, opts = {}) {
  if (!opts.skipRedisEvent) {
    const raw = JSON.stringify(ev);
    await Promise.all([
      kv(["LPUSH", K_EVENTS, raw]),
      kv(["LTRIM", K_EVENTS, 0, EVENT_WINDOW - 1]),
    ]);
  }
  runInBackground(publishRealtimeEvent(ev));
}

function publicMessage(msg) {
  if (!msg) return null;
  const isDeleted = Boolean(msg.deletedAt);
  const reactionsSummary = {};
  if (!isDeleted) {
    for (const [emoji, users] of Object.entries(msg.reactions || {})) {
      if (Array.isArray(users) && users.length) {
        reactionsSummary[emoji] = users;
      }
    }
  }
  return {
    id: msg.id,
    clientMsgId: msg.clientMsgId || "",
    channel: msg.channel,
    userId: msg.userId,
    authorName: msg.authorName,
    authorHandle: msg.authorHandle || "",
    authorRole: msg.authorRole || "member",
    authorRoleLabel: msg.authorRoleLabel || displayRoleLabel(msg.authorRole),
    authorTier: msg.authorTier || "Free",
    avatarColor: msg.avatarColor || avatarColorFor(msg.userId),
    authorAvatarUrl: msg.authorAvatarUrl || "",
    text: isDeleted ? "" : msg.text,
    attachment: isDeleted ? null : (msg.attachment || null),
    replyTo: isDeleted ? null : (msg.replyTo || null),
    mentions: isDeleted ? [] : (Array.isArray(msg.mentions) ? msg.mentions : []),
    reactions: reactionsSummary,
    editedAt: msg.editedAt || null,
    deleted: isDeleted,
    deletedAt: msg.deletedAt || null,
    deletedBy: msg.deletedBy || null,
    createdAt: msg.createdAt,
    seq: Number(msg.seq || 0),
  };
}

async function loadChannelMessages(channelId, limit = 50, beforeId = "") {
  const safeLimit = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(200, Math.floor(Number(limit)))) : 50;
  let slice = [];
  let hasMore = false;
  if (!beforeId) {
    const tailIds = await kv(["LRANGE", kChIds(channelId), -(safeLimit + 1), -1]);
    const ids = Array.isArray(tailIds) ? tailIds : [];
    hasMore = ids.length > safeLimit;
    slice = hasMore ? ids.slice(ids.length - safeLimit) : ids;
  } else {
    const allIds = await kv(["LRANGE", kChIds(channelId), 0, -1]);
    const ids = Array.isArray(allIds) ? allIds : [];
    const idx = ids.indexOf(beforeId);
    const endIdx = idx >= 0 ? idx : ids.length;
    const startIdx = Math.max(0, endIdx - safeLimit);
    slice = ids.slice(startIdx, endIdx);
    hasMore = startIdx > 0;
  }
  if (!slice.length) return { messages: [], hasMore: false };
  const raws = await kvMget(slice.map((id) => kMsg(id)));
  const messages = [];
  for (const raw of raws) {
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.deletedAt) continue;
      messages.push(publicMessage(parsed));
    } catch { /* ignore */ }
  }
  return { messages, hasMore };
}

async function extractMentions(text, membersMap) {
  const matches = [...String(text || "").matchAll(/@([a-zA-Z0-9_.-]{2,32})/g)].map((m) => m[1].toLowerCase());
  if (!matches.length) return [];
  const targets = new Set();
  for (const raw of Object.values(membersMap)) {
    try {
      const m = JSON.parse(raw);
      const handleClean = String(m.handle || "").replace(/^@/, "").toLowerCase();
      const firstWord = String(m.name || "").split(/\s+/)[0].toLowerCase();
      if (matches.includes(handleClean) || matches.includes(firstWord)) {
        targets.add(m.id);
      }
    } catch { /* ignore */ }
  }
  return [...targets];
}

async function buildDirectory(searchQ = "") {
  const [membersMap, presenceMap, bansMap, mutesMap] = await Promise.all([
    hgetallMap(K_MEMBERS),
    hgetallMap(K_PRESENCE),
    hgetallMap(K_BANS),
    hgetallMap(K_MUTES),
  ]);
  const now = Date.now();
  const q = String(searchQ || "").trim().toLowerCase();
  const list = [];
  for (const raw of Object.values(membersMap)) {
    try {
      const m = JSON.parse(raw);
      let pres = null;
      if (presenceMap[m.id]) {
        try { pres = JSON.parse(presenceMap[m.id]); } catch { pres = null; }
      }
      const pInfo = computePresenceStatus(pres, now);
      const banned = Boolean(bansMap[m.id]);
      const muted = Boolean(mutesMap[m.id]);
      if (q) {
        const hay = `${m.name} ${m.handle} ${m.roleLabel}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      list.push({
        id: m.id,
        name: m.name,
        handle: m.handle || "",
        role: m.role || "member",
        roleLabel: m.roleLabel || displayRoleLabel(m.role),
        tier: m.tier || "Free",
        avatarColor: m.avatarColor || avatarColorFor(m.id),
        avatarUrl: m.avatarUrl || "",
        online: pInfo.online,
        status: pInfo.status,
        channel: pInfo.channel,
        lastSeen: pInfo.lastSeen,
        muted,
        banned,
      });
    } catch { /* ignore */ }
  }
  list.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    const rank = { admin: 0, mentor: 0, moderator: 1, member: 2 };
    const ra = rank[a.role] ?? 2;
    const rb = rank[b.role] ?? 2;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });
  return list;
}

function mentionDedupKey(m) {
  if (!m || typeof m !== "object") return "";
  if (m.messageId) return `msg:${m.messageId}`;
  if (m.createdAt && m.fromName && m.preview != null) {
    return `leg:${m.channel || ""}|${m.fromName}|${m.createdAt}|${m.preview}`;
  }
  return m.id ? `id:${m.id}` : "";
}

async function computeUnread(userId, role, tier) {
  const checks = Object.keys(CHANNELS).filter((id) => canReadChannel(id, role, tier));
  const [readMap, lastSeqs, mentionsRaw] = await Promise.all([
    hgetallMap(kRead(userId)),
    checks.length ? kvMget(checks.map((id) => kChLastSeq(id))) : Promise.resolve([]),
    kv(["LRANGE", kMentions(userId), 0, 49]),
  ]);
  const unread = {};
  let hasNewAnnouncement = false;
  checks.forEach((id, idx) => {
    const chSeq = Number((Array.isArray(lastSeqs) ? lastSeqs[idx] : 0) || 0);
    const seenSeq = Number(readMap[id] || 0);
    const hasUnread = chSeq > seenSeq;
    unread[id] = hasUnread ? 1 : 0;
    if (id === "announcements" && hasUnread) hasNewAnnouncement = true;
  });
  const seenM = new Set();
  const mentions = (Array.isArray(mentionsRaw) ? mentionsRaw : []).map((r) => {
    try { return JSON.parse(r); } catch { return null; }
  }).filter((m) => {
    if (!m) return false;
    const key = mentionDedupKey(m);
    if (key && seenM.has(key)) return false;
    if (key) seenM.add(key);
    return true;
  });
  const unreadMentions = mentions.filter((m) => !m.read).length;
  return { unread, hasNewAnnouncement, unreadMentions, mentions: mentions.slice(0, 20) };
}

async function writeAuditLog(entry) {
  const record = { id: `audit-${randomUUID().slice(0, 8)}`, ...entry, createdAt: new Date().toISOString() };
  await kv(["LPUSH", K_AUDIT, JSON.stringify(record)]);
  await kv(["LTRIM", K_AUDIT, 0, 499]);
  return record;
}

function visibleChannelsFor(role, tier) {
  return Object.values(CHANNELS).map((ch) => ({
    id: ch.id,
    group: ch.group,
    label: ch.label,
    description: ch.description,
    locked: Boolean(ch.restrictedTiers),
    canRead: canReadChannel(ch.id, role, tier),
    canWrite: canWriteChannel(ch.id, role, tier),
  }));
}

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);
const AUDIO_MIMES = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg"]);

function hasValidMagicBytes(buf, mime) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  if (mime === "image/png") {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mime === "image/jpeg") {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === "image/webp") {
    return buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
  }
  if (mime === "audio/webm") {
    return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  }
  if (mime === "audio/ogg") {
    return buf.subarray(0, 4).toString("ascii") === "OggS";
  }
  if (mime === "audio/mp4") {
    return buf.subarray(4, 8).toString("ascii") === "ftyp";
  }
  if (mime === "audio/mpeg") {
    return (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
  }
  return false;
}

function hasBlobCredentials() {
  return Boolean(
    String(process.env.BLOB_READ_WRITE_TOKEN || "").trim() ||
    (String(process.env.VERCEL_OIDC_TOKEN || "").trim() && String(process.env.BLOB_STORE_ID || "").trim()),
  );
}

async function uploadToBlobStorage(pathname, buf, contentType) {
  if (!hasBlobCredentials()) {
    return { ok: false, error: "storage_not_configured", message: "Object storage (BLOB_READ_WRITE_TOKEN) is not configured." };
  }
  const cleanPath = pathname.replace(/^\/+/, "");
  const token = String(process.env.BLOB_READ_WRITE_TOKEN || "").trim() || undefined;

  // Test-only mock hook when BLOB_API_URL is explicitly overridden
  const customBase = String(process.env.BLOB_API_URL || "").trim().replace(/\/+$/, "");
  if (customBase) {
    const resp = await fetch(`${customBase}/${cleanPath}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token || "oidc"}`, "Content-Type": contentType, "x-vercel-blob-access": "private", "x-api-version": "7" },
      body: buf,
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) return { ok: false, error: "storage_upload_failed", message: "Failed to store media object." };
    const data = await resp.json().catch(() => ({}));
    if (!data?.url) return { ok: false, error: "storage_upload_failed", message: "Object storage did not return a valid URL." };
    return { ok: true, blobUrl: data.url, pathname: data.pathname || cleanPath, access: "private" };
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const accessMode = attempt === 0 ? "private" : "private";
      const blob = await blobPut(cleanPath, buf, {
        access: accessMode,
        contentType,
        addRandomSuffix: false,
        ...(token ? { token } : {}),
      });
      console.log("[comm:blob]", JSON.stringify({ stage: "upload_ok", access: accessMode, bytes: buf.length }));
      return { ok: true, blobUrl: blob.url, pathname: blob.pathname || cleanPath, access: accessMode };
    } catch (err) {
      const msg = String(err?.message || "");
      const code = String(err?.name || "BlobError");
      console.log("[comm:blob]", JSON.stringify({ stage: "upload_error", attempt, code }));
      if (/public/i.test(msg) && /private/i.test(msg)) {
        try {
          const pubBlob = await blobPut(cleanPath, buf, {
            access: "public",
            contentType,
            addRandomSuffix: false,
            ...(token ? { token } : {}),
          });
          console.log("[comm:blob]", JSON.stringify({ stage: "upload_ok", access: "public", bytes: buf.length }));
          return { ok: true, blobUrl: pubBlob.url, pathname: pubBlob.pathname || cleanPath, access: "public" };
        } catch (err2) {
          console.log("[comm:blob]", JSON.stringify({ stage: "upload_public_fallback_error", code: String(err2?.name || "BlobError") }));
        }
      }
      if (attempt === 0) await new Promise((r) => setTimeout(r, 250));
    }
  }
  return { ok: false, error: "storage_upload_failed", message: "Failed to store media object." };
}

async function readFromBlobStorage(blobUrlOrPath, access = "private") {
  const token = String(process.env.BLOB_READ_WRITE_TOKEN || "").trim() || undefined;
  const customBase = String(process.env.BLOB_API_URL || "").trim().replace(/\/+$/, "");
  if (customBase) {
    const resp = await fetch(blobUrlOrPath, {
      headers: { Authorization: `Bearer ${token || "oidc"}` },
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) return null;
    return Buffer.from(await resp.arrayBuffer());
  }
  const res = await blobGet(blobUrlOrPath, {
    access: access === "public" ? "public" : "private",
    ...(token ? { token } : {}),
  });
  if (!res || res.statusCode !== 200 || !res.stream) return null;
  return Buffer.from(await new Response(res.stream).arrayBuffer());
}

export default async function handler(req, res) {
  const reqStart = performance.now();
  cors(res, req);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (useSupabaseBackend()) {
    if (!dbConfigured()) return dbNotConfiguredResponse(res);
  } else if (!kvConfigured()) {
    return notConfigured(res);
  }
  if (!requireTrustedOrigin(req, res)) return;

  let user;
  let ban;
  let role;
  let mute;
  let membershipRaw;
  try {
    if (useSupabaseBackend()) {
      const payload = authPayload(req);
      if (!payload?.jti || !payload?.email) {
        return res.status(401).json({ ok: false, error: "unauthorized", message: "Sign in to access Community." });
      }
      const ctx = await getCommRequestContextAtomic(payload.jti, payload.email);
      if (!ctx || !ctx.user) {
        return res.status(401).json({ ok: false, error: "unauthorized", message: "Sign in to access Community." });
      }
      user = ctx.user;
      if (user.status === "suspended" || user.emailVerified === false || payload.tv !== user.tokenVersion) {
        return res.status(401).json({ ok: false, error: "unauthorized", message: "Sign in to access Community." });
      }
      const wantedRole = roleForEmail(user.email);
      if (user.role !== wantedRole) {
        user.role = wantedRole;
        const { supabaseAuthKv } = await import("./_auth_supa_store.js");
        await supabaseAuthKv(["SET", `nt:user:${user.email}`, JSON.stringify(user)]);
      }

      // Match resolveCommunityRole() semantics exactly
      if (user.role === "admin" || user.role === "mentor") role = user.role;
      else if (ctx.modRole === "moderator") role = "moderator";
      else role = "member";

      // Match getBanRecord() expiry semantics
      if (ctx.banRaw) {
        try {
          const rec = JSON.parse(ctx.banRaw);
          if (rec.expiresAt && Date.now() > Number(rec.expiresAt)) {
            await kv(["HDEL", K_BANS, user.id]);
            ban = null;
          } else {
            ban = rec;
          }
        } catch { ban = null; }
      } else {
        ban = null;
      }

      // Match getMuteRecord() expiry semantics
      if (ctx.muteRaw) {
        try {
          const rec = JSON.parse(ctx.muteRaw);
          if (rec.expiresAt && Date.now() > Number(rec.expiresAt)) {
            await kv(["HDEL", K_MUTES, user.id]);
            mute = null;
          } else {
            mute = rec;
          }
        } catch { mute = null; }
      } else {
        mute = null;
      }

      membershipRaw = ctx.membershipRaw || null;
      if (!ctx.seeded) {
        await ensureCommunitySeeded();
      }
    } else {
      user = await currentUser(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: "unauthorized", message: "Sign in to access Community." });
      }

      [ban, role, mute, membershipRaw] = await Promise.all([
        getBanRecord(user.id),
        resolveCommunityRole(user),
        getMuteRecord(user.id),
        kv(["HGET", K_MEMBERSHIPS, user.id]),
        ensureCommunitySeeded(),
      ]);
    }
  } catch (err) {
    console.error(
      useSupabaseBackend() ? "[community:db_error]" : "[community:kv_error]",
      String(err?.message || "unknown_error").slice(0, 80),
    );
    return res.status(502).json({
      ok: false,
      error: "store_unavailable",
      message: "Community backend could not reach its store. Please try again.",
    });
  }
  const authMs = Math.round(performance.now() - reqStart);
  let membership = null;
  if (membershipRaw) {
    try {
      const rec = JSON.parse(membershipRaw);
      membership = {
        status: rec.status || "active",
        joined: rec.status === "active",
        rulesVersion: rec.rulesVersion || COMM_RULES_VERSION,
        acceptedRulesAt: rec.acceptedRulesAt || null,
        joinedAt: rec.joinedAt || null,
      };
    } catch { membership = null; }
  }
  if (!membership) {
    membership = isMentorOrAdmin(role)
      ? { status: "active", joined: true, rulesVersion: COMM_RULES_VERSION, acceptedRulesAt: null, joinedAt: null }
      : { status: "none", joined: false, rulesVersion: COMM_RULES_VERSION, acceptedRulesAt: null, joinedAt: null };
  }
  if (ban || membership.status === "banned") {
    return res.status(403).json({
      ok: false,
      error: "community_banned",
      message: ban?.reason ? `Community access suspended: ${ban.reason}` : "Community access is suspended.",
    });
  }

  const url = new URL(req.url || "/", "http://localhost");
  const action = String(url.searchParams.get("action") || "state").trim();

  if (req.method === "GET" && action === "membership") {
    return res.status(200).json({ ok: true, rulesVersion: COMM_RULES_VERSION, membership });
  }

  const membershipExempt = (req.method === "GET" && action === "avatar") || (req.method === "POST" && (action === "join" || action === "upload-avatar" || action === "remove-avatar"));
  if (!membershipExempt && !membership.joined) {
    if (membership.status === "pending") {
      return res.status(403).json({ ok: false, error: "membership_pending", message: "Your Community membership is pending moderator approval.", membership });
    }
    return res.status(403).json({ ok: false, error: "membership_required", message: "Join the NobodyTrader Community and accept the rules to access channels.", membership });
  }

  if (action === "realtime-token" && (req.method === "GET" || req.method === "POST")) {
    if (req.method === "POST" && !requireTrustedOrigin(req)) {
      return res.status(403).json({ ok: false, error: "forbidden_origin", message: "Untrusted request origin." });
    }
    if (!(await checkRateLimit(user.id, "rt_token", 20, 60))) {
      return res.status(429).json({ ok: false, error: "rate_limited", message: "Too many realtime token requests." });
    }
    const rt = await issueRealtimeToken(user, role);
    if (!rt.enabled) {
      return res.status(200).json({
        ok: true,
        enabled: false,
        mode: "polling",
        reason: rt.reason || "realtime_unavailable",
      });
    }
    return res.status(200).json({ ok: true, ...rt });
  }

  if (req.method === "GET") {
    const channelId = String(url.searchParams.get("channel") || "general").trim();
    if (action === "media") {
      const attId = sanitizeText(url.searchParams.get("id") || "", 80);
      if (!attId) return res.status(400).json({ ok: false, error: "missing_id", message: "Attachment ID required." });
      const rawAtt = await kv(["GET", kAttachment(attId)]);
      if (!rawAtt) return res.status(404).json({ ok: false, error: "not_found", message: "Attachment not found." });
      const att = JSON.parse(rawAtt);
      if (att.channel && !canReadChannel(att.channel, role, user.tier)) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "No access to this attachment." });
      }
      const targetRef = att.blobUrl || att.pathname || att.url;
      const bytes = await readFromBlobStorage(targetRef, att.access || "private").catch(() => null);
      if (!bytes) return res.status(404).json({ ok: false, error: "media_not_found", message: "Media object unavailable." });
      res.setHeader("Content-Type", att.mime || "application/octet-stream");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Accept-Ranges", "bytes");
      const rangeHdr = String(req.headers?.range || "");
      const m = rangeHdr.match(/^bytes=(\d+)-(\d*)$/);
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Math.min(bytes.length - 1, Number(m[2])) : bytes.length - 1;
        if (start >= 0 && start <= end && end < bytes.length) {
          const slice = bytes.subarray(start, end + 1);
          res.setHeader("Content-Range", `bytes ${start}-${end}/${bytes.length}`);
          res.setHeader("Content-Length", String(slice.length));
          return res.status(206).end(slice);
        }
      }
      res.setHeader("Content-Length", String(bytes.length));
      return res.status(200).end(bytes);
    }

    if (action === "avatar") {
      const uid = sanitizeText(url.searchParams.get("uid") || "", 80);
      if (!uid) return res.status(400).json({ ok: false, error: "missing_uid", message: "User ID required." });
      const rawAv = await kv(["GET", kAvatarMeta(uid)]);
      if (!rawAv) return res.status(404).json({ ok: false, error: "not_found", message: "Avatar not found." });
      const av = JSON.parse(rawAv);
      const bytes = await readFromBlobStorage(av.blobUrl || av.pathname, av.access || "private").catch(() => null);
      if (!bytes) return res.status(404).json({ ok: false, error: "not_found", message: "Avatar object unavailable." });
      res.setHeader("Content-Type", av.mime || "image/jpeg");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Length", String(bytes.length));
      return res.status(200).end(bytes);
    }
    if (action === "channels") {
      const notif = await computeUnread(user.id, role, user.tier);
      return res.status(200).json({
        ok: true,
        channels: visibleChannelsFor(role, user.tier),
        me: { id: user.id, name: user.name, handle: user.handle, role, roleLabel: displayRoleLabel(role), tier: user.tier || "Free", muted: Boolean(mute) },
        ...notif,
      });
    }

    if (action === "members") {
      const q = sanitizeText(url.searchParams.get("q") || "", MAX_SEARCH_LEN);
      const members = await buildDirectory(q);
      return res.status(200).json({ ok: true, members });
    }

    if (action === "search") {
      if (!(await checkRateLimit(user.id, "search", 20, 30))) {
        return res.status(429).json({ ok: false, error: "rate_limited", message: "Too many search requests. Please slow down." });
      }
      const q = sanitizeText(url.searchParams.get("q") || "", MAX_SEARCH_LEN).toLowerCase();
      if (q.length < 2) {
        return res.status(400).json({ ok: false, error: "invalid_query", message: "Search query must be at least 2 characters." });
      }
      const targetChannel = String(url.searchParams.get("channel") || "").trim();
      const channelsToSearch = targetChannel
        ? (canReadChannel(targetChannel, role, user.tier) ? [targetChannel] : [])
        : Object.keys(CHANNELS).filter((id) => canReadChannel(id, role, user.tier));
      if (targetChannel && !channelsToSearch.length) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "No access to this channel." });
      }
      const results = [];
      const loaded = await Promise.all(channelsToSearch.map((chId) => loadChannelMessages(chId, 200)));
      for (const { messages } of loaded) {
        for (const m of messages) {
          if (m.deletedAt) continue;
          if (`${m.text} ${m.authorName} ${m.authorHandle}`.toLowerCase().includes(q)) {
            results.push(m);
          }
        }
      }
      results.sort((a, b) => b.seq - a.seq);
      return res.status(200).json({ ok: true, results: results.slice(0, 50) });
    }

    if (action === "audit") {
      if (!isModOrHigher(role)) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "Moderator permission required." });
      }
      const rawAudit = await kv(["LRANGE", K_AUDIT, 0, 99]);
      const logs = (Array.isArray(rawAudit) ? rawAudit : []).map((r) => {
        try { return JSON.parse(r); } catch { return null; }
      }).filter(Boolean);
      return res.status(200).json({ ok: true, logs });
    }

    if (action === "attachment") {
      const attId = sanitizeText(url.searchParams.get("id") || "", 80);
      if (!attId) return res.status(400).json({ ok: false, error: "missing_id", message: "Attachment ID required." });
      const rawAtt = await kv(["GET", kAttachment(attId)]);
      if (!rawAtt) return res.status(404).json({ ok: false, error: "not_found", message: "Attachment not found." });
      const att = JSON.parse(rawAtt);
      if (att.channel && !canReadChannel(att.channel, role, user.tier)) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "No access to this attachment." });
      }
      return res.status(200).json({ ok: true, attachment: att });
    }

    if (action === "messages" || action === "state") {
      if (!CHANNELS[channelId]) {
        return res.status(404).json({ ok: false, error: "channel_not_found", message: "Channel does not exist." });
      }
      if (!canReadChannel(channelId, role, user.tier)) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "You do not have access to this channel." });
      }
      const rawLimit = Number(url.searchParams.get("limit"));
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 50;
      const beforeId = String(url.searchParams.get("before") || "").trim();
      const skipUnread = action === "messages" && (url.searchParams.get("skipUnread") === "1" || Boolean(beforeId));
      const skipPresence = action === "messages" && (url.searchParams.get("skipPresence") === "1" || Boolean(beforeId));

      const [seqRaw, { messages, hasMore }, members, notif] = await Promise.all([
        kv(["GET", K_SEQ]),
        loadChannelMessages(channelId, limit, beforeId),
        action === "state" ? buildDirectory("") : Promise.resolve(undefined),
        skipUnread ? Promise.resolve(undefined) : computeUnread(user.id, role, user.tier),
        skipPresence ? Promise.resolve(undefined) : upsertMemberAndPresence(user, role, channelId),
      ]);
      const seq = Number(seqRaw || 0);
      if (!beforeId && !skipUnread) {
        await kv(["HSET", kRead(user.id), channelId, String(seq)]);
      }
      const totalMs = Math.round(performance.now() - reqStart);
      if (action === "messages" && totalMs > 400) {
        console.log("[comm:perf]", JSON.stringify({
          stage: "messages_slow",
          channel: channelId,
          authMs,
          totalMs,
          count: Array.isArray(messages) ? messages.length : 0,
          skipUnread,
          skipPresence,
        }));
      }

      return res.status(200).json({
        ok: true,
        channel: channelId,
        seq,
        messages,
        hasMore,
        ...(action === "state" ? {
          channels: visibleChannelsFor(role, user.tier),
          members,
          me: { id: user.id, name: user.name, handle: user.handle, role, roleLabel: displayRoleLabel(role), tier: user.tier || "Free", avatarUrl: user.avatarUrl || "", muted: Boolean(mute) },
        } : {}),
        ...(notif || {}),
      });
    }

    if (action === "poll") {
      if (!CHANNELS[channelId] || !canReadChannel(channelId, role, user.tier)) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "No access to this channel." });
      }
      const rawSince = Number(url.searchParams.get("sinceSeq"));
      const sinceSeq = Number.isFinite(rawSince) ? Math.max(0, Math.floor(rawSince)) : 0;
      const includeMembers = url.searchParams.get("includeMembers") === "1";
      const tabId = sanitizeText(url.searchParams.get("tabId") || "default", 48) || "default";
      const tabState = url.searchParams.get("state") === "idle" ? "idle" : "online";
      const [seqRaw, typing] = await Promise.all([
        kv(["GET", K_SEQ]),
        getEphemeralTyping(channelId, user.id),
      ]);
      const currentSeq = Number(seqRaw || 0);
      if (sinceSeq > 0 && currentSeq === sinceSeq && !includeMembers) {
        return res.status(200).json({
          ok: true,
          seq: currentSeq,
          resyncRequired: false,
          unchanged: true,
          events: [],
          typing,
          channels: visibleChannelsFor(role, user.tier),
          me: { id: user.id, name: user.name, handle: user.handle, role, roleLabel: displayRoleLabel(role), tier: user.tier || "Free", avatarUrl: user.avatarUrl || "", muted: Boolean(mute) },
        });
      }
      if (currentSeq > sinceSeq) {
        await kv(["HSET", kRead(user.id), channelId, String(currentSeq)]);
      }

      const rawEvents = await kv(["LRANGE", K_EVENTS, 0, EVENT_WINDOW - 1]);
      const parsed = (Array.isArray(rawEvents) ? rawEvents : []).map((r) => {
        try { return JSON.parse(r); } catch { return null; }
      }).filter(Boolean);

      const oldestSeq = parsed.length ? Number(parsed[parsed.length - 1].seq || 0) : currentSeq;
      const resyncRequired = sinceSeq > 0 && currentSeq > sinceSeq && parsed.length >= EVENT_WINDOW && sinceSeq < (oldestSeq - 1);

      const events = parsed
        .filter((ev) => Number(ev.seq || 0) > sinceSeq && canReadChannel(ev.channel, role, user.tier))
        .reverse();

      const [members, notif] = await Promise.all([
        buildDirectory(""),
        computeUnread(user.id, role, user.tier),
      ]);

      return res.status(200).json({
        ok: true,
        seq: currentSeq,
        resyncRequired,
        events,
        typing,
        channels: visibleChannelsFor(role, user.tier),
        me: { id: user.id, name: user.name, handle: user.handle, role, roleLabel: displayRoleLabel(role), tier: user.tier || "Free", muted: Boolean(mute) },
        members,
        ...notif,
      });
    }

    return res.status(400).json({ ok: false, error: "unknown_action", message: "Unsupported GET action." });
  }

  let body;
  const maxBodyBytes = req.method === "POST" && (action === "upload-avatar" || action === "upload-attachment")
    ? 4 * 1024 * 1024
    : undefined;
  try {
    body = await readBody(req, maxBodyBytes);
  } catch (err) {
    if (bodyErrorResponse(res, err)) return;
    throw err;
  }

  if (req.method === "POST") {
    if (action === "join") {
      if (body.acceptRules !== true) {
        return res.status(400).json({ ok: false, error: "rules_not_accepted", message: "You must accept the NobodyTrader Community Rules to join." });
      }
      const nextStatus = process.env.COMM_REQUIRE_APPROVAL === "1" && !isMentorOrAdmin(role) ? "pending" : "active";
      const nowIso = new Date().toISOString();
      const rec = {
        status: nextStatus,
        rulesVersion: COMM_RULES_VERSION,
        acceptedRulesAt: nowIso,
        joinedAt: nextStatus === "active" ? nowIso : null,
      };
      await kv(["HSET", K_MEMBERSHIPS, user.id, JSON.stringify(rec)]);
      return res.status(200).json({
        ok: true,
        membership: { ...rec, joined: nextStatus === "active" },
      });
    }

    if (action === "upload-token") {
      const kind = String(body.kind || "image").trim().toLowerCase();
      const mime = String(body.mime || "").trim().toLowerCase();
      const size = Number(body.size || 0);
      const channelId = String(body.channel || "general").trim();
      if (!["image", "voice", "avatar"].includes(kind)) {
        return res.status(400).json({ ok: false, error: "invalid_kind", message: "Unsupported upload kind." });
      }
      if (kind !== "avatar") {
        if (mute) return res.status(403).json({ ok: false, error: "user_muted", message: "Muted users cannot upload attachments." });
        if (!CHANNELS[channelId] || !canWriteChannel(channelId, role, user.tier)) {
          return res.status(403).json({ ok: false, error: "forbidden", message: "No upload permission in this channel." });
        }
        if (!(await checkRateLimit(user.id, "upload_att", 15, 60))) {
          return res.status(429).json({ ok: false, error: "rate_limited", message: "Too many uploads." });
        }
      } else if (!(await checkRateLimit(user.id, "upload_avatar", 10, 60))) {
        return res.status(429).json({ ok: false, error: "rate_limited", message: "Too many avatar uploads." });
      }
      const allowedMimes = kind === "voice" ? AUDIO_MIMES : IMAGE_MIMES;
      if (!allowedMimes.has(mime)) {
        return res.status(400).json({ ok: false, error: "invalid_mime", message: "Unsupported file format." });
      }
      const maxSize = kind === "avatar" ? 2 * 1024 * 1024 : 5 * 1024 * 1024;
      if (!Number.isFinite(size) || size <= 0 || size > maxSize) {
        return res.status(400).json({ ok: false, error: "file_too_large", message: `File exceeds ${Math.round(maxSize / (1024 * 1024))} MB limit.` });
      }
      const token = String(process.env.BLOB_READ_WRITE_TOKEN || "").trim();
      if (!token) {
        return res.status(503).json({ ok: false, error: "storage_not_configured", message: "Object storage is not configured." });
      }
      const uploadId = (kind === "avatar" ? "av_" : "att_") + randomUUID().replace(/-/g, "").slice(0, 14);
      const ext = mime.split("/")[1].replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "") || "bin";
      const pathname = kind === "avatar"
        ? `avatars/${user.id}/${uploadId}.${ext}`
        : `community/${channelId}/${uploadId}.${ext}`;
      const clientToken = await generateClientTokenFromReadWriteToken({
        token,
        pathname,
        access: "private",
        allowedContentTypes: [mime],
        maximumSizeInBytes: maxSize,
        validUntil: Date.now() + 60_000,
      });
      const baseBlobApi = String(process.env.BLOB_API_URL || "https://vercel.com/api/blob").replace(/\/+$/, "");
      await kv(["SET", kUploadPending(uploadId), JSON.stringify({
        id: uploadId,
        kind,
        channel: kind === "avatar" ? "" : channelId,
        userId: user.id,
        mime,
        size,
        pathname,
        access: "private",
        createdAt: new Date().toISOString(),
      }), "EX", 300]);
      return res.status(200).json({
        ok: true,
        uploadId,
        clientToken,
        uploadUrl: `${baseBlobApi}/?pathname=${encodeURIComponent(pathname)}`,
        pathname,
        access: "private",
      });
    }

    if (action === "complete-upload") {
      const uploadId = sanitizeText(body.uploadId || "", 80);
      const blobUrl = sanitizeText(body.blobUrl || "", 500);
      const pathname = sanitizeText(body.pathname || "", 240);
      if (!uploadId || !blobUrl) {
        return res.status(400).json({ ok: false, error: "invalid_upload", message: "Upload ID and Blob URL required." });
      }
      const rawPending = await kv(["GET", kUploadPending(uploadId)]);
      if (!rawPending) {
        return res.status(404).json({ ok: false, error: "upload_not_found", message: "Pending upload expired or not found." });
      }
      const pending = JSON.parse(rawPending);
      if (pending.userId !== user.id) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "Upload belongs to another user." });
      }
      if (pathname && pathname !== pending.pathname) {
        return res.status(400).json({ ok: false, error: "pathname_mismatch", message: "Blob pathname mismatch." });
      }
      let parsedUrl;
      try { parsedUrl = new URL(blobUrl); } catch { parsedUrl = null; }
      const allowedHost = parsedUrl && (
        (parsedUrl.protocol === "https:" && parsedUrl.hostname.endsWith(".blob.vercel-storage.com")) ||
        (process.env.BLOB_API_URL && blobUrl.startsWith(String(process.env.BLOB_API_URL)))
      );
      if (!allowedHost) {
        return res.status(400).json({ ok: false, error: "invalid_blob_url", message: "Untrusted Blob storage URL." });
      }
      await kv(["DEL", kUploadPending(uploadId)]);

      if (pending.kind === "avatar") {
        const avatarProxyUrl = `/api/community?action=avatar&uid=${encodeURIComponent(user.id)}&v=${Date.now()}`;
        const rawUser = await kv(["GET", `nt:user:${user.email}`]);
        if (rawUser) {
          const rec = JSON.parse(rawUser);
          rec.avatarUrl = avatarProxyUrl;
          rec.avatarBlobUrl = blobUrl;
          rec.avatarPathname = pending.pathname;
          rec.avatarAccess = "private";
          await kv(["SET", `nt:user:${user.email}`, JSON.stringify(rec)]);
        }
        const mRaw = await kv(["HGET", K_MEMBERS, user.id]);
        if (mRaw) {
          const m = JSON.parse(mRaw);
          m.avatarUrl = avatarProxyUrl;
          await kv(["HSET", K_MEMBERS, user.id, JSON.stringify(m)]);
        }
        return res.status(200).json({ ok: true, avatarUrl: avatarProxyUrl });
      }

      const proxyUrl = `/api/community?action=media&id=${encodeURIComponent(uploadId)}`;
      const meta = {
        id: uploadId,
        kind: pending.kind,
        channel: pending.channel,
        userId: user.id,
        mime: pending.mime,
        size: pending.size,
        width: Number(body.width || 0) || null,
        height: Number(body.height || 0) || null,
        durationSec: Number(body.durationSec || 0) || null,
        url: proxyUrl,
        blobUrl,
        pathname: pending.pathname,
        access: "private",
        createdAt: new Date().toISOString(),
      };
      await kv(["SET", kAttachment(uploadId), JSON.stringify(meta), "EX", 86400 * 30]);
      return res.status(200).json({
        ok: true,
        attachment: {
          id: meta.id,
          kind: meta.kind,
          channel: meta.channel,
          userId: meta.userId,
          mime: meta.mime,
          size: meta.size,
          width: meta.width,
          height: meta.height,
          durationSec: meta.durationSec,
          url: meta.url,
          createdAt: meta.createdAt,
        },
      });
    }

    if (action === "typing") {
      if (mute) return res.status(200).json({ ok: true, ignored: true });
      const channelId = String(body.channel || "general").trim();
      if (!CHANNELS[channelId] || !canWriteChannel(channelId, role, user.tier)) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "Cannot signal typing in this channel." });
      }
      const isTyping = Boolean(body.typing);
      runInBackground(setEphemeralTyping(channelId, user, isTyping));
      await publishRealtimeEvent({
        seq: Date.now(),
        type: "typing",
        channel: channelId,
        userId: user.id,
        handle: user.handle || "",
        name: user.name || "Trader",
        typing: isTyping,
      });
      return res.status(200).json({ ok: true });
    }
    if (action === "mark-read") {
      const channelId = String(body.channel || "").trim();
      if (!CHANNELS[channelId] || !canReadChannel(channelId, role, user.tier)) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "No access to this channel." });
      }
      const seq = Number((await kv(["GET", K_SEQ])) || 0);
      await kv(["HSET", kRead(user.id), channelId, String(seq)]);
      if (body.clearMentions) {
        await withKvLock(`nt:comm:lock:mentions:${user.id}`, async () => {
          const rawM = await kv(["LRANGE", kMentions(user.id), 0, 49]);
          if (Array.isArray(rawM) && rawM.length) {
            const seenM = new Set();
            const updated = [];
            for (const item of rawM) {
              try {
                const parsed = JSON.parse(item);
                const key = mentionDedupKey(parsed);
                if (key && seenM.has(key)) continue;
                if (key) seenM.add(key);
                parsed.read = true;
                updated.push(JSON.stringify(parsed));
              } catch { /* ignore */ }
            }
            await kv(["DEL", kMentions(user.id)]);
            if (updated.length) {
              await kv(["LPUSH", kMentions(user.id), ...updated.reverse()]);
            }
          }
        });
      }
      const notif = await computeUnread(user.id, role, user.tier);
      return res.status(200).json({ ok: true, seq, ...notif });
    }

    if (action === "heartbeat") {
      const channelId = String(body.channel || "general").trim();
      const tabId = sanitizeText(body.tabId || "default", 48) || "default";
      const tabState = body.state === "idle" ? "idle" : "online";
      const includeMembers = Boolean(body.includeMembers);
      const [presRes, members] = await Promise.all([
        upsertMemberAndPresence(user, role, channelId, { tabId, state: tabState, skipMemberWrite: true }),
        includeMembers ? buildDirectory("") : Promise.resolve(undefined),
      ]);
      return res.status(200).json({
        ok: true,
        status: presRes.presenceStatus,
        ...(includeMembers ? { members } : {}),
      });
    }

    if (action === "offline") {
      const tabId = sanitizeText(body.tabId || "default", 48) || "default";
      const st = await removePresenceTab(user.id, tabId);
      return res.status(200).json({ ok: true, ...st });
    }

    if (action === "remove-avatar") {
      const rawUser = await kv(["GET", `nt:user:${user.email}`]);
      if (rawUser) {
        const rec = JSON.parse(rawUser);
        delete rec.avatarUrl;
        delete rec.avatarBlobUrl;
        delete rec.avatarPathname;
        delete rec.avatarAccess;
        await kv(["SET", `nt:user:${user.email}`, JSON.stringify(rec)]);
      }
      const mRaw = await kv(["HGET", K_MEMBERS, user.id]);
      if (mRaw) {
        const m = JSON.parse(mRaw);
        m.avatarUrl = "";
        await kv(["HSET", K_MEMBERS, user.id, JSON.stringify(m)]);
      }
      return res.status(200).json({ ok: true, avatarUrl: "" });
    }

    if (action === "upload-avatar") {
      if (!(await checkRateLimit(user.id, "upload_avatar", 10, 60))) {
        return res.status(429).json({ ok: false, error: "rate_limited", message: "Too many avatar uploads." });
      }
      const mime = String(body.mime || "").trim().toLowerCase();
      const b64 = String(body.dataBase64 || "").trim();
      if (!IMAGE_MIMES.has(mime) || !b64) {
        return res.status(400).json({ ok: false, error: "invalid_image", message: "Supported formats: PNG, JPEG, or WebP." });
      }
      const buf = Buffer.from(b64, "base64");
      if (!buf.length || buf.length > 2 * 1024 * 1024) {
        return res.status(400).json({ ok: false, error: "image_too_large", message: "Profile photo must be under 2 MB." });
      }
      if (!hasValidMagicBytes(buf, mime)) {
        return res.status(400).json({ ok: false, error: "invalid_image_signature", message: "Uploaded file is not a valid image." });
      }
      const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
      const stored = await uploadToBlobStorage(`avatars/${user.id}-${randomUUID().slice(0, 8)}.${ext}`, buf, mime);
      if (!stored.ok) {
        return res.status(stored.error === "storage_not_configured" ? 503 : 502).json(stored);
      }
      const proxyAvatarUrl = `/api/community?action=avatar&uid=${encodeURIComponent(user.id)}&v=${Date.now()}`;
      user.avatarUrl = proxyAvatarUrl;
      await Promise.all([
        kv(["SET", kAvatarMeta(user.id), JSON.stringify({ blobUrl: stored.blobUrl, pathname: stored.pathname, access: stored.access, mime })]),
        kv(["SET", `nt:user:${user.email}`, JSON.stringify(user)]),
        upsertMemberAndPresence(user, role, "general"),
      ]);
      return res.status(200).json({ ok: true, avatarUrl: proxyAvatarUrl });
    }

    if (action === "upload-attachment") {
      if (mute) {
        return res.status(403).json({ ok: false, error: "user_muted", message: "Muted users cannot upload attachments." });
      }
      const channelId = String(body.channel || "general").trim();
      if (!CHANNELS[channelId] || !canWriteChannel(channelId, role, user.tier)) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "No upload permission in this channel." });
      }
      if (!(await checkRateLimit(user.id, "upload_att", 15, 60))) {
        return res.status(429).json({ ok: false, error: "rate_limited", message: "Too many attachment uploads." });
      }
      const kind = body.kind === "voice" ? "voice" : "image";
      const mime = String(body.mime || "").split(";")[0].trim().toLowerCase();
      const b64 = String(body.dataBase64 || "").trim();
      const allowed = kind === "voice" ? AUDIO_MIMES : IMAGE_MIMES;
      if (!allowed.has(mime) || !b64) {
        return res.status(400).json({ ok: false, error: "invalid_media", message: `Unsupported ${kind} format.` });
      }
      const buf = Buffer.from(b64, "base64");
      if (!buf.length || buf.length > 5 * 1024 * 1024) {
        return res.status(400).json({ ok: false, error: "media_too_large", message: "Attachment must be under 5 MB." });
      }
      if (!hasValidMagicBytes(buf, mime)) {
        return res.status(400).json({ ok: false, error: "invalid_media_signature", message: "File contents do not match declared media type." });
      }
      const extMap = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3" };
      const attId = `att-${randomUUID().slice(0, 12)}`;
      const stored = await uploadToBlobStorage(`community/${channelId}/${attId}.${extMap[mime] || "bin"}`, buf, mime);
      if (!stored.ok) {
        return res.status(stored.error === "storage_not_configured" ? 503 : 502).json(stored);
      }
      const proxyUrl = `/api/community?action=media&id=${encodeURIComponent(attId)}`;
      const meta = {
        id: attId,
        kind,
        channel: channelId,
        userId: user.id,
        mime,
        size: buf.length,
        width: Number(body.width || 0) || null,
        height: Number(body.height || 0) || null,
        durationSec: Number(body.durationSec || 0) || null,
        url: proxyUrl,
        blobUrl: stored.blobUrl,
        pathname: stored.pathname,
        access: stored.access,
        createdAt: new Date().toISOString(),
      };
      await kv(["SET", kAttachment(attId), JSON.stringify(meta), "EX", 86400 * 30]);
      const publicMeta = {
        id: meta.id,
        kind: meta.kind,
        channel: meta.channel,
        userId: meta.userId,
        mime: meta.mime,
        size: meta.size,
        width: meta.width,
        height: meta.height,
        durationSec: meta.durationSec,
        url: meta.url,
        createdAt: meta.createdAt,
      };
      return res.status(200).json({ ok: true, attachment: publicMeta });
    }

    if (action === "send") {
      if (mute) {
        return res.status(403).json({ ok: false, error: "user_muted", message: mute.reason ? `You are muted: ${mute.reason}` : "You are muted in Community." });
      }
      const channelId = String(body.channel || "general").trim();
      if (!CHANNELS[channelId]) {
        return res.status(404).json({ ok: false, error: "channel_not_found", message: "Channel does not exist." });
      }
      if (!canWriteChannel(channelId, role, user.tier)) {
        return res.status(403).json({ ok: false, error: "forbidden", message: `You do not have permission to post in #${channelId}.` });
      }
      const text = sanitizeText(body.text, MAX_MESSAGE_LEN);
      const attachmentId = sanitizeText(body.attachmentId || "", 80);
      if (!text && !attachmentId) {
        return res.status(400).json({ ok: false, error: "empty_message", message: "Message text or attachment cannot be empty." });
      }
      const clientMsgId = sanitizeText(body.clientMsgId || "", 64);
      const replyToId = sanitizeText(body.replyToId || "", 80);
      const dedupKey = clientMsgId ? `nt:comm:dedup:${user.id}:${clientMsgId}` : "";
      const hasMentions = text.includes("@");

      const preT0 = performance.now();
      let allowed;
      let existingId;
      let existingRaw = null;
      let rawAtt;
      let rRaw;
      let membersMap;
      let seqRaw;
      if (useSupabaseBackend()) {
        // Phase 2B: collapse rate-limit + dedup + seq into ONE atomic RPC.
        const [pf, attRes, replyRes, memRes] = await Promise.all([
          commPreflightAtomic({
            rlKey: `nt:comm_kv:nt:comm:rl:send:${user.id}`,
            rlMax: 15,
            rlWindowSec: 30,
            dedupKey: dedupKey ? `nt:comm_kv:${dedupKey}` : "",
            seqKey: `nt:comm_kv:${K_SEQ}`,
          }),
          attachmentId ? kv(["GET", kAttachment(attachmentId)]) : Promise.resolve(null),
          replyToId ? kv(["GET", kMsg(replyToId)]) : Promise.resolve(null),
          hasMentions ? hgetallMap(K_MEMBERS) : Promise.resolve(null),
        ]);
        allowed = Boolean(pf?.allowed);
        existingId = pf?.existingId || null;
        if (pf?.existingMsg != null) {
          existingRaw = typeof pf.existingMsg === "string" ? pf.existingMsg : JSON.stringify(pf.existingMsg);
        }
        rawAtt = attRes;
        rRaw = replyRes;
        membersMap = memRes;
        seqRaw = pf?.seq ?? null;
      } else {
        [allowed, existingId, rawAtt, rRaw, membersMap, seqRaw] = await Promise.all([
          checkRateLimit(user.id, "send", 15, 30),
          dedupKey ? kv(["GET", dedupKey]) : Promise.resolve(null),
          attachmentId ? kv(["GET", kAttachment(attachmentId)]) : Promise.resolve(null),
          replyToId ? kv(["GET", kMsg(replyToId)]) : Promise.resolve(null),
          hasMentions ? hgetallMap(K_MEMBERS) : Promise.resolve(null),
          kv(["INCR", K_SEQ]),
        ]);
      }
      const preMs = Math.round(performance.now() - preT0);

      if (!allowed) {
        return res.status(429).json({ ok: false, error: "rate_limited", message: "You are sending messages too quickly. Please wait a moment." });
      }
      if (existingId) {
        const dupRaw = existingRaw || await kv(["GET", kMsg(existingId)]);
        if (dupRaw) {
          return res.status(200).json({ ok: true, duplicate: true, message: publicMessage(JSON.parse(dupRaw)) });
        }
      }

      let attachment = null;
      if (attachmentId) {
        if (!rawAtt) {
          return res.status(404).json({ ok: false, error: "attachment_not_found", message: "Uploaded attachment not found." });
        }
        const parsedAtt = JSON.parse(rawAtt);
        if (parsedAtt.userId !== user.id || parsedAtt.channel !== channelId) {
          return res.status(403).json({ ok: false, error: "forbidden", message: "Attachment does not belong to this user or channel." });
        }
        attachment = {
          id: parsedAtt.id,
          kind: parsedAtt.kind,
          url: parsedAtt.url,
          mime: parsedAtt.mime,
          width: parsedAtt.width || null,
          height: parsedAtt.height || null,
          durationSec: parsedAtt.durationSec || null,
        };
      }

      let replyTo = null;
      if (replyToId) {
        if (!rRaw) {
          return res.status(404).json({ ok: false, error: "reply_not_found", message: "Original message to reply to was not found." });
        }
        const orig = JSON.parse(rRaw);
        if (orig.channel !== channelId) {
          return res.status(400).json({ ok: false, error: "cross_channel_reply", message: "Replies must stay in the same channel." });
        }
        replyTo = {
          id: orig.id,
          authorName: orig.authorName,
          authorHandle: orig.authorHandle || "",
          authorAvatarUrl: orig.authorAvatarUrl || "",
          text: orig.deletedAt ? "Original message deleted" : String(orig.text || "").slice(0, 140),
          ...(orig.deletedAt ? { deleted: true } : {}),
        };
      }

      const mentions = membersMap ? await extractMentions(text, membersMap) : [];
      const seq = Number(seqRaw || 0);
      const msgId = `cmsg-${randomUUID()}`;
      const member = {
        id: user.id,
        name: String(user.name || "Trader"),
        handle: String(user.handle || ""),
        tier: String(user.tier || "Free"),
        avatarColor: avatarColorFor(user.id || user.name),
        avatarUrl: String(user.avatarUrl || ""),
      };

      const record = {
        id: msgId,
        clientMsgId,
        channel: channelId,
        userId: user.id,
        authorName: member.name,
        authorHandle: member.handle,
        authorRole: role,
        authorRoleLabel: displayRoleLabel(role),
        authorTier: member.tier,
        avatarColor: member.avatarColor,
        authorAvatarUrl: member.avatarUrl || "",
        text,
        attachment,
        replyTo,
        mentions,
        reactions: {},
        editedAt: null,
        deletedAt: null,
        deletedBy: null,
        createdAt: new Date().toISOString(),
        seq,
      };

      const pub = publicMessage(record);
      const evObj = { seq, type: "message", channel: channelId, messageId: msgId, message: pub };
      const evRaw = JSON.stringify(evObj);
      const persistT0 = performance.now();
      const evictedIds = await kv([
        "EVAL",
        PUSH_AND_TRIM_LUA,
        2,
        kChIds(channelId),
        kMsg(msgId),
        JSON.stringify(record),
        msgId,
        String(maxChannelIds()),
      ]);
      const persistMs = Math.round(performance.now() - persistT0);

      // Fire Ably publish immediately after durable persistence (never wait for metadata writes)
      runInBackground(publishRealtimeEvent(evObj));

      const metaT0 = performance.now();
      await Promise.all([
        kv(["SET", kChLastSeq(channelId), String(seq)]),
        kv(["LPUSH", K_EVENTS, evRaw]),
        kv(["LTRIM", K_EVENTS, 0, EVENT_WINDOW - 1]),
        ...(dedupKey ? [kv(["SET", dedupKey, msgId, "EX", 60])] : []),
      ]);
      const metaMs = Math.round(performance.now() - metaT0);

      // Non-critical read-cursor and directory profile refresh run in background
      runInBackground(
        Promise.all([
          kv(["HSET", kRead(user.id), channelId, String(seq)]),
          kv(["HSET", K_MEMBERS, user.id, JSON.stringify({ ...member, role, roleLabel: displayRoleLabel(role), joinedAt: user.createdAt || new Date().toISOString() })]),
        ]),
      );

      if (Array.isArray(evictedIds) && evictedIds.length) {
        runInBackground(
          Promise.all(
            evictedIds
              .filter((evId) => evId && evId !== msgId)
              .map((evId) =>
                withKvLock(`nt:comm:lock:msg:${evId}`, async () => {
                  await kv(["DEL", kMsg(evId)]);
                }).catch(() => {}),
              ),
          ),
        );
      }

      if (mentions.length) {
        runInBackground(
          Promise.all(
            mentions
              .filter((targetUid) => targetUid !== user.id)
              .map((targetUid) => {
                const notif = {
                  id: `mn-${randomUUID().slice(0, 8)}`,
                  messageId: msgId,
                  channel: channelId,
                  fromName: member.name,
                  preview: text.slice(0, 100),
                  createdAt: record.createdAt,
                  read: false,
                };
                return withKvLock(`nt:comm:lock:mentions:${targetUid}`, async () => {
                  await kv(["LPUSH", kMentions(targetUid), JSON.stringify(notif)]);
                  await kv(["LTRIM", kMentions(targetUid), 0, 49]);
                });
              }),
          ),
        );
      }

      const totalMs = Math.round(performance.now() - reqStart);
      if (totalMs > 400) {
        const reqId = sanitizeText(req.headers?.["x-request-id"] || "", 48);
        console.log("[comm:perf]", JSON.stringify({ stage: "send_slow", reqId, authMs, preMs, persistMs, metaMs, totalMs, hasMentions, hasReply: Boolean(replyToId) }));
      }
      res.setHeader("Server-Timing", `auth;dur=${authMs},pre;dur=${preMs},persist;dur=${persistMs},meta;dur=${metaMs},total;dur=${totalMs}`);
      return res.status(201).json({ ok: true, seq, message: pub });
    }

    if (action === "react") {
      if (mute) {
        return res.status(403).json({ ok: false, error: "user_muted", message: "Muted users cannot react to messages." });
      }
      if (!(await checkRateLimit(user.id, "react", 30, 30))) {
        return res.status(429).json({ ok: false, error: "rate_limited", message: "Too many reaction requests." });
      }
      const messageId = sanitizeText(body.messageId || "", 80);
      const emoji = sanitizeText(body.emoji || "", 12);
      if (!messageId || !ALLOWED_EMOJIS.has(emoji)) {
        return res.status(400).json({ ok: false, error: "invalid_reaction", message: "Unsupported reaction emoji." });
      }

      const updated = await withKvLock(`nt:comm:lock:msg:${messageId}`, async () => {
        const raw = await kv(["GET", kMsg(messageId)]);
        if (!raw) return null;
        const msg = JSON.parse(raw);
        if (!canReadChannel(msg.channel, role, user.tier)) return { __forbidden: true };
        if (msg.deletedAt) return { __deleted: true };
        msg.reactions = msg.reactions || {};
        const arr = Array.isArray(msg.reactions[emoji]) ? [...msg.reactions[emoji]] : [];
        const idx = arr.indexOf(user.id);
        if (idx >= 0) arr.splice(idx, 1);
        else arr.push(user.id);
        if (arr.length) msg.reactions[emoji] = arr;
        else delete msg.reactions[emoji];
        const seq = Number(await kv(["INCR", K_SEQ]));
        msg.seq = seq;
        await kv(["SET", kMsg(messageId), JSON.stringify(msg)]);
        return publicMessage(msg);
      });

      if (!updated) return res.status(404).json({ ok: false, error: "not_found", message: "Message not found." });
      if (updated.__forbidden) return res.status(403).json({ ok: false, error: "forbidden", message: "No access to this channel." });
      if (updated.__deleted) return res.status(400).json({ ok: false, error: "deleted", message: "Cannot react to a deleted message." });
      await appendEvent({ seq: updated.seq, type: "reaction", channel: updated.channel, messageId, message: updated });
      return res.status(200).json({ ok: true, message: updated });
    }

    if (action === "moderate") {
      if (!isModOrHigher(role)) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "Moderator, mentor, or admin role required." });
      }
      const modAction = String(body.modAction || "").trim();
      const targetUserId = sanitizeText(body.targetUserId || "", 80);
      const reason = sanitizeText(body.reason || "", 240);
      if (!targetUserId || !["mute", "unmute", "ban", "unban", "set_role", "approve_member"].includes(modAction)) {
        return res.status(400).json({ ok: false, error: "invalid_moderation", message: "Invalid moderation parameters." });
      }
      if (targetUserId === user.id) {
        return res.status(400).json({ ok: false, error: "self_moderation", message: "You cannot moderate yourself." });
      }
      const membersMap = await hgetallMap(K_MEMBERS);
      const targetRaw = membersMap[targetUserId];
      if (!targetRaw) {
        return res.status(404).json({ ok: false, error: "target_not_found", message: "Target member not found in Community directory." });
      }
      const targetMember = JSON.parse(targetRaw);
      if ((targetMember.role === "admin" || targetMember.role === "mentor") && role !== "admin") {
        return res.status(403).json({ ok: false, error: "forbidden", message: "Only an admin can moderate a mentor or admin." });
      }
      if (targetMember.role === "moderator" && !isMentorOrAdmin(role)) {
        return res.status(403).json({ ok: false, error: "forbidden", message: "Only a mentor or admin can moderate a moderator." });
      }

      if (modAction === "mute") {
        const rawMin = Number(body.minutes);
        const minutes = Number.isFinite(rawMin) ? Math.max(1, Math.min(10080, Math.floor(rawMin))) : 60;
        const expiresAt = Date.now() + minutes * 60_000;
        await kv(["HSET", K_MUTES, targetUserId, JSON.stringify({ userId: targetUserId, reason, mutedBy: user.id, mutedAt: Date.now(), expiresAt })]);
        await writeAuditLog({ action: "mute", actorId: user.id, actorName: user.name, actorRole: role, targetUserId, reason, expiresAt });
        return res.status(200).json({ ok: true, modAction, targetUserId, expiresAt });
      }
      if (modAction === "unmute") {
        await kv(["HDEL", K_MUTES, targetUserId]);
        await writeAuditLog({ action: "unmute", actorId: user.id, actorName: user.name, actorRole: role, targetUserId, reason });
        return res.status(200).json({ ok: true, modAction, targetUserId });
      }
      if (modAction === "approve_member") {
        const nowIso = new Date().toISOString();
        const curRaw = await kv(["HGET", K_MEMBERSHIPS, targetUserId]);
        let cur = {};
        try { cur = curRaw ? JSON.parse(curRaw) : {}; } catch {}
        await kv(["HSET", K_MEMBERSHIPS, targetUserId, JSON.stringify({ ...cur, status: "active", rulesVersion: cur.rulesVersion || COMM_RULES_VERSION, joinedAt: cur.joinedAt || nowIso, approvedBy: user.id })]);
        await writeAuditLog({ action: "approve_member", actorId: user.id, actorName: user.name, actorRole: role, targetUserId, reason });
        return res.status(200).json({ ok: true, modAction, targetUserId, status: "active" });
      }
      if (modAction === "ban") {
        await Promise.all([
          kv(["HSET", K_BANS, targetUserId, JSON.stringify({ userId: targetUserId, reason, bannedBy: user.id, bannedAt: Date.now(), expiresAt: null })]),
          kv(["HSET", K_MEMBERSHIPS, targetUserId, JSON.stringify({ status: "banned", rulesVersion: COMM_RULES_VERSION, bannedAt: new Date().toISOString() })]),
        ]);
        await writeAuditLog({ action: "ban", actorId: user.id, actorName: user.name, actorRole: role, targetUserId, reason });
        return res.status(200).json({ ok: true, modAction, targetUserId });
      }
      if (modAction === "unban") {
        await Promise.all([
          kv(["HDEL", K_BANS, targetUserId]),
          kv(["HSET", K_MEMBERSHIPS, targetUserId, JSON.stringify({ status: "active", rulesVersion: COMM_RULES_VERSION, joinedAt: new Date().toISOString() })]),
        ]);
        await writeAuditLog({ action: "unban", actorId: user.id, actorName: user.name, actorRole: role, targetUserId, reason });
        return res.status(200).json({ ok: true, modAction, targetUserId });
      }
      if (modAction === "set_role") {
        if (!isMentorOrAdmin(role)) {
          return res.status(403).json({ ok: false, error: "forbidden", message: "Only a mentor or admin can assign moderator roles." });
        }
        const newRole = body.role === "moderator" ? "moderator" : "member";
        if (newRole === "moderator") await kv(["HSET", K_MOD_ROLES, targetUserId, "moderator"]);
        else await kv(["HDEL", K_MOD_ROLES, targetUserId]);
        if (targetRaw) {
          targetMember.role = newRole;
          targetMember.roleLabel = displayRoleLabel(newRole);
          await kv(["HSET", K_MEMBERS, targetUserId, JSON.stringify(targetMember)]);
        }
        await writeAuditLog({ action: "set_role", actorId: user.id, actorName: user.name, actorRole: role, targetUserId, reason: `role=${newRole}` });
        return res.status(200).json({ ok: true, modAction, targetUserId, role: newRole });
      }
    }
  }

  if (req.method === "PATCH") {
    if (mute) {
      return res.status(403).json({ ok: false, error: "user_muted", message: "Muted users cannot edit messages." });
    }
    const messageId = sanitizeText(body.messageId || "", 80);
    const text = sanitizeText(body.text, MAX_MESSAGE_LEN);
    if (!messageId || !text) {
      return res.status(400).json({ ok: false, error: "invalid_edit", message: "Message ID and non-empty text are required." });
    }
    const updated = await withKvLock(`nt:comm:lock:msg:${messageId}`, async () => {
      const raw = await kv(["GET", kMsg(messageId)]);
      if (!raw) return null;
      const msg = JSON.parse(raw);
      if (msg.userId !== user.id) return { __forbidden: true };
      if (msg.deletedAt) return { __deleted: true };
      const seq = Number(await kv(["INCR", K_SEQ]));
      msg.text = text;
      msg.editedAt = new Date().toISOString();
      msg.seq = seq;
      await kv(["SET", kMsg(messageId), JSON.stringify(msg)]);
      return publicMessage(msg);
    });
    if (!updated) return res.status(404).json({ ok: false, error: "not_found", message: "Message not found." });
    if (updated.__forbidden) return res.status(403).json({ ok: false, error: "forbidden", message: "You can only edit your own messages." });
    if (updated.__deleted) return res.status(400).json({ ok: false, error: "deleted", message: "Deleted messages cannot be edited." });
    await appendEvent({ seq: updated.seq, type: "edit", channel: updated.channel, messageId, message: updated });
    return res.status(200).json({ ok: true, message: updated });
  }

  if (req.method === "DELETE") {
    const messageId = sanitizeText(body.messageId || url.searchParams.get("messageId") || "", 80);
    if (!messageId) {
      return res.status(400).json({ ok: false, error: "missing_id", message: "messageId is required." });
    }
    const updated = await withKvLock(`nt:comm:lock:msg:${messageId}`, async () => {
      const raw = await kv(["GET", kMsg(messageId)]);
      if (!raw) return null;
      const msg = JSON.parse(raw);
      const isAuthor = msg.userId === user.id;
      if (!isAuthor && !isModOrHigher(role)) return { __forbidden: true };
      if (msg.deletedAt) return { __alreadyDeleted: true, pub: publicMessage(msg) };
      const seq = Number(await kv(["INCR", K_SEQ]));
      msg.deletedAt = new Date().toISOString();
      msg.deletedBy = isAuthor ? user.id : `${role}:${user.id}`;
      msg.text = "";
      msg.attachment = null;
      msg.reactions = {};
      msg.mentions = [];
      msg.seq = seq;
      await kv(["SET", kMsg(messageId), JSON.stringify(msg)]);
      const pub = publicMessage(msg);
      if (!isAuthor) {
        await writeAuditLog({
          action: "delete_message",
          actorId: user.id,
          actorName: user.name,
          actorRole: role,
          targetUserId: msg.userId,
          targetMessageId: messageId,
          channel: msg.channel,
          reason: sanitizeText(body.reason || "Moderator removal", 200),
        });
      }
      return pub;
    });
    if (!updated) return res.status(404).json({ ok: false, error: "not_found", message: "Message not found." });
    if (updated.__forbidden) return res.status(403).json({ ok: false, error: "forbidden", message: "Permission denied to delete this message." });
    if (updated.__alreadyDeleted) return res.status(200).json({ ok: true, message: updated.pub });
    await appendEvent({ seq: updated.seq, type: "delete", channel: updated.channel, messageId, message: updated });
    return res.status(200).json({ ok: true, message: updated });
  }

  return res.status(405).json({ ok: false, error: "method_not_allowed", message: "Method not allowed." });
}
