// Server-side Supabase PostgreSQL client for NobodyTrader (Phase S1 foundation).
// SECURITY: Never import this file from browser/frontend code.
// Uses SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY strictly on the server.

if (typeof window !== "undefined") {
  throw new Error("api/_db.js is server-only and must never run in the browser.");
}

let _cachedClient = null;
let _cachedUrl = "";
let _cachedKeyHash = "";

export class DbNotConfiguredError extends Error {
  constructor(message = "Database is not configured on the server.") {
    super(message);
    this.name = "DbNotConfiguredError";
    this.code = "db_not_configured";
  }
}

export function missingDbEnv() {
  const missing = [];
  if (!String(process.env.SUPABASE_URL || "").trim()) missing.push("SUPABASE_URL");
  if (!String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim()) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  return missing;
}

export function dbConfigured() {
  return missingDbEnv().length === 0;
}

export function dbNotConfiguredResponse(res) {
  return res.status(503).json({
    ok: false,
    error: "db_not_configured",
    message: "Database service is not configured yet.",
  });
}

async function hashShort(value) {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(String(value || ""), "utf8").digest("hex").slice(0, 12);
}

/**
 * Returns a cached server-side @supabase/supabase-js client.
 * Fails safely if SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing.
 */
export async function getDb() {
  if (!dbConfigured()) {
    throw new DbNotConfiguredError();
  }
  const url = String(process.env.SUPABASE_URL).trim();
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY).trim();
  const keyHash = await hashShort(serviceKey);

  if (_cachedClient && _cachedUrl === url && _cachedKeyHash === keyHash) {
    return _cachedClient;
  }

  let createClient;
  try {
    ({ createClient } = await import("@supabase/supabase-js"));
  } catch {
    throw new DbNotConfiguredError("Supabase client dependency is not installed.");
  }

  _cachedClient = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  _cachedUrl = url;
  _cachedKeyHash = keyHash;
  return _cachedClient;
}

export async function reserveSessionAtomic({ sessionId, userId, reservationId }) {
  const db = await getDb();
  const { data, error } = await db.rpc("nt_reserve_session", {
    p_session_id: String(sessionId || ""),
    p_user_id: String(userId || ""),
    p_reservation_id: String(reservationId || ""),
  });
  if (error) throw new Error(`DB reserve_session failed (${error.code || "error"})`);
  return data;
}

export async function cancelReservationAtomic({ sessionId, userId }) {
  const db = await getDb();
  const { data, error } = await db.rpc("nt_cancel_reservation", {
    p_session_id: String(sessionId || ""),
    p_user_id: String(userId || ""),
  });
  if (error) throw new Error(`DB cancel_reservation failed (${error.code || "error"})`);
  return data;
}

export async function consumeAuthTokenAtomic({ kind, tokenHash, email = null }) {
  const db = await getDb();
  const { data, error } = await db.rpc("nt_consume_auth_token", {
    p_kind: String(kind || ""),
    p_token_hash: String(tokenHash || ""),
    p_email: email ? String(email).trim().toLowerCase() : null,
  });
  if (error) throw new Error(`DB consume_auth_token failed (${error.code || "error"})`);
  return data;
}

export async function insertCommunityMessageAtomic({
  id,
  channelId,
  authorId,
  clientMsgId = "",
  body = "",
  replyToId = null,
  attachmentMeta = null,
}) {
  const db = await getDb();
  const { data, error } = await db.rpc("nt_insert_community_message", {
    p_id: String(id || ""),
    p_channel_id: String(channelId || ""),
    p_author_id: String(authorId || ""),
    p_client_msg_id: String(clientMsgId || ""),
    p_body: String(body || ""),
    p_reply_to_id: replyToId ? String(replyToId) : null,
    p_attachment_meta: attachmentMeta,
  });
  if (error) throw new Error(`DB insert_community_message failed (${error.code || "error"})`);
  return data;
}
