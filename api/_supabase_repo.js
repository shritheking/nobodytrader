// Server-side Supabase repository layer & feature flag (Phase S2 + S3).
// SECURITY: Never import this file from frontend/browser code.
// Traffic remains on Redis by default (DATA_BACKEND defaults to "redis").

import {
  DbNotConfiguredError,
  cancelReservationAtomic,
  consumeAuthTokenAtomic,
  dbConfigured,
  getDb,
  insertCommunityMessageAtomic,
  reserveSessionAtomic,
} from "./_db.js";

if (typeof window !== "undefined") {
  throw new Error("api/_supabase_repo.js is server-only and must never run in the browser.");
}

/**
 * Returns the requested data backend feature flag.
 * Defaults strictly to "redis". Only returns "supabase" when explicitly opted in
 * via DATA_BACKEND=supabase.
 */
export function getDataBackend() {
  const raw = String(process.env.DATA_BACKEND || "").trim().toLowerCase();
  return raw === "supabase" ? "supabase" : "redis";
}

export function isSupabaseEnabled() {
  return getDataBackend() === "supabase" && dbConfigured();
}

export function assertSupabaseReady() {
  if (!dbConfigured()) {
    throw new DbNotConfiguredError();
  }
}

async function resolveDb(opts) {
  if (opts && opts.db) return opts.db;
  return getDb();
}

function wrapDbError(op, error) {
  const code = error && error.code ? String(error.code) : "error";
  return new Error(`Supabase ${op} failed (${code})`);
}

// ---------------------------------------------------------------------------
// 1. Users (mirrors nt:user:*, nt:handle:*, nt:auth:google:*, nt:ws:users)
// ---------------------------------------------------------------------------
export async function getUserById(id, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("users")
    .select("*")
    .eq("id", String(id || ""))
    .maybeSingle();
  if (error) throw wrapDbError("getUserById", error);
  return data || null;
}

export async function getUserByEmail(email, opts) {
  const db = await resolveDb(opts);
  const normalized = String(email || "").trim().toLowerCase();
  if (!normalized) return null;
  const { data, error } = await db
    .from("users")
    .select("*")
    .eq("email", normalized)
    .maybeSingle();
  if (error) throw wrapDbError("getUserByEmail", error);
  return data || null;
}

export async function getUserByHandle(handle, opts) {
  const db = await resolveDb(opts);
  const normalized = String(handle || "").trim().toLowerCase();
  if (!normalized) return null;
  const { data, error } = await db
    .from("users")
    .select("*")
    .eq("handle", normalized)
    .maybeSingle();
  if (error) throw wrapDbError("getUserByHandle", error);
  return data || null;
}

export async function getUserByGoogleSub(googleSub, opts) {
  const db = await resolveDb(opts);
  const sub = String(googleSub || "").trim();
  if (!sub) return null;
  const { data, error } = await db
    .from("users")
    .select("*")
    .eq("google_sub", sub)
    .maybeSingle();
  if (error) throw wrapDbError("getUserByGoogleSub", error);
  return data || null;
}

export async function listUsers({ limit = 200, status = null } = {}, opts) {
  const db = await resolveDb(opts);
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 200));
  let q = db.from("users").select("id,email,handle,name,role,tier,email_verified,status,avatar_url,created_at,updated_at").order("created_at", { ascending: false }).limit(safeLimit);
  if (status) q = q.eq("status", String(status));
  const { data, error } = await q;
  if (error) throw wrapDbError("listUsers", error);
  return Array.isArray(data) ? data : [];
}

export async function upsertUser(user, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("users")
    .upsert(user, { onConflict: "id" })
    .select("*")
    .single();
  if (error) throw wrapDbError("upsertUser", error);
  return data;
}

export async function deleteUser(id, opts) {
  const db = await resolveDb(opts);
  const { error } = await db.from("users").delete().eq("id", String(id || ""));
  if (error) throw wrapDbError("deleteUser", error);
  return true;
}

// ---------------------------------------------------------------------------
// 2. User sessions & Auth tokens (nt:session:*, nt:otp:*, nt:verify:*, nt:reset:*, nt:auth:gstate/glink:*)
// ---------------------------------------------------------------------------
export async function createUserSession({ jti, userId, expiresAt }, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("user_sessions")
    .insert({
      jti: String(jti || ""),
      user_id: String(userId || ""),
      expires_at: expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt || ""),
    })
    .select("*")
    .single();
  if (error) throw wrapDbError("createUserSession", error);
  return data;
}

