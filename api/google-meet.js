// Google Meet OAuth 2.0 + Meet REST API v2 backend for NobodyTrader (mentor/admin only).
//
// Required environment variables (never exposed to the browser):
//   GOOGLE_CLIENT_ID
//   GOOGLE_CLIENT_SECRET
//   GOOGLE_OAUTH_REDIRECT_URI
//   GOOGLE_TOKEN_ENC_KEY
//
// Actions (?action=):
//   status          GET          mentor/admin: report OAuth config + connection state
//   connect         POST         mentor/admin: generate single-use state + OAuth URL
//   callback        GET          mentor/admin: validate state, exchange code, store encrypted refresh token
//   disconnect      POST/DELETE  mentor/admin: best-effort revoke + remove stored Google authorization
//   create-space    POST         mentor/admin: create Google Meet space via Meet REST API v2
//   get-space       GET          owner mentor/admin: retrieve Google Meet space details
//   end-conference  POST         owner mentor/admin: end active conference in a Google Meet space

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import {
  bodyErrorResponse,
  cors,
  currentUser,
  kv as redisKv,
  kvConfigured,
  notConfigured,
  readBody,
  requireTrustedOrigin,
  withKvLock as redisWithKvLock,
} from "./_workspace.js";
import { dbConfigured, dbNotConfiguredResponse } from "./_db.js";
import { gmeetKv, withGmeetLock } from "./_gmeet_supa_store.js";

function useSupabaseBackend() {
  return String(process.env.DATA_BACKEND || "").trim().toLowerCase() === "supabase";
}

function kv(command) {
  return useSupabaseBackend() ? gmeetKv(command) : redisKv(command);
}

function withKvLock(lockKey, fn, opts) {
  return useSupabaseBackend() ? withGmeetLock(lockKey, fn) : redisWithKvLock(lockKey, fn, opts);
}

export const config = { api: { bodyParser: false } };

export const GOOGLE_MEET_SCOPE = "https://www.googleapis.com/auth/meetings.space.created";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const GOOGLE_MEET_API_BASE = "https://meet.googleapis.com/v2";
const STATE_TTL_SECONDS = 300;
const API_TIMEOUT_MS = 8000;
const REVOKE_TIMEOUT_MS = 3000;
const SPACE_NAME_RE = /^spaces\/([a-zA-Z0-9_-]{4,128})$/;

const CONSUME_STATE_LUA = `
local val = redis.call('GET', KEYS[1])
if not val then
  return nil
end
redis.call('DEL', KEYS[1])
return val
`;

const stateKey = (state) => `nt:gmeet:state:${state}`;
const oauthKey = (userId) => `nt:gmeet:oauth:${userId}`;
const spaceKey = (spaceId) => `nt:gmeet:space:${spaceId}`;
const userSpacesKey = (userId) => `nt:gmeet:spaces:${userId}`;

function fail(res, status, error, message) {
  return res.status(status).json({ ok: false, error, message });
}

async function enforceRateLimit(userId, bucket, maxCount, windowSec) {
  const key = `nt:rl:gmeet:${bucket}:${userId}`;
  const count = await kv(["INCR", key]);
  if (count === 1) await kv(["EXPIRE", key, windowSec]);
  if (Number(count) > maxCount) {
    return {
      ok: false,
      status: 429,
      error: "rate_limited",
      message: "Too many Google Meet requests. Please wait and try again.",
    };
  }
  return { ok: true };
}

