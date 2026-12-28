// Server-side Supabase storage bridge for api/auth.js (Phase S4 Stage 2).
// Maps api/auth.js KV commands onto normalized Supabase PostgreSQL tables when
// DATA_BACKEND=supabase. Never falls back silently to Redis.
// SECURITY: Server-only; never log OTPs, tokens, passwords, or service-role keys.

import { createHash } from "node:crypto";
import * as supa from "./_supabase_repo.js";

if (typeof window !== "undefined") {
  throw new Error("api/_auth_supa_store.js is server-only and must never run in the browser.");
}

const META_PREFIX = "nt:user_meta:";
const EPHEMERAL_PREFIX = "nt:ephemeral:";

function tokenHashOf(key) {
  return createHash("sha256").update(String(key || ""), "utf8").digest("hex");
}

function parseTokenKey(key) {
  if (key.startsWith("nt:otp:")) return { kind: "otp", email: key.slice(7).toLowerCase() };
  if (key.startsWith("nt:verify:")) return { kind: "verify", email: key.slice(10).toLowerCase() };
  if (key.startsWith("nt:reset:")) return { kind: "reset", email: key.slice(9).toLowerCase() };
  if (key.startsWith("nt:auth:gstate:")) return { kind: "gstate", email: null };
  if (key.startsWith("nt:auth:glink:")) return { kind: "glink", email: null };
  return null;
}

function parseOpts(rest) {
  let nx = false;
  let exSec = null;
  for (let i = 0; i < rest.length; i += 1) {
    const flag = String(rest[i] || "").toUpperCase();
    if (flag === "NX") nx = true;
    if (flag === "EX" && i + 1 < rest.length) {
      const n = Number(rest[i + 1]);
      if (Number.isFinite(n) && n > 0) exSec = n;
      i += 1;
    }
  }
  return { nx, exSec };
}

function userRowFromObj(obj) {
  const email = String(obj.email || "").trim().toLowerCase();
  const handle = String(obj.handle || obj.handleCore || email.split("@")[0] || obj.id).trim().toLowerCase();
  const role = ["member", "mentor", "admin"].includes(obj.role) ? obj.role : "member";
  const tier = ["Free", "Pro", "VIP", "Mentor"].includes(obj.tier) ? obj.tier : "Free";
  const status = ["active", "suspended", "deleted"].includes(obj.status) ? obj.status : "active";
  return {
    id: String(obj.id),
    email,
    handle,
    name: String(obj.name || email || "Trader").trim().slice(0, 120) || "Trader",
    role,
    tier,
    password_hash: obj.passwordHash || null,
    google_sub: obj.googleSub || null,
    email_verified: obj.emailVerified !== false,
    email_verified_at: obj.emailVerifiedAt || null,
    totp_enabled: Boolean(obj.totpEnabled),
    totp_secret: obj.totpSecret || null,
    recovery_hashes: Array.isArray(obj.recoveryHashes) ? obj.recoveryHashes : [],
    status,
    avatar_url: obj.avatarUrl || null,
  };
}