export async function getAuthContextAtomic(jti, email, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_get_auth_context", {
    p_jti: String(jti || ""),
    p_email: String(email || "").trim().toLowerCase(),
  });
  if (error) throw wrapDbError("getAuthContextAtomic", error);
  return data && data.session && data.user ? data : null;
}

export async function getCommRequestContextAtomic(jti, email, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_get_comm_request_context", {
    p_jti: String(jti || ""),
    p_email: String(email || "").trim().toLowerCase(),
  });
  if (error) throw wrapDbError("getCommRequestContextAtomic", error);
  return data && data.session && data.user ? data : null;
}

export async function getUserSession(jti, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("user_sessions")
    .select("*")
    .eq("jti", String(jti || ""))
    .maybeSingle();
  if (error) throw wrapDbError("getUserSession", error);
  return data || null;
}

export async function deleteUserSession(jti, opts) {
  const db = await resolveDb(opts);
  const { error } = await db.from("user_sessions").delete().eq("jti", String(jti || ""));
  if (error) throw wrapDbError("deleteUserSession", error);
  return true;
}

export async function deleteUserSessionsByUser(userId, opts) {
  const db = await resolveDb(opts);
  const { error } = await db.from("user_sessions").delete().eq("user_id", String(userId || ""));
  if (error) throw wrapDbError("deleteUserSessionsByUser", error);
  return true;
}

export async function insertAuthToken({ email = null, kind, tokenHash, payload = {}, expiresAt }, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("auth_tokens")
    .insert({
      email: email ? String(email).trim().toLowerCase() : null,
      kind: String(kind || ""),
      token_hash: String(tokenHash || ""),
      payload,
      expires_at: expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt || ""),
    })
    .select("*")
    .single();
  if (error) throw wrapDbError("insertAuthToken", error);
  return data;
}

