// Server-side Supabase storage bridge for api/google-meet.js (Phase S4 Stage 4).
// Maps Google Meet OAuth records, encrypted refresh tokens (v1: AES-256-GCM),
// single-use OAuth states, meeting spaces, and rate limits onto Supabase tables
// when DATA_BACKEND=supabase. Never falls back silently to Redis.
// SECURITY: Server-only; never log tokens, states, or service-role keys.

import { createHash } from "node:crypto";
import * as supa from "./_supabase_repo.js";

if (typeof window !== "undefined") {
  throw new Error("api/_gmeet_supa_store.js is server-only and must never run in the browser.");
}

const META_PREFIX = "nt:gmeet_meta:";
const EPHEMERAL_PREFIX = "nt:gmeet_kv:";
const SET_PREFIX = "nt:gmeet_set:";

function tokenHashOf(key) {
  return createHash("sha256").update(String(key || ""), "utf8").digest("hex");
}

function parseOpts(rest) {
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

async function getEphemeral(key) {
  const rec = await supa.getWorkspaceKv(`${EPHEMERAL_PREFIX}${key}`);
  if (!rec || typeof rec !== "object") return null;
  if (rec.exp && Date.now() > Number(rec.exp)) {
    await supa.deleteWorkspaceKv(`${EPHEMERAL_PREFIX}${key}`).catch(() => {});
    return null;
  }
  return rec.v ?? null;
}

async function setEphemeral(key, value, { nx = false, exSec = null } = {}) {
  if (nx) {
    const ok = await supa.kvSetNxAtomic(`${EPHEMERAL_PREFIX}${key}`, value, exSec);
    return ok ? "OK" : null;
  }
  const exp = exSec ? Date.now() + exSec * 1000 : null;
  await supa.setWorkspaceKv(`${EPHEMERAL_PREFIX}${key}`, { v: value, exp });
  return "OK";
}

export async function gmeetKv(command) {
  const [rawOp, rawKey, ...rest] = command || [];
  const op = String(rawOp || "").toUpperCase();
  const key = String(rawKey || "");

  // --- Atomic single-use OAuth state consumption (EVAL CONSUME_STATE_LUA) ---
  if (op === "EVAL") {
    const targetKey = String(rest[1] || "");
    const hash = tokenHashOf(targetKey);
    const consumed = await supa.consumeAuthToken({
      kind: "gstate",
      tokenHash: hash,
      email: null,
    });
    if (!consumed) return null;
    await supa.deleteWorkspaceKv(`${EPHEMERAL_PREFIX}${targetKey}`).catch(() => {});
    return typeof consumed.payload?.raw === "string"
      ? consumed.payload.raw
      : JSON.stringify(consumed.payload || {});
  }

  // --- Google Meet OAuth record (AES-256-GCM "v1:" preserved verbatim) ---
  if (key.startsWith("nt:gmeet:oauth:")) {
    const userId = key.slice("nt:gmeet:oauth:".length);
    if (op === "GET") {
      const [row, meta] = await Promise.all([
        supa.getMeetOauth(userId),
        supa.getWorkspaceKv(`${META_PREFIX}${key}`),
      ]);
      if (!row) return null;
      const merged = meta && typeof meta === "object"
        ? { ...meta, encryptedRefreshToken: row.encrypted_refresh_token, scope: row.scope }
        : {
          userId: row.user_id,
          encryptedRefreshToken: row.encrypted_refresh_token,
          scope: row.scope,
          connectedAt: row.connected_at,
          updatedAt: row.updated_at,
        };
      return JSON.stringify(merged);
    }
    if (op === "SET") {
      const valueStr = String(rest[0] || "{}");
      const parsed = JSON.parse(valueStr);
      const ciphertext = String(parsed?.encryptedRefreshToken || "");
      if (!ciphertext.startsWith("v1:")) {
        throw new Error("Refusing to persist non-v1 Google Meet refresh token");
      }
      await supa.upsertMeetOauth({
        userId,
        encryptedRefreshToken: ciphertext,
        scope: parsed?.scope,
      });
      await supa.setWorkspaceKv(`${META_PREFIX}${key}`, parsed);
      return "OK";
    }
    if (op === "DEL") {
      await supa.deleteMeetOauth(userId);
      await supa.deleteWorkspaceKv(`${META_PREFIX}${key}`);
      return 1;
    }
  }

  // --- Google Meet OAuth state (single-use via auth_tokens kind='gstate') ---
  if (key.startsWith("nt:gmeet:state:")) {
    const hash = tokenHashOf(key);
    if (op === "SET") {
      const valueStr = String(rest[0] || "{}");
      const { exSec } = parseOpts(rest.slice(1));
      const expiresAt = new Date(Date.now() + (exSec || 600) * 1000);
      await supa.insertAuthToken({
        email: null,
        kind: "gstate",
        tokenHash: hash,
        payload: { raw: valueStr },
        expiresAt,
      });
      await setEphemeral(key, valueStr, { exSec: exSec || 600 });
      return "OK";
    }
    if (op === "GET") return getEphemeral(key);
    if (op === "DEL") {
      await supa.deleteWorkspaceKv(`${EPHEMERAL_PREFIX}${key}`);
      return 1;
    }
  }

  // --- Google Meet space records ---
  if (key.startsWith("nt:gmeet:space:")) {
    const spaceId = key.slice("nt:gmeet:space:".length);
    if (op === "GET") {
      const [row, meta] = await Promise.all([
        supa.getMeetSpace(spaceId),
        supa.getWorkspaceKv(`${META_PREFIX}${key}`),
      ]);
      if (!row && !meta) return null;
      const merged = meta && typeof meta === "object"
        ? { ...meta }
        : {
          spaceId: row.space_id,
          hostUserId: row.host_user_id,
          meetingUri: row.meet_uri,
          spaceName: row.space_name,
          createdAt: row.created_at,
        };
      return JSON.stringify(merged);
    }
    if (op === "SET") {
      const valueStr = String(rest[0] || "{}");
      const parsed = JSON.parse(valueStr);
      await supa.upsertMeetSpace({
        spaceId,
        hostUserId: parsed?.hostUserId || parsed?.ownerUserId || null,
        meetUri: String(parsed?.meetingUri || parsed?.meetUri || ""),
        spaceName: String(parsed?.spaceName || ""),
      });
      await supa.setWorkspaceKv(`${META_PREFIX}${key}`, parsed);
      return "OK";
    }
    if (op === "DEL") {
      await Promise.all([
        supa.deleteMeetSpace(spaceId),
        supa.deleteWorkspaceKv(`${META_PREFIX}${key}`),
      ]);
      return 1;
    }
  }

  // --- Host space index set (nt:gmeet:spaces:<userId>) ---
  if (key.startsWith("nt:gmeet:spaces:")) {
    const setKey = `${SET_PREFIX}${key}`;
    if (op === "SADD") {
      return supa.kvSaddAtomic(setKey, rest.map(String));
    }
    if (op === "SMEMBERS") {
      const existing = await supa.getWorkspaceKv(setKey);
      return Array.isArray(existing) ? existing : [];
    }
    if (op === "SREM") {
      return supa.kvSremAtomic(setKey, rest.map(String));
    }
  }

  // --- Rate limits & locks ---
  if (op === "GET") return getEphemeral(key);
  if (op === "SET") {
    const { nx, exSec } = parseOpts(rest.slice(1));
    return setEphemeral(key, String(rest[0] ?? ""), { nx, exSec });
  }
  if (op === "DEL") {
    await supa.deleteWorkspaceKv(`${EPHEMERAL_PREFIX}${key}`);
    return 1;
  }
  if (op === "INCR") {
    return supa.kvIncrAtomic(`${EPHEMERAL_PREFIX}${key}`, null);
  }
  if (op === "EXPIRE") {
    const seconds = Number(rest[0] || 0);
    return supa.kvExpireAtomic(`${EPHEMERAL_PREFIX}${key}`, seconds);
  }

  throw new Error(`Unsupported Supabase Google Meet KV op: ${op}`);
}

export async function withGmeetLock(lockKey, fn) {
  const claimed = await gmeetKv(["SET", lockKey, "1", "NX", "EX", 10]);
  if (!claimed) {
    const err = new Error("Google Meet resource is temporarily locked.");
    err.code = "lock_timeout";
    throw err;
  }
  try {
    return await fn();
  } finally {
    await gmeetKv(["DEL", lockKey]).catch(() => {});
  }
}