function userObjFromRow(row, meta = null) {
  if (!row) return null;
  const base = meta && typeof meta === "object" ? { ...meta } : {};
  return {
    ...base,
    id: row.id,
    email: String(row.email || "").toLowerCase(),
    handle: row.handle || base.handle || "",
    name: row.name,
    role: row.role,
    tier: row.tier,
    passwordHash: row.password_hash ?? base.passwordHash ?? null,
    googleSub: row.google_sub ?? base.googleSub ?? null,
    emailVerified: Boolean(row.email_verified),
    emailVerifiedAt: row.email_verified_at || base.emailVerifiedAt || null,
    totpEnabled: Boolean(row.totp_enabled),
    totpSecret: row.totp_secret ?? base.totpSecret ?? null,
    recoveryHashes: Array.isArray(row.recovery_hashes) ? row.recovery_hashes : (base.recoveryHashes || []),
    status: row.status || "active",
    avatarUrl: row.avatar_url || base.avatarUrl || null,
    tokenVersion: Number(base.tokenVersion ?? 1),
  };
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

export async function supabaseAuthKv(command) {
  const [rawOp, rawKey, ...rest] = command || [];
  const op = String(rawOp || "").toUpperCase();
  const key = String(rawKey || "");

  // --- EVAL CONSUME_LUA (atomic single-use token consumption) ---
  if (op === "EVAL") {
    // command = ["EVAL", CONSUME_LUA, "1", targetKey]
    const targetKey = String(rest[1] || "");
    const tok = parseTokenKey(targetKey);
    if (tok) {
      const hash = tokenHashOf(targetKey);
      const consumed = await supa.consumeAuthToken({
        kind: tok.kind,
        tokenHash: hash,
        email: tok.email,
      });
      if (!consumed) return null;
      return typeof consumed.payload?.raw === "string"
        ? consumed.payload.raw
        : JSON.stringify(consumed.payload || {});
    }
    const existing = await getEphemeral(targetKey);
    if (existing === null) return null;
    await supa.deleteWorkspaceKv(`${EPHEMERAL_PREFIX}${targetKey}`);
    return existing;
  }

  // --- Users (nt:user:<email>) ---
  if (key.startsWith("nt:user:")) {
    const email = key.slice(8).toLowerCase();
    if (op === "GET") {
      const [row, meta] = await Promise.all([
        supa.getUserByEmail(email),
        supa.getWorkspaceKv(`${META_PREFIX}${email}`),
      ]);
      return row ? JSON.stringify(userObjFromRow(row, meta)) : null;
    }
    if (op === "SET") {
      const valueStr = String(rest[0] || "{}");
      const { nx } = parseOpts(rest.slice(1));
      if (nx) {
        const existing = await supa.getUserByEmail(email);
        if (existing) return null;
      }
      const obj = JSON.parse(valueStr);
      const row = userRowFromObj({ ...obj, email });
      await supa.upsertUser(row);
      await supa.setWorkspaceKv(`${META_PREFIX}${email}`, obj);
      return "OK";
    }
    if (op === "DEL") {
      const existing = await supa.getUserByEmail(email);
      if (existing) await supa.deleteUser(existing.id);
      await supa.deleteWorkspaceKv(`${META_PREFIX}${email}`);
      return 1;
    }
  }

  // --- User sessions (nt:session:<jti>) ---
  if (key.startsWith("nt:session:")) {
    const jti = key.slice(11);
    if (op === "GET") {
      const row = await supa.getUserSession(jti);
      if (!row) return null;
      if (new Date(row.expires_at).getTime() <= Date.now()) {
        await supa.deleteUserSession(jti).catch(() => {});
        return null;
      }
      const meta = await supa.getWorkspaceKv(`${EPHEMERAL_PREFIX}${key}`);
      if (meta && typeof meta === "object" && meta.v) return String(meta.v);
      return JSON.stringify({ userId: row.user_id, exp: Math.floor(new Date(row.expires_at).getTime() / 1000) });
    }
    if (op === "SET") {
      const valueStr = String(rest[0] || "{}");
      const { exSec } = parseOpts(rest.slice(1));
      const parsed = JSON.parse(valueStr);
      const expiresAt = parsed.exp
        ? new Date(Number(parsed.exp) * 1000)
        : new Date(Date.now() + (exSec || 7 * 24 * 3600) * 1000);
      await supa.createUserSession({ jti, userId: String(parsed.userId || ""), expiresAt });
      await setEphemeral(key, valueStr, { exSec: exSec || 7 * 24 * 3600 });
      return "OK";
    }
    if (op === "DEL") {
      await supa.deleteUserSession(jti);
      await supa.deleteWorkspaceKv(`${EPHEMERAL_PREFIX}${key}`);
      return 1;
    }
  }

  // --- Single-use Auth tokens (otp, verify, reset, gstate, glink) ---
  const tok = parseTokenKey(key);
  if (tok) {
    const hash = tokenHashOf(key);
    if (op === "SET") {
      const valueStr = String(rest[0] || "{}");
      const { exSec } = parseOpts(rest.slice(1));
      let parsedPayload = {};
      try { parsedPayload = JSON.parse(valueStr); } catch { /* raw string */ }
      const expiresAt = parsedPayload?.exp && Number.isFinite(Number(parsedPayload.exp))
        ? new Date(Number(parsedPayload.exp) * 1000)
        : new Date(Date.now() + (exSec || 600) * 1000);
      // Keep raw string so CONSUME_LUA returns the exact original payload format.
      await supa.insertAuthToken({
        email: tok.email,
        kind: tok.kind,
        tokenHash: hash,
        payload: { raw: valueStr },
        expiresAt,
      });
      await setEphemeral(key, valueStr, { exSec: exSec || 600 });
      return "OK";
    }
    if (op === "GET") {
      return getEphemeral(key);
    }
    if (op === "DEL") {
      await Promise.all([
        supa.deleteAuthTokenByHash({ kind: tok.kind, tokenHash: hash }),
        supa.deleteWorkspaceKv(`${EPHEMERAL_PREFIX}${key}`),
      ]);
      return 1;
    }
  }

  // --- Handle index (nt:handle:<handle>) ---
  if (key.startsWith("nt:handle:")) {
    const handle = key.slice(10).toLowerCase();
    if (op === "GET") {
      const u = await supa.getUserByHandle(handle);
      if (u) return u.id;
      return getEphemeral(key);
    }
    if (op === "SET") {
      const userId = String(rest[0] || "");
      const { nx } = parseOpts(rest.slice(1));
      if (nx) {
        const u = await supa.getUserByHandle(handle);
        if (u && u.id !== userId) return null;
      }
      return setEphemeral(key, userId, { nx });
    }
    if (op === "DEL") {
      await supa.deleteWorkspaceKv(`${EPHEMERAL_PREFIX}${key}`);
      return 1;
    }
  }

  // --- Google sub link index (nt:auth:google:<sub>) ---
  if (key.startsWith("nt:auth:google:")) {
    const sub = key.slice(15);
    if (op === "GET") {
      const u = await supa.getUserByGoogleSub(sub);
      if (u) return String(u.email || "").toLowerCase();
      return getEphemeral(key);
    }
    if (op === "SET") {
      const email = String(rest[0] || "").toLowerCase();
      const { nx } = parseOpts(rest.slice(1));
      if (nx) {
        const u = await supa.getUserByGoogleSub(sub);
        if (u && String(u.email || "").toLowerCase() !== email) return null;
      }
      return setEphemeral(key, email, { nx });
    }
    if (op === "DEL") {
      await supa.deleteWorkspaceKv(`${EPHEMERAL_PREFIX}${key}`);
      return 1;
    }
  }

  // --- Ephemeral keys: rate limits, OTP cooldown/tries, TOTP pending, locks ---
  if (op === "GET") return getEphemeral(key);
  if (op === "SET") {
    const { nx, exSec } = parseOpts(rest.slice(1));
    return setEphemeral(key, rest[0], { nx, exSec });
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

  throw new Error(`Unsupported Supabase auth KV op: ${op}`);
}

export async function withSupabaseAuthLock(lockKey, fn) {
  const claimed = await supabaseAuthKv(["SET", lockKey, "1", "NX", "EX", 10]);
  if (!claimed) {
    const err = new Error("Resource is temporarily locked.");
    err.code = "lock_timeout";
    throw err;
  }
  try {
    return await fn();
  } finally {
    await supabaseAuthKv(["DEL", lockKey]).catch(() => {});
  }
}