export async function getLatestAuthToken({ kind, email }, opts) {
  const db = await resolveDb(opts);
  const normalized = String(email || "").trim().toLowerCase();
  const { data, error } = await db
    .from("auth_tokens")
    .select("*")
    .eq("kind", String(kind || ""))
    .eq("email", normalized)
    .is("consumed_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw wrapDbError("getLatestAuthToken", error);
  return data || null;
}

export async function incrementAuthTokenAttempts(id, currentAttempts, opts) {
  const db = await resolveDb(opts);
  const next = Math.min(10, Math.max(0, (Number(currentAttempts) || 0) + 1));
  const { data, error } = await db
    .from("auth_tokens")
    .update({ attempts: next })
    .eq("id", String(id || ""))
    .select("*")
    .single();
  if (error) throw wrapDbError("incrementAuthTokenAttempts", error);
  return data;
}

export async function consumeAuthToken({ kind, tokenHash, email = null }, opts) {
  if (opts && opts.db) {
    const { data, error } = await opts.db.rpc("nt_consume_auth_token", {
      p_kind: String(kind || ""),
      p_token_hash: String(tokenHash || ""),
      p_email: email ? String(email).trim().toLowerCase() : null,
    });
    if (error) throw wrapDbError("consumeAuthToken", error);
    return data && data.id ? data : null;
  }
  const data = await consumeAuthTokenAtomic({ kind, tokenHash, email });
  return data && data.id ? data : null;
}

export async function deleteExpiredAuthTokens(opts) {
  const db = await resolveDb(opts);
  const { error } = await db.from("auth_tokens").delete().lt("expires_at", new Date().toISOString());
  if (error) throw wrapDbError("deleteExpiredAuthTokens", error);
  return true;
}

// ---------------------------------------------------------------------------
// 3. Mentor sessions & atomic reservations (nt:ws:session:*, nt:ws:rsv:*, nt:ws:myrsv:*)
// ---------------------------------------------------------------------------
export async function listMentorSessions({ status = null } = {}, opts) {
  const db = await resolveDb(opts);
  let q = db.from("mentor_sessions").select("*").order("start_time", { ascending: false, nullsFirst: false });
  if (status) q = q.eq("status", String(status));
  const { data, error } = await q;
  if (error) throw wrapDbError("listMentorSessions", error);
  return Array.isArray(data) ? data : [];
}

export async function getMentorSession(sessionId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("mentor_sessions")
    .select("*")
    .eq("id", String(sessionId || ""))
    .maybeSingle();
  if (error) throw wrapDbError("getMentorSession", error);
  return data || null;
}

export async function upsertMentorSession(session, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("mentor_sessions")
    .upsert(session, { onConflict: "id" })
    .select("*")
    .single();
  if (error) throw wrapDbError("upsertMentorSession", error);
  return data;
}

export async function deleteMentorSession(sessionId, opts) {
  const db = await resolveDb(opts);
  const { error } = await db.from("mentor_sessions").delete().eq("id", String(sessionId || ""));
  if (error) throw wrapDbError("deleteMentorSession", error);
  return true;
}

export async function reserveSession({ sessionId, userId, reservationId }, opts) {
  if (opts && opts.db) {
    const { data, error } = await opts.db.rpc("nt_reserve_session", {
      p_session_id: String(sessionId || ""),
      p_user_id: String(userId || ""),
      p_reservation_id: String(reservationId || ""),
    });
    if (error) throw wrapDbError("reserveSession", error);
    return data;
  }
  return reserveSessionAtomic({ sessionId, userId, reservationId });
}

export async function cancelReservation({ sessionId, userId }, opts) {
  if (opts && opts.db) {
    const { data, error } = await opts.db.rpc("nt_cancel_reservation", {
      p_session_id: String(sessionId || ""),
      p_user_id: String(userId || ""),
    });
    if (error) throw wrapDbError("cancelReservation", error);
    return data;
  }
  return cancelReservationAtomic({ sessionId, userId });
}

export async function listUserReservations(userId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("session_reservations")
    .select("*")
    .eq("user_id", String(userId || ""))
    .order("created_at", { ascending: false });
  if (error) throw wrapDbError("listUserReservations", error);
  return Array.isArray(data) ? data : [];
}

export async function listSessionReservations(sessionId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("session_reservations")
    .select("*")
    .eq("session_id", String(sessionId || ""))
    .order("created_at", { ascending: true });
  if (error) throw wrapDbError("listSessionReservations", error);
  return Array.isArray(data) ? data : [];
}

// ---------------------------------------------------------------------------
// 4. Community (nt:comm:*)
// ---------------------------------------------------------------------------
export async function listCommunityChannels(opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("community_channels")
    .select("*")
    .order("sort_order", { ascending: true });
  if (error) throw wrapDbError("listCommunityChannels", error);
  return Array.isArray(data) ? data : [];
}

export async function getCommunityChannel(channelId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("community_channels")
    .select("*")
    .eq("id", String(channelId || ""))
    .maybeSingle();
  if (error) throw wrapDbError("getCommunityChannel", error);
  return data || null;
}

export async function listChannelMessages(channelId, { limit = 50, beforeSeq = null } = {}, opts) {
  const db = await resolveDb(opts);
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  let q = db
    .from("community_messages")
    .select("*")
    .eq("channel_id", String(channelId || ""))
    .is("deleted_at", null)
    .order("seq", { ascending: false })
    .limit(safeLimit);
  if (beforeSeq !== null && beforeSeq !== undefined && Number.isFinite(Number(beforeSeq))) {
    q = q.lt("seq", Number(beforeSeq));
  }
  const { data, error } = await q;
  if (error) throw wrapDbError("listChannelMessages", error);
  return Array.isArray(data) ? data : [];
}

export async function insertCommunityMessage(msg, opts) {
  if (opts && opts.db) {
    const { data, error } = await opts.db.rpc("nt_insert_community_message", {
      p_id: String(msg.id || ""),
      p_channel_id: String(msg.channelId || ""),
      p_author_id: String(msg.authorId || ""),
      p_client_msg_id: String(msg.clientMsgId || ""),
      p_body: String(msg.body || ""),
      p_reply_to_id: msg.replyToId ? String(msg.replyToId) : null,
      p_attachment_meta: msg.attachmentMeta ?? null,
    });
    if (error) throw wrapDbError("insertCommunityMessage", error);
    return data;
  }
  return insertCommunityMessageAtomic(msg);
}

export async function updateCommunityMessage({ id, body, reactions }, opts) {
  const db = await resolveDb(opts);
  const patch = { edited_at: new Date().toISOString() };
  if (body !== undefined) patch.body = String(body);
  if (reactions !== undefined) patch.reactions = reactions;
  const { data, error } = await db
    .from("community_messages")
    .update(patch)
    .eq("id", String(id || ""))
    .select("*")
    .single();
  if (error) throw wrapDbError("updateCommunityMessage", error);
  return data;
}

export async function softDeleteCommunityMessage(id, opts) {
  const db = await resolveDb(opts);
  const { error } = await db
    .from("community_messages")
    .update({ deleted_at: new Date().toISOString(), body: "" })
    .eq("id", String(id || ""));
  if (error) throw wrapDbError("softDeleteCommunityMessage", error);
  return true;
}

export async function upsertChannelMembership({ userId, channelId, role = "member", status = "active" }, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("community_memberships")
    .upsert({
      user_id: String(userId || ""),
      channel_id: String(channelId || ""),
      role: String(role),
      status: String(status),
    }, { onConflict: "user_id,channel_id" })
    .select("*")
    .single();
  if (error) throw wrapDbError("upsertChannelMembership", error);
  return data;
}

export async function listChannelMembers(channelId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("community_memberships")
    .select("*")
    .eq("channel_id", String(channelId || ""))
    .eq("status", "active");
  if (error) throw wrapDbError("listChannelMembers", error);
  return Array.isArray(data) ? data : [];
}

export async function addModerationAction({ targetUserId, kind, reason = "", actorId = null, expiresAt = null }, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("community_moderation")
    .insert({
      target_user_id: String(targetUserId || ""),
      kind: String(kind || ""),
      reason: String(reason || ""),
      actor_id: actorId ? String(actorId) : null,
      expires_at: expiresAt ? (expiresAt instanceof Date ? expiresAt.toISOString() : String(expiresAt)) : null,
    })
    .select("*")
    .single();
  if (error) throw wrapDbError("addModerationAction", error);
  return data;
}

export async function getActiveModeration(targetUserId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("community_moderation")
    .select("*")
    .eq("target_user_id", String(targetUserId || ""))
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
  if (error) throw wrapDbError("getActiveModeration", error);
  return Array.isArray(data) ? data : [];
}

export async function upsertReadReceipt({ userId, channelId, lastReadSeq }, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("community_read_receipts")
    .upsert({
      user_id: String(userId || ""),
      channel_id: String(channelId || ""),
      last_read_seq: Math.max(0, Number(lastReadSeq) || 0),
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id,channel_id" })
    .select("*")
    .single();
  if (error) throw wrapDbError("upsertReadReceipt", error);
  return data;
}

export async function listReadReceipts(userId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("community_read_receipts")
    .select("*")
    .eq("user_id", String(userId || ""));
  if (error) throw wrapDbError("listReadReceipts", error);
  return Array.isArray(data) ? data : [];
}

export async function createMention({ targetUserId, messageId, channelId }, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("community_mentions")
    .upsert({
      target_user_id: String(targetUserId || ""),
      message_id: String(messageId || ""),
      channel_id: String(channelId || ""),
    }, { onConflict: "target_user_id,message_id" })
    .select("*")
    .single();
  if (error) throw wrapDbError("createMention", error);
  return data;
}

export async function listUnreadMentions(targetUserId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("community_mentions")
    .select("*")
    .eq("target_user_id", String(targetUserId || ""))
    .is("read_at", null)
    .order("created_at", { ascending: false });
  if (error) throw wrapDbError("listUnreadMentions", error);
  return Array.isArray(data) ? data : [];
}

export async function markMentionRead(id, opts) {
  const db = await resolveDb(opts);
  const { error } = await db
    .from("community_mentions")
    .update({ read_at: new Date().toISOString() })
    .eq("id", String(id || ""));
  if (error) throw wrapDbError("markMentionRead", error);
  return true;
}

// ---------------------------------------------------------------------------
// 5. Google Meet OAuth & Spaces (nt:gmeet:oauth:*, nt:gmeet:space:*, nt:gmeet:spaces:*)
//    Preserves AES-256-GCM "v1:" ciphertext verbatim.
// ---------------------------------------------------------------------------
export async function getMeetOauth(userId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("google_meet_oauth")
    .select("*")
    .eq("user_id", String(userId || ""))
    .maybeSingle();
  if (error) throw wrapDbError("getMeetOauth", error);
  return data || null;
}

export async function upsertMeetOauth({ userId, encryptedRefreshToken, scope }, opts) {
  const ciphertext = String(encryptedRefreshToken || "");
  if (!ciphertext.startsWith("v1:")) {
    throw new Error("encryptedRefreshToken must use AES-256-GCM v1: format");
  }
  const db = await resolveDb(opts);
  const row = {
    user_id: String(userId || ""),
    encrypted_refresh_token: ciphertext,
  };
  if (scope) row.scope = String(scope);
  const { data, error } = await db
    .from("google_meet_oauth")
    .upsert(row, { onConflict: "user_id" })
    .select("*")
    .single();
  if (error) throw wrapDbError("upsertMeetOauth", error);
  return data;
}

export async function deleteMeetOauth(userId, opts) {
  const db = await resolveDb(opts);
  const { error } = await db
    .from("google_meet_oauth")
    .delete()
    .eq("user_id", String(userId || ""));
  if (error) throw wrapDbError("deleteMeetOauth", error);
  return true;
}

export async function upsertMeetSpace({ spaceId, hostUserId = null, meetUri, spaceName }, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("google_meet_spaces")
    .upsert({
      space_id: String(spaceId || ""),
      host_user_id: hostUserId ? String(hostUserId) : null,
      meet_uri: String(meetUri || ""),
      space_name: String(spaceName || ""),
    }, { onConflict: "space_id" })
    .select("*")
    .single();
  if (error) throw wrapDbError("upsertMeetSpace", error);
  return data;
}

export async function getMeetSpace(spaceId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("google_meet_spaces")
    .select("*")
    .eq("space_id", String(spaceId || ""))
    .maybeSingle();
  if (error) throw wrapDbError("getMeetSpace", error);
  return data || null;
}

export async function listMeetSpacesByHost(hostUserId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("google_meet_spaces")
    .select("*")
    .eq("host_user_id", String(hostUserId || ""))
    .order("created_at", { ascending: false });
  if (error) throw wrapDbError("listMeetSpacesByHost", error);
  return Array.isArray(data) ? data : [];
}

// ---------------------------------------------------------------------------
// 6. Workspace KV (nt:ws:watchlist, nt:ws:trades, nt:ws:positions, nt:ws:orders, flags)
// ---------------------------------------------------------------------------
export async function getWorkspaceKv(key, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("workspace_kv")
    .select("value")
    .eq("key", String(key || ""))
    .maybeSingle();
  if (error) throw wrapDbError("getWorkspaceKv", error);
  return data ? data.value : null;
}

export async function setWorkspaceKv(key, value, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("workspace_kv")
    .upsert({ key: String(key || ""), value }, { onConflict: "key" })
    .select("*")
    .single();
  if (error) throw wrapDbError("setWorkspaceKv", error);
  return data;
}

export async function deleteWorkspaceKv(key, opts) {
  const db = await resolveDb(opts);
  const { error } = await db
    .from("workspace_kv")
    .delete()
    .eq("key", String(key || ""));
  if (error) throw wrapDbError("deleteWorkspaceKv", error);
  return true;
}

export async function listWorkspaceKvByPrefix(prefix, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db
    .from("workspace_kv")
    .select("key,value,updated_at")
    .like("key", `${String(prefix || "")}%`)
    .order("key", { ascending: true });
  if (error) throw wrapDbError("listWorkspaceKvByPrefix", error);
  return Array.isArray(data) ? data : [];
}

// ---------------------------------------------------------------------------
// Atomic workspace_kv & cleanup RPC wrappers (Phase S4 remediation)
// ---------------------------------------------------------------------------
export async function kvSetNxAtomic(key, value, exSec = null, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_kv_set_nx", {
    p_key: String(key || ""),
    p_value: value,
    p_ex_sec: exSec && Number(exSec) > 0 ? Math.ceil(Number(exSec)) : null,
  });
  if (error) throw wrapDbError("kvSetNxAtomic", error);
  return Boolean(data);
}

export async function kvIncrAtomic(key, exSec = null, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_kv_incr", {
    p_key: String(key || ""),
    p_ex_sec: exSec && Number(exSec) > 0 ? Math.ceil(Number(exSec)) : null,
  });
  if (error) throw wrapDbError("kvIncrAtomic", error);
  return Number(data || 0);
}

