// Server-side Supabase storage bridge for api/community.js (Phase S4 Stage 3).
// Implements the Redis-compatible KV ops used by api/community.js against
// Supabase PostgreSQL tables when DATA_BACKEND=supabase.
// SECURITY: Server-only; never exposes service-role keys; never falls back to Redis.

import { randomUUID } from "node:crypto";
import * as supa from "./_supabase_repo.js";

if (typeof window !== "undefined") {
  throw new Error("api/_community_supa_store.js is server-only and must never run in the browser.");
}

const KV_PREFIX = "nt:comm_kv:";
const HASH_PREFIX = "nt:comm_hash:";
const LIST_PREFIX = "nt:comm_list:";

function parseSetOpts(rest) {
  let nx = false;
  let exSec = null;
  for (let i = 0; i < rest.length; i += 1) {
    const f = String(rest[i] || "").toUpperCase();
    if (f === "NX") nx = true;
    if (f === "EX" && i + 1 < rest.length) {
      const n = Number(rest[i + 1]);
      if (Number.isFinite(n) && n > 0) exSec = n;
      i += 1;
    }
  }
  return { nx, exSec };
}

async function getScalar(key) {
  const rec = await supa.getWorkspaceKv(`${KV_PREFIX}${key}`);
  if (!rec || typeof rec !== "object") return null;
  if (rec.exp && Date.now() > Number(rec.exp)) {
    await supa.deleteWorkspaceKv(`${KV_PREFIX}${key}`).catch(() => {});
    return null;
  }
  return rec.v ?? null;
}

async function setScalar(key, value, { nx = false, exSec = null } = {}) {
  if (nx) {
    const ok = await supa.kvSetNxAtomic(`${KV_PREFIX}${key}`, value, exSec);
    return ok ? "OK" : null;
  }
  const exp = exSec ? Date.now() + exSec * 1000 : null;
  await supa.setWorkspaceKv(`${KV_PREFIX}${key}`, { v: value, exp });
  return "OK";
}

async function getHash(key) {
  const rec = await supa.getWorkspaceKv(`${HASH_PREFIX}${key}`);
  return rec && typeof rec === "object" && !Array.isArray(rec) ? rec : {};
}

async function getList(key) {
  const rec = await supa.getWorkspaceKv(`${LIST_PREFIX}${key}`);
  return Array.isArray(rec) ? rec : [];
}

function logMirrorError(label, err) {
  const summary = String(err?.message || "unknown_error").slice(0, 80);
  console.error("[community:mirror_error]", label, summary);
}

function observeMirror(label, promise) {
  return Promise.resolve(promise).catch((err) => {
    logMirrorError(label, err);
  });
}

function isSyntheticSeedMessage(msg) {
  const uid = String(msg?.userId || "");
  const id = String(msg?.id || "");
  return uid === "system-mentor" || uid.startsWith("system-") || id.startsWith("cmsg-seed-");
}

async function mirrorCommunityMessage(rawValue) {
  try {
    const msg = typeof rawValue === "string" ? JSON.parse(rawValue) : rawValue;
    if (!msg || !msg.id || !msg.channel || !msg.userId) return;
    // Preserve welcome/seed messages in workspace_kv without violating users(id) FK.
    if (isSyntheticSeedMessage(msg)) return;
    await supa.insertCommunityMessage({
      id: msg.id,
      channelId: msg.channel,
      authorId: msg.userId,
      clientMsgId: msg.clientMsgId || "",
      body: msg.deleted ? "" : String(msg.text || ""),
      replyToId: msg.replyTo?.id || null,
      attachmentMeta: msg.attachments || null,
    });
    if (msg.deleted) {
      await supa.softDeleteCommunityMessage(msg.id).catch((err) => logMirrorError("soft_delete", err));
    } else if (msg.editedAt || msg.reactions) {
      await supa.updateCommunityMessage({
        id: msg.id,
        body: String(msg.text || ""),
        reactions: msg.reactions || {},
      }).catch((err) => logMirrorError("update_message", err));
    }
  } catch (err) {
    logMirrorError("community_message", err);
  }
}

