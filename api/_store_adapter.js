// Feature-flagged backend adapter for NobodyTrader (Phase S3).
// SECURITY:
// - Server-only module. Never import from frontend/browser code.
// - Redis remains the STRICT DEFAULT backend.
// - Supabase is selected ONLY when DATA_BACKEND=supabase AND Supabase env vars exist.
// - Never silently switches Production traffic.

import * as supa from "./_supabase_repo.js";
import { dbConfigured } from "./_db.js";
import { kv, kvConfigured, readJson, writeJson } from "./_workspace.js";

if (typeof window !== "undefined") {
  throw new Error("api/_store_adapter.js is server-only and must never run in the browser.");
}

/**
 * Canonical Redis key -> Supabase table mapping (Phase S3 Preparation).
 */
export const REDIS_TO_SUPABASE_MAP = Object.freeze({
  "nt:user:*": "users",
  "nt:handle:*": "users (handle index)",
  "nt:auth:google:*": "users (google_sub index)",
  "nt:ws:users": "users",
  "nt:session:*": "user_sessions",
  "nt:otp:*": "auth_tokens (kind='otp')",
  "nt:verify:*": "auth_tokens (kind='verify')",
  "nt:reset:*": "auth_tokens (kind='reset')",
  "nt:auth:gstate:*": "auth_tokens (kind='gstate')",
  "nt:auth:glink:*": "auth_tokens (kind='glink')",
  "nt:ws:session:*": "mentor_sessions",
  "nt:ws:sessions": "mentor_sessions",
  "nt:ws:rsv:*": "session_reservations",
  "nt:ws:myrsv:*": "session_reservations (user_id index)",
  "nt:ws:rsvcount:*": "mentor_sessions.seats_taken",
  "nt:comm:ch:*": "community_channels",
  "nt:comm:msg:*": "community_messages",
  "nt:comm:dedup:*": "community_messages (unique channel_id, author_id, client_msg_id)",
  "nt:comm:memberships": "community_memberships",
  "nt:comm:bans": "community_moderation (kind='ban')",
  "nt:comm:mutes": "community_moderation (kind='mute')",
  "nt:comm:read:*": "community_read_receipts",
  "nt:comm:mentions:*": "community_mentions",
  "nt:comm:audit": "audit_logs",
  "nt:gmeet:oauth:*": "google_meet_oauth (AES-256-GCM v1:)",
  "nt:gmeet:space:*": "google_meet_spaces",
  "nt:gmeet:spaces:*": "google_meet_spaces (host_user_id index)",
  "nt:ws:watchlist": "workspace_kv",
  "nt:ws:trades": "workspace_kv",
  "nt:ws:positions": "workspace_kv",
  "nt:ws:orders": "workspace_kv",
  "nt:ws:seeded": "workspace_kv",
  "nt:ws:seed_version": "workspace_kv",
});

/**
 * Resolves the active store backend.
 * Always defaults to "redis". When DATA_BACKEND=supabase is explicitly set,
 * ALWAYS returns "supabase" (never silently falls back to Redis if credentials
 * are missing — callers fail safely with DbNotConfiguredError / HTTP 503).
 */
export function getActiveBackend() {
  return supa.getDataBackend() === "supabase" ? "supabase" : "redis";
}

export function backendHealth() {
  return {
    requested: supa.getDataBackend(),
    active: getActiveBackend(),
    redisConfigured: kvConfigured(),
    supabaseConfigured: dbConfigured(),
  };
}

// ---------------------------------------------------------------------------
// 1. User profiles & lookups
// ---------------------------------------------------------------------------
export const usersStore = {
  async getByEmail(email, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.getUserByEmail(email, opts);
    }
    const normalized = String(email || "").trim().toLowerCase();
    if (!normalized) return null;
    const raw = await kv(["GET", `nt:user:${normalized}`]);
    return raw ? JSON.parse(raw) : null;
  },
  async upsert(user, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.upsertUser(user, opts);
    }
    const normalized = String(user?.email || "").trim().toLowerCase();
    await kv(["SET", `nt:user:${normalized}`, JSON.stringify(user)]);
    return user;
  },
};

// ---------------------------------------------------------------------------
// 2. Auth sessions & tokens
// ---------------------------------------------------------------------------
export const authStore = {
  async getSession(jti, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.getUserSession(jti, opts);
    }
    const raw = await kv(["GET", `nt:session:${String(jti || "")}`]);
    return raw ? JSON.parse(raw) : null;
  },
  async deleteSession(jti, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.deleteUserSession(jti, opts);
    }
    await kv(["DEL", `nt:session:${String(jti || "")}`]);
    return true;
  },
  async consumeToken(params, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.consumeAuthToken(params, opts);
    }
    throw new Error("Redis OTP/token consumption remains in api/auth.js CONSUME_LUA");
  },
};

// ---------------------------------------------------------------------------
// 3. Mentor sessions & atomic reservations
// ---------------------------------------------------------------------------
export const sessionsStore = {
  async list(filter = {}, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.listMentorSessions(filter, opts);
    }
    return readJson("nt:ws:sessions", []);
  },
  async reserve(params, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.reserveSession(params, opts);
    }
    throw new Error("Redis reservations remain in api/sessions.js RESERVE_LUA");
  },
  async cancel(params, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.cancelReservation(params, opts);
    }
    throw new Error("Redis cancellations remain in api/sessions.js CANCEL_LUA");
  },
};

// ---------------------------------------------------------------------------
// 4. Community
// ---------------------------------------------------------------------------
export const communityStore = {
  async listChannels(opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.listCommunityChannels(opts);
    }
    return readJson("nt:comm:channels", []);
  },
  async listMessages(channelId, paging, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.listChannelMessages(channelId, paging, opts);
    }
    return readJson(`nt:comm:msg:${String(channelId || "")}`, []);
  },
  async insertMessage(msg, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.insertCommunityMessage(msg, opts);
    }
    throw new Error("Redis community writes remain in api/community.js");
  },
};

// ---------------------------------------------------------------------------
// 5. Google Meet records (AES-256-GCM "v1:" preserved verbatim)
// ---------------------------------------------------------------------------
export const googleMeetStore = {
  async getOauth(userId, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.getMeetOauth(userId, opts);
    }
    const raw = await kv(["GET", `nt:gmeet:oauth:${String(userId || "")}`]);
    return raw ? JSON.parse(raw) : null;
  },
  async upsertOauth(params, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.upsertMeetOauth(params, opts);
    }
    const ciphertext = String(params?.encryptedRefreshToken || "");
    if (!ciphertext.startsWith("v1:")) {
      throw new Error("encryptedRefreshToken must use AES-256-GCM v1: format");
    }
    await kv(["SET", `nt:gmeet:oauth:${String(params.userId || "")}`, JSON.stringify(params)]);
    return params;
  },
  async deleteOauth(userId, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.deleteMeetOauth(userId, opts);
    }
    await kv(["DEL", `nt:gmeet:oauth:${String(userId || "")}`]);
    return true;
  },
};

// ---------------------------------------------------------------------------
// 6. Workspace KV
// ---------------------------------------------------------------------------
export const workspaceStore = {
  async get(key, fallback = null, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      const val = await supa.getWorkspaceKv(key, opts);
      return val === null ? fallback : val;
    }
    return readJson(key, fallback);
  },
  async set(key, value, opts) {
    if (getActiveBackend() === "supabase" || opts?.forceSupabase) {
      return supa.setWorkspaceKv(key, value, opts);
    }
    await writeJson(key, value);
    return { key, value };
  },
};