export async function kvExpireAtomic(key, exSec, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_kv_expire", {
    p_key: String(key || ""),
    p_ex_sec: Math.max(0, Math.ceil(Number(exSec) || 0)),
  });
  if (error) throw wrapDbError("kvExpireAtomic", error);
  return Number(data || 0);
}

export async function kvHsetAtomic(key, fields, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_kv_hset", {
    p_key: String(key || ""),
    p_fields: fields && typeof fields === "object" ? fields : {},
  });
  if (error) throw wrapDbError("kvHsetAtomic", error);
  return Number(data || 0);
}

export async function kvHdelAtomic(key, fields, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_kv_hdel", {
    p_key: String(key || ""),
    p_fields: Array.isArray(fields) ? fields.map(String) : [],
  });
  if (error) throw wrapDbError("kvHdelAtomic", error);
  return Number(data || 0);
}

export async function kvListPushAtomic(key, items, prepend = true, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_kv_list_push", {
    p_key: String(key || ""),
    p_items: Array.isArray(items) ? items : [],
    p_prepend: Boolean(prepend),
  });
  if (error) throw wrapDbError("kvListPushAtomic", error);
  return Number(data || 0);
}

export async function kvListTrimAtomic(key, start, stop, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_kv_list_trim", {
    p_key: String(key || ""),
    p_start: Number(start || 0),
    p_stop: Number(stop ?? -1),
  });
  if (error) throw wrapDbError("kvListTrimAtomic", error);
  return data || "OK";
}

