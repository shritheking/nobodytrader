// Zoom meeting backend (Server-to-Server OAuth + Zoom Meetings API).
//
// Credentials come only from server environment variables — never hardcode
// them, never send them to the browser:
//   ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET  (required)
//   ZOOM_WEBHOOK_SECRET_TOKEN                            (webhook verify)
//   ZOOM_ADMIN_TOKEN                                     (required for
//     create/update/cancel/delete/list/get; callers send it as the
//     x-admin-token header so the public endpoint cannot create meetings
//     on the Zoom account)
//
// Routes (no UI wired yet):
//   GET    ?action=status                 public: configured? missing names
//   GET    ?action=upcoming               public: upcoming sessions, no
//                                         join/start URL or passcode
//   GET    ?action=list                   admin: scheduled meetings
//   GET    ?action=get&id=<zoomId>        admin: one meeting incl. start_url
//   POST   (JSON body)                    admin: create meeting
//   PATCH  ?id=<zoomId> (JSON body)       admin: update meeting
//   DELETE ?action=cancel&id=<zoomId>     admin: cancel meeting
//   DELETE ?action=delete&id=<zoomId>     admin: delete meeting
//   POST   ?action=webhook                Zoom webhook (signature verified)
//
// Vercel functions have no durable local store, so Zoom itself is the store
// here; the FastAPI backend (backend/api/routes/zoom.py) and the Muse app
// keep persisted meeting records with status/sync tracking.

import { createHmac, timingSafeEqual } from "node:crypto";

export const config = { api: { bodyParser: false } };

const REQUIRED_ENV = ["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET"];

function zoomConfig() {
  const missing = REQUIRED_ENV.filter((name) => !process.env[name]?.trim());
  return {
    configured: missing.length === 0,
    missing,
    webhookConfigured: Boolean(process.env.ZOOM_WEBHOOK_SECRET_TOKEN?.trim()),
    adminTokenConfigured: Boolean(process.env.ZOOM_ADMIN_TOKEN?.trim()),
  };
}

let tokenCache = null; // { token, expiresAtMs }

async function zoomAccessToken() {
  if (tokenCache && tokenCache.expiresAtMs > Date.now() + 60000) return tokenCache.token;
  const basic = Buffer.from(
    `${process.env.ZOOM_CLIENT_ID}:${process.env.ZOOM_CLIENT_SECRET}`,
  ).toString("base64");
  const r = await fetch(
    `https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(process.env.ZOOM_ACCOUNT_ID)}`,
    {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    },
  );
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) {
    throw new Error(`Zoom OAuth failed (HTTP ${r.status})${d.message ? `: ${d.message}` : ""}`);
  }
  tokenCache = {
    token: d.access_token,
    expiresAtMs: Date.now() + (typeof d.expires_in === "number" ? d.expires_in : 3600) * 1000,
  };
  return d.access_token;
}