function isValidRedirectUri(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

function safeReturnPath(raw) {
  const s = String(raw || "/#sessions").trim();
  if (!s.startsWith("/") || s.startsWith("//") || s.includes("\\")) return "/#sessions";
  return s.slice(0, 200);
}

export function missingGoogleEnv() {
  const missing = [];
  if (!process.env.GOOGLE_CLIENT_ID?.trim()) missing.push("GOOGLE_CLIENT_ID");
  if (!process.env.GOOGLE_CLIENT_SECRET?.trim()) missing.push("GOOGLE_CLIENT_SECRET");
  if (!isValidRedirectUri(process.env.GOOGLE_OAUTH_REDIRECT_URI)) missing.push("GOOGLE_OAUTH_REDIRECT_URI");
  if (!String(process.env.GOOGLE_TOKEN_ENC_KEY || "").trim()) missing.push("GOOGLE_TOKEN_ENC_KEY");
  return missing;
}

function resolveEncryptionKey() {
  const raw = String(process.env.GOOGLE_TOKEN_ENC_KEY || "").trim();
  if (!raw) throw new Error("GOOGLE_TOKEN_ENC_KEY is not configured.");
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex");
  if (/^[A-Za-z0-9+/]{42,44}={0,2}$/.test(raw)) {
    const b64 = Buffer.from(raw, "base64");
    if (b64.length === 32) return b64;
  }
  if (/^[A-Za-z0-9_-]{43}=?$/.test(raw)) {
    const b64u = Buffer.from(raw, "base64url");
    if (b64u.length === 32) return b64u;
  }
  if (raw.length < 16) throw new Error("GOOGLE_TOKEN_ENC_KEY must be at least 16 characters.");
  return createHash("sha256").update(raw, "utf8").digest();
}

export function encryptToken(plaintext) {
  const value = String(plaintext || "");
  if (!value) throw new Error("Cannot encrypt empty token.");
  const key = resolveEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

export function decryptToken(payload) {
  const parts = String(payload || "").split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("Invalid encrypted token format.");
  const key = resolveEncryptionKey();
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const ciphertext = Buffer.from(parts[3], "base64url");
  if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length) {
    throw new Error("Malformed encrypted token payload.");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

async function requireMentorOrAdmin(req, res) {
  const user = await currentUser(req);
  if (!user) {
    fail(res, 401, "unauthorized", "Please sign in to continue.");
    return null;
  }
  if (!["admin", "mentor"].includes(user.role)) {
    fail(res, 403, "forbidden", "Mentor or administrator role required.");
    return null;
  }
  return user;
}

async function exchangeAuthCode(code) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  try {
    const params = new URLSearchParams({
      code: String(code),
      client_id: process.env.GOOGLE_CLIENT_ID.trim(),
      client_secret: process.env.GOOGLE_CLIENT_SECRET.trim(),
      redirect_uri: process.env.GOOGLE_OAUTH_REDIRECT_URI.trim(),
      grant_type: "authorization_code",
    });
    const r = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: ctrl.signal,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) {
      const errCode = typeof data.error === "string" ? data.error : `http_${r.status}`;
      return { ok: false, error: errCode };
    }
    return {
      ok: true,
      refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : "",
      scope: typeof data.scope === "string" ? data.scope : GOOGLE_MEET_SCOPE,
    };
  } catch (err) {
    return { ok: false, error: err?.name === "AbortError" ? "timeout" : "network_error" };
  } finally {
    clearTimeout(timer);
  }
}

async function revokeGoogleToken(token) {
  if (!token) return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REVOKE_TIMEOUT_MS);
  try {
    const r = await fetch(GOOGLE_REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: String(token) }).toString(),
      signal: ctrl.signal,
    });
    return r.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function refreshAccessToken(userId) {
  try {
    return await withKvLock(`gmeet:oauth:${userId}`, async () => {
      const raw = await kv(["GET", oauthKey(userId)]);
      if (!raw) {
        return { ok: false, status: 400, error: "not_connected", message: "Google Meet account is not connected." };
      }
      let record;
      try {
        record = JSON.parse(raw);
      } catch {
        return { ok: false, status: 500, error: "token_corrupt", message: "Stored Google authorization is invalid." };
      }
      if (!record?.encryptedRefreshToken) {
        return { ok: false, status: 400, error: "not_connected", message: "Google Meet account is not connected." };
      }
      let refreshToken;
      try {
        refreshToken = decryptToken(record.encryptedRefreshToken);
      } catch {
        return { ok: false, status: 500, error: "token_corrupt", message: "Stored Google authorization could not be decrypted." };
      }

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
      try {
        const params = new URLSearchParams({
          client_id: process.env.GOOGLE_CLIENT_ID.trim(),
          client_secret: process.env.GOOGLE_CLIENT_SECRET.trim(),
          refresh_token: refreshToken,
          grant_type: "refresh_token",
        });
        const r = await fetch(GOOGLE_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: params.toString(),
          signal: ctrl.signal,
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok || !data.access_token) {
          const errCode = typeof data.error === "string" ? data.error : `http_${r.status}`;
          if (errCode === "invalid_grant") {
            return {
              ok: false,
              status: 401,
              error: "oauth_expired",
              message: "Google authorization expired or was revoked. Please reconnect.",
            };
          }
          return {
            ok: false,
            status: 502,
            error: "oauth_refresh_failed",
            message: "Could not refresh Google access token.",
          };
        }
        if (typeof data.refresh_token === "string" && data.refresh_token && data.refresh_token !== refreshToken) {
          record.encryptedRefreshToken = encryptToken(data.refresh_token);
          record.updatedAt = new Date().toISOString();
          await kv(["SET", oauthKey(userId), JSON.stringify(record)]);
        }
        return { ok: true, accessToken: data.access_token };
      } catch (err) {
        const isTimeout = err?.name === "AbortError";
        return {
          ok: false,
          status: isTimeout ? 504 : 502,
          error: isTimeout ? "timeout" : "network_error",
          message: isTimeout ? "Google authorization request timed out." : "Could not reach Google OAuth service.",
        };
      } finally {
        clearTimeout(timer);
      }
    });
  } catch (err) {
    if (err?.code === "lock_timeout") {
      return {
        ok: false,
        status: 503,
        error: "lock_timeout",
        message: "Google Meet authorization is temporarily busy. Please try again.",
      };
    }
    return {
      ok: false,
      status: 502,
      error: "store_unavailable",
      message: "Could not access Google authorization store.",
    };
  }
}