export async function kvSaddAtomic(key, members, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_kv_sadd", {
    p_key: String(key || ""),
    p_members: Array.isArray(members) ? members : [],
  });
  if (error) throw wrapDbError("kvSaddAtomic", error);
  return Number(data || 0);
}

export async function kvSremAtomic(key, members, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_kv_srem", {
    p_key: String(key || ""),
    p_members: Array.isArray(members) ? members : [],
  });
  if (error) throw wrapDbError("kvSremAtomic", error);
  return Number(data || 0);
}

export async function commPreflightAtomic({ rlKey, rlMax, rlWindowSec, dedupKey = "", seqKey }, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_comm_preflight", {
    p_rl_key: String(rlKey || ""),
    p_rl_max: Math.max(1, Number(rlMax) || 15),
    p_rl_window_sec: Math.max(1, Number(rlWindowSec) || 30),
    p_dedup_key: String(dedupKey || ""),
    p_seq_key: String(seqKey || ""),
  });
  if (error) throw wrapDbError("commPreflightAtomic", error);
  return data || { allowed: false, existingId: null, existingMsg: null, seq: null };
}

export async function commPushAndTrimAtomic({ listKey, msgKey, msgValue, msgId, maxLen }, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_comm_push_and_trim", {
    p_list_key: String(listKey || ""),
    p_msg_key: String(msgKey || ""),
    p_msg_value: msgValue,
    p_msg_id: String(msgId || ""),
    p_max_len: Math.max(1, Number(maxLen) || 1000),
  });
  if (error) throw wrapDbError("commPushAndTrimAtomic", error);
  return Array.isArray(data) ? data : [];
}