export async function communityKv(command) {
  const [rawOp, rawKey, ...rest] = command || [];
  const op = String(rawOp || "").toUpperCase();
  const key = String(rawKey || "");

  // --- EVAL operations (PUSH_AND_TRIM_LUA & RELEASE_LOCK_LUA) ---
  if (op === "EVAL") {
    const script = key;
    const numKeys = Number(rest[0] || 0);
    if (numKeys === 2 && script.includes("RPUSH") && script.includes("LTRIM")) {
      // ["EVAL", PUSH_AND_TRIM_LUA, 2, listKey, msgKey, msgJson, msgId, maxLen]
      const listKey = String(rest[1] || "");
      const msgKey = String(rest[2] || "");
      const msgJson = String(rest[3] || "{}");
      const msgId = String(rest[4] || "");
      const maxLen = Math.max(1, Number(rest[5]) || 1000);
      // Single atomic RPC persists workspace_kv record, trims channel list,
      // AND mirrors non-seed messages into public.community_messages in one transaction.
      const evicted = await supa.commPushAndTrimAtomic({
        listKey: `${LIST_PREFIX}${listKey}`,
        msgKey: `${KV_PREFIX}${msgKey}`,
        msgValue: msgJson,
        msgId,
        maxLen,
      });
      return evicted;
    }
    if (numKeys === 1 && script.includes("DEL")) {
      // ["EVAL", RELEASE_LOCK_LUA, 1, lockKey, token]
      const lockKey = String(rest[1] || "");
      const token = String(rest[2] || "");
      return supa.kvReleaseLockAtomic(`${KV_PREFIX}${lockKey}`, token);
    }
    throw new Error("Unsupported Supabase community EVAL script");
  }

  // --- Scalar operations ---
  if (op === "GET") {
    return getScalar(key);
  }

  if (op === "SET") {
    const value = rest[0] === undefined ? "" : String(rest[0]);
    const opts = parseSetOpts(rest.slice(1));
    const res = await setScalar(key, value, opts);

    // Mirror canonical non-seed community message writes to public.community_messages
    // via the atomic idempotent nt_insert_community_message RPC.
    if (res === "OK" && key.startsWith("nt:comm:msg:")) {
      await mirrorCommunityMessage(value);
    }
    return res;
  }

  if (op === "DEL") {
    if (key.startsWith("nt:comm:mentions:")) {
      await Promise.all([
        supa.deleteWorkspaceKv(`${KV_PREFIX}${key}`),
        supa.deleteWorkspaceKv(`${LIST_PREFIX}${key}`),
      ]);
      return 1;
    }
    await supa.deleteWorkspaceKv(`${KV_PREFIX}${key}`);
    return 1;
  }

  if (op === "INCR") {
    return supa.kvIncrAtomic(`${KV_PREFIX}${key}`, null);
  }

  if (op === "EXPIRE") {
    const seconds = Number(rest[0] || 0);
    return supa.kvExpireAtomic(`${KV_PREFIX}${key}`, seconds);
  }

  // --- Hash operations ---
  if (op === "HGET") {
    const field = String(rest[0] || "");
    const h = await getHash(key);
    return Object.prototype.hasOwnProperty.call(h, field) ? h[field] : null;
  }

  if (op === "HSET") {
    const fields = {};
    const mirrors = [];
    for (let i = 0; i + 1 < rest.length; i += 2) {
      const field = String(rest[i]);
      const val = String(rest[i + 1]);
      fields[field] = val;

      // Mirror structured tables (read receipts, bans, mutes, memberships)
      if (key.startsWith("nt:comm:read:")) {
        const userId = key.slice("nt:comm:read:".length);
        mirrors.push(observeMirror("read_receipt", supa.upsertReadReceipt({
          userId,
          channelId: field,
          lastReadSeq: Number(val) || 0,
        })));
      } else if (key === "nt:comm:bans" || key === "nt:comm:mutes") {
        try {
          const parsed = JSON.parse(val);
          mirrors.push(observeMirror("moderation", supa.addModerationAction({
            targetUserId: field,
            kind: key === "nt:comm:bans" ? "ban" : "mute",
            reason: String(parsed?.reason || ""),
            actorId: parsed?.by || null,
            expiresAt: parsed?.until || parsed?.expiresAt || null,
          })));
        } catch (err) { logMirrorError("moderation_parse", err); }
      } else if (key === "nt:comm:memberships") {
        try {
          const parsed = JSON.parse(val);
          if (parsed?.channelId) {
            mirrors.push(observeMirror("membership", supa.upsertChannelMembership({
              userId: field,
              channelId: parsed.channelId,
              role: parsed.role || "member",
              status: parsed.status || "active",
            })));
          }
        } catch (err) { logMirrorError("membership_parse", err); }
      }
    }
    const res = await supa.kvHsetAtomic(`${HASH_PREFIX}${key}`, fields);
    if (mirrors.length) await Promise.all(mirrors);
    return res;
  }

  if (op === "HDEL") {
    return supa.kvHdelAtomic(`${HASH_PREFIX}${key}`, rest.map(String));
  }

  if (op === "HGETALL") {
    const h = await getHash(key);
    const out = [];
    for (const [k, v] of Object.entries(h)) {
      out.push(k, v);
    }
    return out;
  }

  // --- List operations ---
  if (op === "LPUSH") {
    const items = rest.map((v) => String(v));
    const len = await supa.kvListPushAtomic(`${LIST_PREFIX}${key}`, [...items].reverse(), true);
    const mirrors = [];

    if (key === "nt:comm:audit") {
      for (const item of items) {
        try {
          const entry = JSON.parse(item);
          mirrors.push(observeMirror("audit_log", supa.appendAuditLog({
            actorId: entry?.actorId || entry?.by || null,
            action: String(entry?.action || "community_event"),
            targetType: "community",
            targetId: String(entry?.targetId || entry?.messageId || ""),
            meta: entry,
          })));
        } catch (err) { logMirrorError("audit_parse", err); }
      }
    } else if (key.startsWith("nt:comm:mentions:")) {
      const targetUserId = key.slice("nt:comm:mentions:".length);
      for (const item of items) {
        try {
          const entry = JSON.parse(item);
          if (entry?.messageId && entry?.channel && !entry.read) {
            mirrors.push(observeMirror("mention", supa.createMention({
              targetUserId,
              messageId: String(entry.messageId),
              channelId: String(entry.channel),
            })));
          }
        } catch (err) { logMirrorError("mention_parse", err); }
      }
    }
    if (mirrors.length) await Promise.all(mirrors);
    return len;
  }

  if (op === "RPUSH") {
    return supa.kvListPushAtomic(`${LIST_PREFIX}${key}`, rest.map((v) => String(v)), false);
  }

  if (op === "LRANGE") {
    const list = await getList(key);
    const len = list.length;
    let start = Number(rest[0] ?? 0);
    let stop = Number(rest[1] ?? -1);
    if (start < 0) start = Math.max(0, len + start);
    if (stop < 0) stop = len + stop;
    if (start >= len || start > stop) return [];
    return list.slice(start, Math.min(len, stop + 1));
  }

  if (op === "LTRIM") {
    return supa.kvListTrimAtomic(`${LIST_PREFIX}${key}`, Number(rest[0] ?? 0), Number(rest[1] ?? -1));
  }

  throw new Error(`Unsupported Supabase community KV op: ${op}`);
}

export async function communityKvMget(keys) {
  if (!Array.isArray(keys) || !keys.length) return [];
  return Promise.all(keys.map((k) => getScalar(String(k || ""))));
}

export async function withCommunityLock(lockKey, fn, opts = {}) {
  const attempts = Math.max(1, Number(opts.attempts || 40));
  const ttlSec = Math.max(1, Number(opts.ttlSec || 5));
  const token = randomUUID();
  let acquired = false;
  for (let i = 0; i < attempts; i += 1) {
    const res = await communityKv(["SET", lockKey, token, "NX", "EX", ttlSec]);
    if (res === "OK") {
      acquired = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 15 + (i % 5) * 5));
  }
  if (!acquired) {
    const err = new Error("Community resource is temporarily locked.");
    err.code = "lock_timeout";
    throw err;
  }
  try {
    return await fn();
  } finally {
    await supa.kvReleaseLockAtomic(`${KV_PREFIX}${lockKey}`, token).catch(() => {});
  }
}