async function zoomApi(path, { method, body } = {}) {
  const token = await zoomAccessToken();
  const r = await fetch(`https://api.zoom.us/v2${path}`, {
    method: method || "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}

async function readRawBody(req) {
  if (typeof req.body === "string") return req.body;
  if (req.body && typeof req.body === "object") return JSON.stringify(req.body);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function isAdmin(req) {
  const expected = process.env.ZOOM_ADMIN_TOKEN?.trim() || "";
  // Accept x-admin-key too so one admin secret field in the UI works against
  // both this endpoint and the FastAPI backend (X-Admin-Key).
  const given = String(req.headers?.["x-admin-token"] || req.headers?.["x-admin-key"] || "");
  if (!expected || !given || expected.length !== given.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

// Join links are member content: include joinUrl in upcoming sessions only
// when the caller presents a valid auth session (cookie or bearer token
// signed with AUTH_SECRET, issued by api/auth.js / FastAPI auth).
function isAuthenticated(req) {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret) return false;
  const auth = String(req.headers?.authorization || "");
  let token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!token) {
    const match = String(req.headers?.cookie || "").match(/(?:^|;\s*)nt_session=([^;]+)/);
    token = match ? decodeURIComponent(match[1]) : "";
  }
  try {
    const [version, body, signature] = token.split(".");
    if (version !== "v1" || !body || !signature) return false;
    const expected = createHmac("sha256", secret).update(`v1.${body}`).digest("base64url");
    if (expected.length !== signature.length
      || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return false;
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return Boolean(payload.exp && payload.exp > Math.floor(Date.now() / 1000));
  } catch {
    return false;
  }
}

function isValidTimezone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; }
  catch { return false; }
}

/** Validate + normalise create/update input. Returns { error } or { value }. */
function validateMeetingInput(body, { partial = false } = {}) {
  const value = {};
  if (!partial || body.title !== undefined) {
    const title = String(body.title || "").trim();
    if (!title || title.length > 200) return { error: "title is required (max 200 chars)." };
    value.title = title;
  }
  if (body.agenda !== undefined) {
    const agenda = String(body.agenda).trim();
    if (agenda.length > 2000) return { error: "agenda is too long (max 2000 chars)." };
    value.agenda = agenda;
  }
  if (body.hostName !== undefined) value.hostName = String(body.hostName).trim().slice(0, 80);
  if (!partial || body.startTime !== undefined) {
    const start = new Date(body.startTime);
    if (Number.isNaN(start.getTime())) return { error: "startTime must be a valid ISO date-time." };
    if (start.getTime() < Date.now() - 5 * 60000) {
      return { error: "startTime must be in the future for a scheduled meeting." };
    }
    value.startTime = start;
  }
  if (!partial || body.durationMinutes !== undefined) {
    const duration = body.durationMinutes === undefined ? 60 : Number(body.durationMinutes);
    if (!Number.isInteger(duration) || duration < 5 || duration > 1440) {
      return { error: "durationMinutes must be an integer between 5 and 1440." };
    }
    value.durationMinutes = duration;
  }
  if (!partial || body.timezone !== undefined) {
    const timezone = String(body.timezone || "Asia/Kolkata").trim();
    if (!isValidTimezone(timezone)) return { error: `Unknown timezone: ${timezone}` };
    value.timezone = timezone;
  }
  if (body.passcode !== undefined && body.passcode !== null && body.passcode !== "") {
    const passcode = String(body.passcode).trim();
    if (!/^[A-Za-z0-9@\-_*]{1,10}$/.test(passcode)) {
      return { error: "passcode must be 1-10 chars: letters, digits, @, -, _ or *." };
    }
    value.passcode = passcode;
  }
  return { value };
}

function zoomPayload(v) {
  const body = { settings: { waiting_room: true, mute_upon_entry: true, join_before_host: false } };
  if (v.title !== undefined) { body.topic = v.title; body.type = 2; }
  if (v.agenda !== undefined) body.agenda = v.agenda;
  if (v.startTime !== undefined) body.start_time = v.startTime.toISOString();
  if (v.durationMinutes !== undefined) body.duration = v.durationMinutes;
  if (v.timezone !== undefined) body.timezone = v.timezone;
  if (v.passcode !== undefined) body.password = v.passcode;
  return body;
}

function toPublicMeeting(m) {
  return {
    provider: "zoom",
    zoomMeetingId: m.id !== undefined ? String(m.id) : null,
    title: m.topic || "",
    agenda: m.agenda || "",
    hostName: m.host_name || "",
    startTime: m.start_time || null,
    durationMinutes: m.duration ?? null,
    timezone: m.timezone || "Asia/Kolkata",
    status: m.status || "scheduled",
  };
}

function toAdminMeeting(m) {
  return {
    ...toPublicMeeting(m),
    joinUrl: m.join_url || null,
    startUrl: m.start_url || null,
    passcode: m.password || null,
  };
}

function notConfigured(res, cfg, { admin = false } = {}) {
  const missing = [...cfg.missing];
  if (admin && !cfg.adminTokenConfigured) missing.push("ZOOM_ADMIN_TOKEN");
  return res.status(503).json({
    ok: false, error: "not_configured", missing,
    message: `Zoom backend is not configured yet. Set ${missing.join(", ")} in the server environment.`,
  });
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-admin-token, x-admin-key, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();

  const cfg = zoomConfig();
  const action = String(req.query?.action || "").toLowerCase();
  const id = String(req.query?.id || "").trim();

  try {
    if (req.method === "GET" && (action === "status" || action === "")) {
      return res.status(200).json({
        ok: true, provider: "zoom", configured: cfg.configured,
        missing: cfg.missing, webhookConfigured: cfg.webhookConfigured,
        adminTokenConfigured: cfg.adminTokenConfigured,
        message: cfg.configured
          ? "Zoom credentials are configured."
          : `Set ${cfg.missing.join(", ")} in the server environment to enable Zoom meeting creation.`,
      });
    }

    if (req.method === "POST" && action === "webhook") {
      const secret = process.env.ZOOM_WEBHOOK_SECRET_TOKEN?.trim() || "";
      const rawBody = await readRawBody(req);
      let payload = {};
      try { payload = JSON.parse(rawBody || "{}"); } catch { payload = {}; }
      if (!secret) {
        return res.status(503).json({
          ok: false, error: "not_configured", missing: ["ZOOM_WEBHOOK_SECRET_TOKEN"],
          message: "Zoom webhook secret token is not configured; event not applied.",
        });
      }
      if (payload.event === "endpoint.url_validation") {
        const plainToken = payload.payload?.plainToken || "";
        const encryptedToken = createHmac("sha256", secret).update(plainToken).digest("hex");
        return res.status(200).json({ plainToken, encryptedToken });
      }
      const signature = String(req.headers?.["x-zm-signature"] || "");
      const timestamp = String(req.headers?.["x-zm-request-timestamp"] || "");
      const expected = `v0=${createHmac("sha256", secret)
        .update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
      if (!signature || signature.length !== expected.length
        || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
        return res.status(401).json({ ok: false, error: "invalid_signature" });
      }
      // Signature verified. This serverless endpoint has no durable store;
      // persisted status tracking lives in the FastAPI / Muse backends.
      return res.status(200).json({ ok: true, event: payload.event || null, received: true });
    }

    if (!cfg.configured) return notConfigured(res, cfg, { admin: action !== "upcoming" });

    if (req.method === "GET" && (action === "upcoming" || action === "meetings")) {
      const { status, data } = await zoomApi("/users/me/meetings?type=scheduled&page_size=100");
      if (status >= 400) throw new Error(`Zoom API HTTP ${status}${data.message ? `: ${data.message}` : ""}`);
      const now = Date.now() - 2 * 3600000;
      const authed = isAuthenticated(req);
      const sessions = (data.meetings || [])
        .map((m) => (authed
          ? { ...toPublicMeeting(m), joinUrl: m.join_url || null }
          : toPublicMeeting(m)))
        .filter((m) => m.startTime && new Date(m.startTime).getTime() >= now)
        .sort((a, b) => new Date(a.startTime) - new Date(b.startTime));
      return res.status(200).json({
        ok: true, provider: "zoom", configured: true,
        sessions, meetings: sessions,
      });
    }

    // Everything below is admin-only.
    if (!cfg.adminTokenConfigured) return notConfigured(res, cfg, { admin: true });
    if (!isAdmin(req)) {
      return res.status(401).json({ ok: false, error: "unauthorized", message: "Missing or wrong x-admin-token header." });
    }

    if (req.method === "GET" && action === "list") {
      const { status, data } = await zoomApi("/users/me/meetings?type=scheduled&page_size=100");
      if (status >= 400) throw new Error(`Zoom API HTTP ${status}${data.message ? `: ${data.message}` : ""}`);
      const meetings = (data.meetings || []).map((m) => ({
        ...toPublicMeeting(m), joinUrl: m.join_url || null,
      }));
      return res.status(200).json({ ok: true, provider: "zoom", meetings });
    }

    if (req.method === "GET" && action === "get") {
      if (!id) return res.status(400).json({ ok: false, error: "id is required." });
      const { status, data } = await zoomApi(`/meetings/${encodeURIComponent(id)}`);
      if (status === 404) return res.status(404).json({ ok: false, error: "Meeting not found." });
      if (status >= 400) throw new Error(`Zoom API HTTP ${status}${data.message ? `: ${data.message}` : ""}`);
      return res.status(200).json({ ok: true, provider: "zoom", meeting: toAdminMeeting(data) });
    }

    if (req.method === "POST") {
      const rawBody = JSON.parse((await readRawBody(req)) || "{}");
      const body = {
        ...rawBody,
        title: rawBody.title ?? rawBody.topic,
        hostName: rawBody.hostName ?? rawBody.host,
        startTime: rawBody.startTime ?? rawBody.start_time,
        durationMinutes: rawBody.durationMinutes ?? rawBody.duration,
        passcode: rawBody.passcode ?? rawBody.password,
      };
      const { error, value } = validateMeetingInput(body);
      if (error) return res.status(400).json({ ok: false, error });
      const { status, data } = await zoomApi("/users/me/meetings", {
        method: "POST", body: zoomPayload(value),
      });
      if (status >= 400) throw new Error(`Zoom API HTTP ${status}${data.message ? `: ${data.message}` : ""}`);
      return res.status(201).json({ ok: true, provider: "zoom", meeting: toAdminMeeting(data) });
    }

    if (req.method === "PATCH") {
      if (!id) return res.status(400).json({ ok: false, error: "id is required." });
      const body = JSON.parse((await readRawBody(req)) || "{}");
      const { error, value } = validateMeetingInput(body, { partial: true });
      if (error) return res.status(400).json({ ok: false, error });
      const { status, data } = await zoomApi(`/meetings/${encodeURIComponent(id)}`, {
        method: "PATCH", body: zoomPayload(value),
      });
      if (status === 404) return res.status(404).json({ ok: false, error: "Meeting not found." });
      if (status >= 400) throw new Error(`Zoom API HTTP ${status}${data.message ? `: ${data.message}` : ""}`);
      const got = await zoomApi(`/meetings/${encodeURIComponent(id)}`);
      return res.status(200).json({
        ok: true, provider: "zoom",
        meeting: got.status < 400 ? toAdminMeeting(got.data) : null,
        message: "Meeting updated on Zoom.",
      });
    }

    if (req.method === "DELETE" && (action === "cancel" || action === "delete")) {
      if (!id) return res.status(400).json({ ok: false, error: "id is required." });
      const { status, data } = await zoomApi(`/meetings/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (status === 404) return res.status(404).json({ ok: false, error: "Meeting not found." });
      if (status >= 400) throw new Error(`Zoom API HTTP ${status}${data.message ? `: ${data.message}` : ""}`);
      return res.status(200).json({
        ok: true, provider: "zoom",
        message: action === "cancel" ? "Meeting cancelled on Zoom." : "Meeting deleted on Zoom.",
      });
    }

    return res.status(405).json({ ok: false, error: "Method/action not supported." });
  } catch (err) {
    return res.status(502).json({
      ok: false, error: "zoom_request_failed",
      message: String(err?.message || err),
    });
  }
}