export async function kvReleaseLockAtomic(key, token, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_kv_release_lock", {
    p_key: String(key || ""),
    p_token: String(token || ""),
  });
  if (error) throw wrapDbError("kvReleaseLockAtomic", error);
  return Number(data || 0);
}

export async function deleteAuthTokenByHash({ kind, tokenHash }, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_delete_auth_token", {
    p_kind: String(kind || ""),
    p_token_hash: String(tokenHash || ""),
  });
  if (error) throw wrapDbError("deleteAuthTokenByHash", error);
  return Number(data || 0);
}

export async function deleteMeetSpace(spaceId, opts) {
  const db = await resolveDb(opts);
  const { data, error } = await db.rpc("nt_delete_meet_space", {
    p_space_id: String(spaceId || ""),
  });
  if (error) throw wrapDbError("deleteMeetSpace", error);
  return Number(data || 0);
}

// ---------------------------------------------------------------------------
// Audit logs (nt:comm:audit + security events)
// ---------------------------------------------------------------------------
export async function appendAuditLog({ actorId = null, action, targetType = "", targetId = "", meta = {} }, opts) {
  const db = await resolveDb(opts);
  const { error } = await db.from("audit_logs").insert({
    actor_id: actorId ? String(actorId) : null,
    action: String(action || ""),
    target_type: String(targetType || ""),
    target_id: String(targetId || ""),
    meta: meta && typeof meta === "object" ? meta : {},
  });
  if (error) throw wrapDbError("appendAuditLog", error);
  return true;
}