async function meetApiRequest(accessToken, path, { method = "GET", body } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  try {
    const r = await fetch(`${GOOGLE_MEET_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, data };
  } catch (err) {
    const isTimeout = err?.name === "AbortError";
    return {
      ok: false,
      status: isTimeout ? 504 : 502,
      data: { error: { status: isTimeout ? "DEADLINE_EXCEEDED" : "UNAVAILABLE" } },
      timeout: isTimeout,
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseSpaceId(spaceName) {
  const m = SPACE_NAME_RE.exec(String(spaceName || "").trim());
  return m ? m[1] : "";
}

function isValidMeetUri(uri) {
  try {
    const u = new URL(String(uri || "").trim());
    return u.protocol === "https:" && u.hostname === "meet.google.com";
  } catch {
    return false;
  }
}

function publicSpace(record) {
  return {
    id: record.id,
    spaceName: record.spaceName,
    meetingUri: record.meetingUri,
    meetingCode: record.meetingCode || "",
    status: record.status || "active",
    accessType: record.accessType || "",
    ownerUserId: record.ownerUserId,
    activeConference: record.activeConference || null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    endedAt: record.endedAt || null,
  };
}

export async function createMeetSpaceForUser(userId, opts = {}) {
  const missing = missingGoogleEnv();
  if (missing.length) {
    return {
      ok: false,
      status: 503,
      error: "not_configured",
      message: "Google Meet OAuth is not configured on the server.",
    };
  }
  const rl = await enforceRateLimit(userId, "space", 30, 900);
  if (!rl.ok) return rl;
  const tokenRes = await refreshAccessToken(userId);
  if (!tokenRes.ok) return tokenRes;

  const payload = {};
  const accessType = String(opts.accessType || "").trim().toUpperCase();
  if (accessType) {
    if (!["OPEN", "TRUSTED", "RESTRICTED"].includes(accessType)) {
      return { ok: false, status: 422, error: "invalid_access_type", message: "Invalid Google Meet accessType." };
    }
    payload.config = { accessType };
  }

  const apiRes = await meetApiRequest(tokenRes.accessToken, "/spaces", { method: "POST", body: payload });
  if (!apiRes.ok) {
    return {
      ok: false,
      status: apiRes.timeout ? 504 : 502,
      error: apiRes.timeout ? "timeout" : "google_meet_api_error",
      message: "Could not create Google Meet space.",
    };
  }

  const spaceName = String(apiRes.data?.name || "");
  const spaceId = parseSpaceId(spaceName);
  const meetingUri = String(apiRes.data?.meetingUri || "");
  if (!spaceId || !isValidMeetUri(meetingUri)) {
    return {
      ok: false,
      status: 502,
      error: "invalid_google_response",
      message: "Google Meet returned an invalid space response.",
    };
  }

  const now = new Date().toISOString();
  const record = {
    id: spaceId,
    spaceName,
    meetingUri,
    meetingCode: String(apiRes.data?.meetingCode || ""),
    status: "active",
    accessType: String(apiRes.data?.config?.accessType || accessType || ""),
    ownerUserId: userId,
    activeConference: apiRes.data?.activeConference?.name || null,
    createdAt: now,
    updatedAt: now,
  };
  await kv(["SET", spaceKey(spaceId), JSON.stringify(record)]);
  await kv(["SADD", userSpacesKey(userId), spaceId]);
  return { ok: true, status: 201, space: publicSpace(record) };
}

export async function getMeetSpaceForUser(actor, spaceNameOrId) {
  const raw = String(spaceNameOrId || "").trim();
  const spaceId = raw.startsWith("spaces/") ? parseSpaceId(raw) : (/^[a-zA-Z0-9_-]{4,128}$/.test(raw) ? raw : "");
  if (!spaceId) {
    return { ok: false, status: 422, error: "invalid_space", message: "Invalid Google Meet space identifier." };
  }
  const storedRaw = await kv(["GET", spaceKey(spaceId)]);
  if (!storedRaw) {
    return { ok: false, status: 404, error: "not_found", message: "Google Meet space not found." };
  }
  const record = JSON.parse(storedRaw);
  if (record.ownerUserId !== actor.id && actor.role !== "admin") {
    return { ok: false, status: 403, error: "forbidden", message: "You do not have permission to access this Google Meet space." };
  }

  const tokenRes = await refreshAccessToken(record.ownerUserId);
  if (!tokenRes.ok) return tokenRes;

  const apiRes = await meetApiRequest(tokenRes.accessToken, `/${record.spaceName}`, { method: "GET" });
  if (!apiRes.ok) {
    return {
      ok: false,
      status: apiRes.timeout ? 504 : apiRes.status === 404 ? 404 : 502,
      error: apiRes.timeout ? "timeout" : apiRes.status === 404 ? "not_found" : "google_meet_api_error",
      message: "Could not retrieve Google Meet space details.",
    };
  }

  if (apiRes.data?.meetingUri && isValidMeetUri(apiRes.data.meetingUri)) {
    record.meetingUri = apiRes.data.meetingUri;
  }
  if (apiRes.data?.meetingCode) record.meetingCode = String(apiRes.data.meetingCode);
  if (apiRes.data?.config?.accessType) record.accessType = String(apiRes.data.config.accessType);
  record.activeConference = apiRes.data?.activeConference?.name || null;
  record.updatedAt = new Date().toISOString();
  await kv(["SET", spaceKey(spaceId), JSON.stringify(record)]);

  return { ok: true, status: 200, space: publicSpace(record) };
}

export async function endMeetConferenceForUser(actor, spaceNameOrId) {
  const raw = String(spaceNameOrId || "").trim();
  const spaceId = raw.startsWith("spaces/") ? parseSpaceId(raw) : (/^[a-zA-Z0-9_-]{4,128}$/.test(raw) ? raw : "");
  if (!spaceId) {
    return { ok: false, status: 422, error: "invalid_space", message: "Invalid Google Meet space identifier." };
  }
  const storedRaw = await kv(["GET", spaceKey(spaceId)]);
  if (!storedRaw) {
    return { ok: false, status: 404, error: "not_found", message: "Google Meet space not found." };
  }
  const record = JSON.parse(storedRaw);
  if (record.ownerUserId !== actor.id && actor.role !== "admin") {
    return { ok: false, status: 403, error: "forbidden", message: "You do not have permission to end this Google Meet conference." };
  }

  const tokenRes = await refreshAccessToken(record.ownerUserId);
  if (!tokenRes.ok) return tokenRes;

  const apiRes = await meetApiRequest(tokenRes.accessToken, `/${record.spaceName}:endActiveConference`, {
    method: "POST",
    body: {},
  });

  // Google returns 404 / FAILED_PRECONDITION if no conference is currently active.
  const noActiveConference = apiRes.status === 404 || apiRes.status === 400;
  if (!apiRes.ok && !noActiveConference) {
    return {
      ok: false,
      status: apiRes.timeout ? 504 : 502,
      error: apiRes.timeout ? "timeout" : "google_meet_api_error",
      message: "Could not end Google Meet conference.",
    };
  }

  const now = new Date().toISOString();
  record.status = "ended";
  record.activeConference = null;
  record.endedAt = now;
  record.updatedAt = now;
  await kv(["SET", spaceKey(spaceId), JSON.stringify(record)]);

  return {
    ok: true,
    status: 200,
    conferenceEnded: apiRes.ok,
    space: publicSpace(record),
  };
}

export default async function handler(req, res) {
  const reqStart = performance.now();
  if (typeof res.setHeader === "function") {
    const stamp = () => res.setHeader("X-Server-Timing", `total;dur=${Math.max(0, Math.round(performance.now() - reqStart))}`);
    if (typeof res.json === "function") {
      const origJson = res.json.bind(res);
      res.json = (body) => { stamp(); return origJson(body); };
    }
    if (typeof res.end === "function") {
      const origEnd = res.end.bind(res);
      res.end = (...args) => { stamp(); return origEnd(...args); };
    }
  }
  cors(res, req);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!requireTrustedOrigin(req, res)) return;

  const action = String(req.query?.action || "").toLowerCase();
  if (!["status", "connect", "callback", "disconnect", "create-space", "get-space", "end-conference"].includes(action)) {
    return fail(res, 400, "invalid_action", "Unsupported Google Meet action.");
  }

  if (useSupabaseBackend()) {
    if (!dbConfigured()) return dbNotConfiguredResponse(res);
  } else if (!kvConfigured()) {
    return notConfigured(res);
  }

  const actor = await requireMentorOrAdmin(req, res);
  if (!actor) return;

  const missing = missingGoogleEnv();

  if (action === "status") {
    if (req.method !== "GET") return fail(res, 405, "method_not_allowed", "Method not supported.");
    const raw = await kv(["GET", oauthKey(actor.id)]);
    let record = null;
    if (raw) {
      try { record = JSON.parse(raw); } catch { record = null; }
    }
    return res.status(200).json({
      ok: true,
      configured: missing.length === 0,
      missing,
      connected: Boolean(record && record.encryptedRefreshToken),
      scope: record?.scope || "",
      connectedAt: record?.connectedAt || null,
    });
  }

  if (action === "disconnect") {
    if (!["POST", "DELETE"].includes(req.method)) {
      return fail(res, 405, "method_not_allowed", "Method not supported.");
    }
    const raw = await kv(["GET", oauthKey(actor.id)]);
    let revoked = false;
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.encryptedRefreshToken) {
          const refreshToken = decryptToken(parsed.encryptedRefreshToken);
          revoked = await revokeGoogleToken(refreshToken);
        }
      } catch { /* best-effort only */ }
    }
    await kv(["DEL", oauthKey(actor.id)]);
    return res.status(200).json({ ok: true, connected: false, revoked });
  }

  if (missing.length) {
    return res.status(503).json({
      ok: false,
      error: "not_configured",
      missing,
      message: "Google Meet OAuth is not configured on the server.",
    });
  }

  if (action === "connect") {
    if (req.method !== "POST") return fail(res, 405, "method_not_allowed", "Method not supported.");
    const rl = await enforceRateLimit(actor.id, "connect", 20, 900);
    if (!rl.ok) return fail(res, rl.status, rl.error, rl.message);
    const state = randomBytes(32).toString("base64url");
    const returnPath = safeReturnPath(req.query?.returnTo);
    const statePayload = {
      userId: actor.id,
      returnPath,
      createdAt: Date.now(),
    };
    await kv(["SET", stateKey(state), JSON.stringify(statePayload), "EX", STATE_TTL_SECONDS]);
    const url = new URL(GOOGLE_AUTH_URL);
    url.searchParams.set("client_id", process.env.GOOGLE_CLIENT_ID.trim());
    url.searchParams.set("redirect_uri", process.env.GOOGLE_OAUTH_REDIRECT_URI.trim());
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", GOOGLE_MEET_SCOPE);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "false");
    url.searchParams.set("state", state);
    return res.status(200).json({ ok: true, authUrl: url.toString() });
  }

  if (action === "callback") {
    if (req.method !== "GET") return fail(res, 405, "method_not_allowed", "Method not supported.");
    const state = String(req.query?.state || "").trim();
    const code = String(req.query?.code || "").trim();
    const oauthErr = String(req.query?.error || "").trim();

    if (!state || state.length < 16 || state.length > 256) {
      return fail(res, 400, "invalid_state", "Invalid or missing OAuth state.");
    }

    const rawState = await kv(["EVAL", CONSUME_STATE_LUA, 1, stateKey(state)]);
    if (!rawState) {
      return fail(res, 400, "invalid_state", "OAuth state is invalid, expired, or already used.");
    }

    let stateData;
    try {
      stateData = JSON.parse(rawState);
    } catch {
      return fail(res, 400, "invalid_state", "OAuth state could not be verified.");
    }

    if (!stateData || stateData.userId !== actor.id) {
      return fail(res, 403, "forbidden", "OAuth state does not belong to the signed-in user.");
    }

    if (oauthErr) {
      return fail(res, 400, "oauth_denied", "Google authorization was cancelled or denied.");
    }

    if (!code || code.length > 2048) {
      return fail(res, 400, "invalid_code", "Missing or invalid authorization code.");
    }

    const tokenRes = await exchangeAuthCode(code);
    if (!tokenRes.ok) {
      return fail(res, 502, "oauth_exchange_failed", "Could not complete Google authorization.");
    }

    let encryptedRefreshToken = "";
    if (tokenRes.refreshToken) {
      encryptedRefreshToken = encryptToken(tokenRes.refreshToken);
    } else {
      const existingRaw = await kv(["GET", oauthKey(actor.id)]);
      if (existingRaw) {
        try {
          encryptedRefreshToken = JSON.parse(existingRaw).encryptedRefreshToken || "";
        } catch { encryptedRefreshToken = ""; }
      }
    }

    if (!encryptedRefreshToken) {
      return fail(res, 400, "missing_refresh_token", "Google did not return offline access. Please try connecting again.");
    }

    const now = new Date().toISOString();
    await kv([
      "SET",
      oauthKey(actor.id),
      JSON.stringify({
        userId: actor.id,
        encryptedRefreshToken,
        scope: tokenRes.scope || GOOGLE_MEET_SCOPE,
        connectedAt: now,
        updatedAt: now,
      }),
    ]);

    if (String(req.query?.format || "").toLowerCase() === "json") {
      return res.status(200).json({ ok: true, connected: true });
    }

    const target = safeReturnPath(stateData.returnPath);
    const sep = target.includes("?") ? "&" : "?";
    res.setHeader("Location", `${target}${sep}gmeet=connected`);
    return res.status(302).end();
  }

  try {
    if (action === "create-space") {
      if (req.method !== "POST") return fail(res, 405, "method_not_allowed", "Method not supported.");
      const body = await readBody(req);
      const out = await createMeetSpaceForUser(actor.id, { accessType: body?.accessType });
      if (!out.ok) return fail(res, out.status, out.error, out.message);
      return res.status(out.status).json({ ok: true, space: out.space });
    }

    if (action === "get-space") {
      if (req.method !== "GET") return fail(res, 405, "method_not_allowed", "Method not supported.");
      const name = String(req.query?.name || req.query?.id || "").trim();
      const out = await getMeetSpaceForUser(actor, name);
      if (!out.ok) return fail(res, out.status, out.error, out.message);
      return res.status(out.status).json({ ok: true, space: out.space });
    }

    if (action === "end-conference") {
      if (req.method !== "POST") return fail(res, 405, "method_not_allowed", "Method not supported.");
      const body = await readBody(req);
      const name = String(body?.spaceName || body?.name || req.query?.name || "").trim();
      const out = await endMeetConferenceForUser(actor, name);
      if (!out.ok) return fail(res, out.status, out.error, out.message);
      return res.status(out.status).json({
        ok: true,
        conferenceEnded: out.conferenceEnded,
        space: out.space,
      });
    }
  } catch (err) {
    if (bodyErrorResponse(res, err)) return;
    return fail(res, 502, "store_unavailable", "Google Meet service encountered an error.");
  }
}
