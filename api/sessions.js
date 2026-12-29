// Combined Vercel function for the live HTML Sessions view.
// Reservations use Upstash Redis EVAL so concurrent requests cannot overwrite
// each other. Students must be signed in. Public payloads never include email.

import {
  SESSIONS_SEED,
  cors,
  marketSessionsNow,
  ensureSeeded,
  isAdmin,
  currentUser,
  kv,
  kvConfigured,
  kvMget,
  notConfigured,
  randomUUID,
  bodyErrorResponse,
  readBody,
  readJson,
  readSessions,
  readSessionById,
  createSessionRecord,
  updateSessionRecord,
  requireTrustedOrigin,
  writeJson,
  seatLimitOf,
  CHAT_SEED,
} from "./_workspace.js";
import { createMeetSpaceForUser, endMeetConferenceForUser } from "./google-meet.js";
import { dbConfigured, dbNotConfiguredResponse } from "./_db.js";
import * as supa from "./_supabase_repo.js";

export const config = { api: { bodyParser: false } };

function useSupabaseBackend() {
  return String(process.env.DATA_BACKEND || "").trim().toLowerCase() === "supabase";
}

function fromDbSession(row) {
  if (!row) return null;
  return {
    id: row.id,
    day: row.day || "",
    title: row.title || "",
    timeLabel: row.time_label || row.scheduled_at || "",
    instructor: row.instructor || "Mr Nobody",
    instructorRole: row.instructor_role || "",
    category: row.category || "",
    status: row.status || "UPCOMING",
    scheduledAt: row.scheduled_at || "",
    startTime: row.start_time || "",
    durationMinutes: Number(row.duration_minutes || 60),
    description: row.description || "",
    requiredTier: row.required_tier || "Free",
    hostUserId: row.host_user_id || "",
    meetingProvider: row.meeting_provider === "google_meet" ? "google_meet" : "nobody_meet",
    googleMeetUri: row.google_meet_uri || "",
    googleMeetSpaceName: row.google_meet_space_name || "",
    seatLimit: Number(row.seat_limit || 20),
    seatsTaken: Number(row.seats_taken || 0),
    recordingDuration: row.recording_duration || "",
    createdAt: row.created_at || "",
  };
}

function toDbSession(session) {
  const startIso = session.startTime && Number.isFinite(Date.parse(session.startTime))
    ? new Date(session.startTime).toISOString()
    : null;
  const hostId = session.hostUserId && session.hostUserId !== "admin" ? String(session.hostUserId) : null;
  const validTiers = ["Free", "Pro", "VIP"];
  const requiredTier = validTiers.includes(session.requiredTier) ? session.requiredTier : "Free";
  const validStatuses = ["DEMO_STREAM", "UPCOMING", "LIVE", "COMPLETED", "CANCELLED", "ENDED", "EXPIRED"];
  if (!validStatuses.includes(session.status)) {
    throw new Error(`Invalid session status for DB: ${String(session.status || "")}`);
  }
  const dur = Math.round(Number(session.durationMinutes));
  if (!Number.isFinite(dur) || dur < 5 || dur > 1440) {
    throw new Error("Invalid session durationMinutes for DB (must be 5-1440)");
  }
  const limit = Math.round(Number(session.seatLimit));
  if (!Number.isFinite(limit) || limit < 1 || limit > 1000) {
    throw new Error("Invalid session seatLimit for DB (must be 1-1000)");
  }
  return {
    id: String(session.id),
    title: String(session.title || "").slice(0, 160),
    day: String(session.day || "").slice(0, 12),
    time_label: String(session.timeLabel || "").slice(0, 40),
    instructor: String(session.instructor || "Mr Nobody").slice(0, 80),
    instructor_role: String(session.instructorRole || "").slice(0, 80),
    category: String(session.category || "").slice(0, 40),
    status: session.status,
    scheduled_at: String(session.scheduledAt || "").slice(0, 80),
    start_time: startIso,
    duration_minutes: dur,
    description: String(session.description || "").slice(0, 2000),
    required_tier: requiredTier,
    host_user_id: hostId,
    meeting_provider: session.meetingProvider === "google_meet" ? "google_meet" : "nobody_meet",
    google_meet_uri: session.googleMeetUri || null,
    google_meet_space_name: session.googleMeetSpaceName || null,
    seat_limit: limit,
    seats_taken: Math.max(0, Number(session.seatsTaken || 0)),
    recording_duration: session.recordingDuration || null,
  };
}

function isActiveMeetSession(session) {
  return session?.meetingProvider === "google_meet"
    && Boolean(session?.googleMeetUri)
    && !["COMPLETED", "CANCELLED", "ENDED", "EXPIRED"].includes(session?.status);
}

function attachMeetForViewer(item, session, user, hasReservation) {
  if (!isActiveMeetSession(session) || !user) return item;
  const isHost = user.role === "mentor" && (!session.hostUserId || session.hostUserId === user.id);
  if (user.role === "admin" || isHost || hasReservation) {
    item.googleMeetUri = session.googleMeetUri;
    if (user.role === "admin" || (user.role === "mentor" && session.hostUserId === user.id)) {
      item.googleMeetSpaceName = session.googleMeetSpaceName || "";
    }
  }
  return item;
}

const RESERVE_LUA = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  return {0, 'duplicate'}
end
local count = tonumber(redis.call('GET', KEYS[2]) or '0')
if count >= tonumber(ARGV[1]) then
  return {0, 'full'}
end
redis.call('SET', KEYS[1], ARGV[2])
redis.call('INCR', KEYS[2])
redis.call('SADD', KEYS[3], ARGV[3])
redis.call('SADD', KEYS[4], ARGV[4])
return {1, 'ok'}
`;

const CANCEL_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  return 0
end
redis.call('DEL', KEYS[1])
local count = tonumber(redis.call('GET', KEYS[2]) or '0')
if count > 0 then redis.call('DECR', KEYS[2]) end
redis.call('SREM', KEYS[3], ARGV[1])
redis.call('SREM', KEYS[4], ARGV[2])
return 1
`;

async function isMentorOrAdmin(req, preloadedUser) {
  const user = preloadedUser !== undefined ? preloadedUser : await currentUser(req);
  if (user && (user.role === "admin" || user.role === "mentor")) return user;
  if ((!user || req.headers?.["x-admin-key"]) && await isAdmin(req)) {
    return { id: "admin", role: "admin", name: "Admin" };
  }
  return null;
}

function publicSession(session, seatsTaken) {
  const seatLimit = seatLimitOf(session);
  const taken = Number(seatsTaken || 0);
  const item = {
    id: session.id,
    day: session.day || "",
    title: session.title,
    timeLabel: session.timeLabel || session.scheduledAt || "",
    instructor: session.instructor,
    instructorRole: session.instructorRole || "",
    category: session.category || "",
    status: session.status || "UPCOMING",
    scheduledAt: session.scheduledAt || "",
    startTime: session.startTime || "",
    durationMinutes: session.durationMinutes || 60,
    description: session.description || "",
    requiredTier: session.requiredTier || "Free",
    hostUserId: session.hostUserId || "",
    meetingProvider: session.meetingProvider === "google_meet" ? "google_meet" : "nobody_meet",
    createdAt: session.createdAt || "",
    seatLimit,
    seatsTaken: taken,
    seatsLeft: Math.max(0, seatLimit - taken),
  };
  if (session.recordingDuration) item.recordingDuration = session.recordingDuration;
  return item;
}

function publicReservation(row) {
  return {
    id: row.id,
    sessionId: row.sessionId,
    user: row.user || "Trader",
    status: row.status || "active",
    createdAt: row.createdAt,
    title: row.title || "",
    day: row.day || "",
    timeLabel: row.timeLabel || "",
  };
}

function fail(res, status, error, message) {
  return res.status(status).json({ ok: false, error, message });
}

function routeKind(req) {
  const explicit = String(req.query?.kind || "").toLowerCase();
  if (explicit) return explicit;
  const url = String(req.url || "");
  if (url.includes("/reservations") && !url.match(/\/sessions\/[^/?]+\/reservations/)) return "mine";
  if (url.includes("/market")) return "market";
  if (url.includes("/reservations")) return "session-reservations";
  if (url.includes("/reserve")) return "reserve";
  if (req.query?.id) return "one";
  return "list";
}

async function seatsTaken(sessionId) {
  const count = await kv(["GET", `nt:ws:rsvcount:${sessionId}`]);
  return Number(count || 0);
}

async function canSeeGoogleMeet(user, session) {
  if (!user || !session) return false;
  if (session.meetingProvider !== "google_meet" || !session.googleMeetUri) return false;
  if (["COMPLETED", "CANCELLED", "ENDED", "EXPIRED"].includes(session.status)) return false;
  if (user.role === "admin") return true;
  if (user.role === "mentor" && (!session.hostUserId || session.hostUserId === user.id)) return true;
  if (!kvConfigured()) return false;
  const raw = await kv(["GET", `nt:ws:rsv:${session.id}:${user.id}`]);
  return Boolean(raw);
}

async function sessionForUser(session, seatsTaken, user) {
  const item = publicSession(session, seatsTaken);
  if (await canSeeGoogleMeet(user, session)) {
    item.googleMeetUri = session.googleMeetUri;
    if (user.role === "admin" || (user.role === "mentor" && session.hostUserId === user.id)) {
      item.googleMeetSpaceName = session.googleMeetSpaceName || "";
    }
  }
  return item;
}

async function sessionsWithSeats(sessions, user) {
  if (!sessions.length) return [];
  const configured = kvConfigured();
  const countKeys = configured ? sessions.map((s) => `nt:ws:rsvcount:${s.id}`) : [];
  const needRsvCheck = configured && user && user.role !== "admin"
    ? sessions.map((s) => (
      s.meetingProvider === "google_meet"
      && s.googleMeetUri
      && !["COMPLETED", "CANCELLED", "ENDED", "EXPIRED"].includes(s.status)
      && !(user.role === "mentor" && (!s.hostUserId || s.hostUserId === user.id))
    ))
    : sessions.map(() => false);
  const rsvKeys = [];
  const rsvIdxBySession = new Map();
  sessions.forEach((s, i) => {
    if (needRsvCheck[i]) {
      rsvIdxBySession.set(i, countKeys.length + rsvKeys.length);
      rsvKeys.push(`nt:ws:rsv:${s.id}:${user.id}`);
    }
  });
  const vals = configured ? await kvMget([...countKeys, ...rsvKeys]) : [];

  return sessions.map((session, i) => {
    const taken = configured ? Number(vals[i] || 0) : 0;
    const item = publicSession(session, taken);
    const isActiveMeet = session.meetingProvider === "google_meet"
      && session.googleMeetUri
      && !["COMPLETED", "CANCELLED", "ENDED", "EXPIRED"].includes(session.status);
    let canSee = false;
    if (isActiveMeet && user) {
      if (user.role === "admin") canSee = true;
      else if (user.role === "mentor" && (!session.hostUserId || session.hostUserId === user.id)) canSee = true;
      else if (needRsvCheck[i]) canSee = Boolean(vals[rsvIdxBySession.get(i)]);
    }
    if (canSee) {
      item.googleMeetUri = session.googleMeetUri;
      if (user.role === "admin" || (user.role === "mentor" && session.hostUserId === user.id)) {
        item.googleMeetSpaceName = session.googleMeetSpaceName || "";
      }
    }
    return item;
  });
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
  const kind = routeKind(req);

  if (kind === "market") {
    if (typeof res.setHeader === "function") res.setHeader("Cache-Control", "public, max-age=30");
    return res.status(200).json({ ok: true, sessions: marketSessionsNow() });
  }

  const supaMode = useSupabaseBackend();
  if (supaMode && !dbConfigured()) {
    // Explicit Supabase mode must never silently fall back to Redis.
    return dbNotConfiguredResponse(res);
  }
  if (!supaMode && !kvConfigured() && kind !== "list" && kind !== "market") {
    return notConfigured(res);
  }

  try {
    // -----------------------------------------------------------------------
    // Stage 1: Explicit Supabase mode (DATA_BACKEND=supabase).
    // Redis remains the strict default below; no silent fallback on DB errors.
    // -----------------------------------------------------------------------
    if (supaMode) {
      if (kind === "mine") {
        const user = await currentUser(req);
        if (!user) return fail(res, 401, "unauthorized", "Please sign in to continue.");
        const [rsvRows, sessionRows] = await Promise.all([
          supa.listUserReservations(user.id),
          supa.listMentorSessions(),
        ]);
        const sessionById = new Map(sessionRows.map((row) => [row.id, fromDbSession(row)]));
        const reservations = rsvRows
          .filter((r) => r.status === "active")
          .map((r) => {
            const session = sessionById.get(r.session_id) || {};
            const item = publicReservation({
              id: r.id,
              sessionId: r.session_id,
              user: String(user.name || "Trader").slice(0, 80),
              status: r.status || "active",
              createdAt: r.created_at,
              title: session.title || "",
              day: session.day || "",
              timeLabel: session.timeLabel || "",
            });
            if (isActiveMeetSession(session)) item.googleMeetUri = session.googleMeetUri;
            return item;
          });
        return res.status(200).json({ ok: true, reservations });
      }

      if (kind === "reserve") {
        const user = await currentUser(req);
        if (!user) return fail(res, 401, "unauthorized", "Please sign in to reserve a seat.");
        const id = String(req.query?.id || "");
        if (!id || id.length > 64) return fail(res, 422, "invalid_session", "Invalid session id.");
        const limited = await supa.kvIncrAtomic(`nt:ephemeral:nt:rl:reserve:${user.id}`, 900);
        if (limited > 20) return fail(res, 429, "rate_limited", "Too many reservation attempts. Please wait and try again.");
        const sessionRow = await supa.getMentorSession(id);
        if (!sessionRow) return fail(res, 404, "not_found", "Session not found.");
        const session = fromDbSession(sessionRow);

        if (req.method === "DELETE") {
          const out = await supa.cancelReservation({ sessionId: id, userId: user.id });
          if (!out?.ok) return fail(res, 404, "not_found", "No active reservation to cancel.");
          return res.status(200).json({ ok: true, reservation: { sessionId: id, status: "cancelled" } });
        }
        if (req.method !== "POST") return fail(res, 405, "method_not_allowed", "Method not supported.");
        if (session.status === "COMPLETED" || session.status === "CANCELLED") {
          return fail(res, 409, "unavailable", "This session is no longer open for reservations.");
        }
        const reservationId = `rsv-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const out = await supa.reserveSession({ sessionId: id, userId: user.id, reservationId });
        if (out?.code === "duplicate") return fail(res, 409, "duplicate", "You already reserved a seat for this session.");
        if (out?.code === "full") return fail(res, 409, "full", "This session is full.");
        if (!out?.ok) return fail(res, 502, "store_unavailable", "Reservation could not be saved. Please try again.");
        const reservation = {
          id: out.reservation_id || reservationId,
          sessionId: id,
          user: String(user.name || "Trader").slice(0, 80),
          status: "active",
          createdAt: new Date().toISOString(),
        };
        return res.status(201).json({ ok: true, reservation: publicReservation(reservation) });
      }

      if (kind === "session-reservations") {
        const user = await currentUser(req);
        if (!user || !["admin", "mentor"].includes(user.role)) {
          return fail(res, user ? 403 : 401, user ? "forbidden" : "unauthorized", "Mentor or administrator role required.");
        }
        const id = String(req.query?.id || "");
        const [sessionRow, rsvRows] = await Promise.all([
          supa.getMentorSession(id),
          supa.listSessionReservations(id),
        ]);
        if (!sessionRow) return fail(res, 404, "not_found", "Session not found.");
        const reservations = [];
        for (const r of rsvRows) {
          if (r.status !== "active") continue;
          const u = await supa.getUserById(r.user_id).catch(() => null);
          reservations.push(publicReservation({
            id: r.id,
            sessionId: r.session_id,
            user: String(u?.name || "Trader").slice(0, 80),
            status: r.status || "active",
            createdAt: r.created_at,
          }));
        }
        return res.status(200).json({ ok: true, reservations });
      }

      if (kind === "one") {
        const id = String(req.query?.id || "");
        const viewer = await currentUser(req);
        if (req.method === "PATCH") {
          const actor = await isMentorOrAdmin(req, viewer);
          if (!actor) return fail(res, 403, "forbidden", "Mentor or administrator role required.");
          const existingRow = await supa.getMentorSession(id);
          if (!existingRow) return fail(res, 404, "not_found", "Session not found.");
          const session = fromDbSession(existingRow);
          if (actor.role !== "admin" && (!session.hostUserId || session.hostUserId !== actor.id)) {
            return fail(res, 403, "forbidden", "You can only modify sessions you created.");
          }
          const body = await readBody(req);
          if (body.status) {
            const nextStatus = String(body.status).toUpperCase();
            if (!["DEMO_STREAM", "UPCOMING", "LIVE", "COMPLETED", "CANCELLED", "ENDED"].includes(nextStatus)) {
              return fail(res, 422, "invalid_status", "Invalid session status.");
            }
            session.status = nextStatus;
          }
          if (body.title !== undefined) {
            const nextTitle = String(body.title || "").trim();
            if (!nextTitle) return fail(res, 422, "invalid_title", "Session title cannot be empty.");
            session.title = nextTitle.slice(0, 200);
          }
          if (body.day != null) session.day = String(body.day).slice(0, 12);
          if (body.timeLabel != null) session.timeLabel = String(body.timeLabel).slice(0, 40);
          if (body.scheduledAt != null) session.scheduledAt = String(body.scheduledAt).slice(0, 80);
          if (body.startTime != null) {
            if (body.startTime && !Number.isFinite(Date.parse(body.startTime))) {
              return fail(res, 422, "invalid_schedule", "Enter a valid date and time.");
            }
            session.startTime = String(body.startTime).slice(0, 80);
          }
          if (body.durationMinutes != null) {
            const dur = Number(body.durationMinutes);
            if (!Number.isFinite(dur) || dur < 5 || dur > 1440) {
              return fail(res, 422, "invalid_duration", "Duration must be between 5 and 1440 minutes.");
            }
            session.durationMinutes = Math.round(dur);
          }
          if (body.seatLimit != null) {
            const nextLimit = Number(body.seatLimit);
            if (!Number.isFinite(nextLimit) || nextLimit < 1 || nextLimit > 500) {
              return fail(res, 422, "invalid_seat_limit", "Seat limit must be between 1 and 500.");
            }
            if (Math.round(nextLimit) < session.seatsTaken) {
              return fail(res, 409, "seat_limit_conflict", `Seat limit cannot be below ${session.seatsTaken} reserved seats.`);
            }
            session.seatLimit = Math.round(nextLimit);
          }
          if (body.meetingProvider !== undefined) {
            const nextProvider = String(body.meetingProvider || "").trim();
            const curProvider = session.meetingProvider === "google_meet" ? "google_meet" : "nobody_meet";
            if (nextProvider !== curProvider) {
              return fail(res, 422, "provider_immutable", "Meeting provider cannot be changed after session creation.");
            }
          }
          if (body.description != null) session.description = String(body.description).slice(0, 2000);
          if (body.instructor != null) session.instructor = String(body.instructor).slice(0, 80);
          if (body.category != null) session.category = String(body.category).slice(0, 40);

          const savedRow = await supa.upsertMentorSession(toDbSession(session));
          const updated = fromDbSession(savedRow);
          if (updated.meetingProvider === "google_meet" && updated.googleMeetSpaceName) {
            if (["CANCELLED", "COMPLETED", "ENDED"].includes(updated.status)) {
              await endMeetConferenceForUser(actor, updated.googleMeetSpaceName).catch(() => null);
            }
          }
          const item = publicSession(updated, updated.seatsTaken);
          attachMeetForViewer(item, updated, viewer || actor, false);
          return res.status(200).json({ ok: true, session: item });
        }

        const oneRow = await supa.getMentorSession(id);
        if (!oneRow) return fail(res, 404, "not_found", "Session not found.");
        const one = fromDbSession(oneRow);
        let hasRsv = false;
        if (viewer && isActiveMeetSession(one)) {
          const mine = await supa.listUserReservations(viewer.id);
          hasRsv = mine.some((r) => r.session_id === one.id && r.status === "active");
        }
        const item = publicSession(one, one.seatsTaken);
        attachMeetForViewer(item, one, viewer, hasRsv);
        return res.status(200).json({ ok: true, session: item });
      }

      if (req.method === "GET") {
        const [sessionRows, viewer] = await Promise.all([
          supa.listMentorSessions(),
          currentUser(req),
        ]);
        const myRsvSet = new Set();
        if (viewer && viewer.role !== "admin") {
          const mine = await supa.listUserReservations(viewer.id);
          for (const r of mine) {
            if (r.status === "active") myRsvSet.add(r.session_id);
          }
        }
        const sessions = sessionRows.map((row) => {
          const s = fromDbSession(row);
          const item = publicSession(s, s.seatsTaken);
          attachMeetForViewer(item, s, viewer, myRsvSet.has(s.id));
          return item;
        });
        return res.status(200).json({
          ok: true,
          persistent: true,
          sessions,
          market: marketSessionsNow(),
        });
      }

      if (req.method === "POST") {
        const actor = await isMentorOrAdmin(req);
        if (!actor) return fail(res, 403, "forbidden", "Mentor or administrator role required.");
        const body = await readBody(req);
        const title = String(body.title || "").trim();
        if (!title) return fail(res, 422, "invalid_title", "Enter a session title.");
        const startTime = body.startTime ? String(body.startTime).slice(0, 80) : "";
        if (startTime && !Number.isFinite(Date.parse(startTime))) {
          return fail(res, 422, "invalid_schedule", "Enter a valid start date and time.");
        }
        const dur = body.durationMinutes != null ? Number(body.durationMinutes) : 90;
        if (!Number.isFinite(dur) || dur < 5 || dur > 1440) {
          return fail(res, 422, "invalid_duration", "Duration must be between 5 and 1440 minutes.");
        }
        const rawLimit = body.seatLimit != null ? Number(body.seatLimit) : 20;
        if (!Number.isFinite(rawLimit) || rawLimit < 1) {
          return fail(res, 422, "invalid_seat_limit", "Seat limit must be at least 1.");
        }
        const rawProvider = body.meetingProvider != null ? String(body.meetingProvider).trim() : "google_meet";
        if (rawProvider !== "google_meet") {
          return fail(res, 422, "invalid_provider", "Only Google Meet is supported for new sessions.");
        }
        const nextStatus = String(body.status || "UPCOMING").toUpperCase();
        const spaceRes = await createMeetSpaceForUser(actor.id, { accessType: body.googleAccessType });
        if (!spaceRes.ok) {
          return fail(res, spaceRes.status || 502, spaceRes.error || "google_meet_error", spaceRes.message || "Could not create Google Meet space.");
        }
        const session = {
          id: `ses-${randomUUID().replace(/-/g, "").slice(0, 10)}`,
          day: String(body.day || "").slice(0, 12),
          title: title.slice(0, 200),
          timeLabel: String(body.timeLabel || body.scheduledAt || "").slice(0, 40),
          instructor: String(body.instructor || actor.name || "Mr Nobody").slice(0, 80),
          instructorRole: body.instructorRole || "Lead Institutional Mentor",
          category: String(body.category || "Live Session").slice(0, 40),
          status: ["DEMO_STREAM", "UPCOMING", "LIVE", "COMPLETED"].includes(nextStatus) ? nextStatus : "UPCOMING",
          scheduledAt: String(body.scheduledAt || startTime || "").slice(0, 80),
          startTime,
          durationMinutes: Math.round(dur),
          description: String(body.description || body.agenda || "").slice(0, 2000),
          requiredTier: String(body.requiredTier || "Free").slice(0, 24),
          seatLimit: Math.min(500, Math.round(rawLimit)),
          seatsTaken: 0,
          meetingProvider: "google_meet",
          googleMeetUri: spaceRes.space.meetingUri,
          googleMeetSpaceName: spaceRes.space.spaceName,
          hostUserId: actor.id || "",
          createdAt: new Date().toISOString(),
        };
        const savedRow = await supa.upsertMentorSession(toDbSession(session));
        const saved = fromDbSession(savedRow);
        const created = publicSession(saved, saved.seatsTaken);
        created.googleMeetUri = saved.googleMeetUri;
        created.googleMeetSpaceName = saved.googleMeetSpaceName;
        return res.status(201).json({ ok: true, session: created });
      }
      return fail(res, 405, "method_not_allowed", "Method not supported.");
    }

    if (kvConfigured()) await ensureSeeded();

    if (kind === "mine") {
      const user = await currentUser(req);
      if (!user) return fail(res, 401, "unauthorized", "Please sign in to continue.");
      const [idsRaw, sessions] = await Promise.all([
        kv(["SMEMBERS", `nt:ws:myrsv:${user.id}`]),
        readSessions(),
      ]);
      const ids = idsRaw || [];
      const raws = await Promise.all(ids.map((sessionId) => kv(["GET", `nt:ws:rsv:${sessionId}:${user.id}`])));
      const sessionById = new Map(sessions.map((s) => [s.id, s]));
      const reservations = [];
      for (let i = 0; i < ids.length; i++) {
        const raw = raws[i];
        if (!raw) continue;
        const sessionId = ids[i];
        const row = JSON.parse(raw);
        const session = sessionById.get(sessionId) || {};
        const item = publicReservation({
          ...row,
          title: session.title || "",
          day: session.day || "",
          timeLabel: session.timeLabel || "",
        });
        if (
          session.meetingProvider === "google_meet" &&
          session.googleMeetUri &&
          !["COMPLETED", "CANCELLED", "ENDED", "EXPIRED"].includes(session.status)
        ) {
          item.googleMeetUri = session.googleMeetUri;
        }
        reservations.push(item);
      }
      return res.status(200).json({ ok: true, reservations });
    }

    if (kind === "reserve") {
      const user = await currentUser(req);
      if (!user) return fail(res, 401, "unauthorized", "Please sign in to reserve a seat.");
      const id = String(req.query?.id || "");
      if (!id || id.length > 64) return fail(res, 422, "invalid_session", "Invalid session id.");
      const limited = await kv(["INCR", `nt:rl:reserve:${user.id}`]);
      if (limited === 1) await kv(["EXPIRE", `nt:rl:reserve:${user.id}`, 900]);
      if (limited > 20) return fail(res, 429, "rate_limited", "Too many reservation attempts. Please wait and try again.");
      const session = await readSessionById(id);
      if (!session) return fail(res, 404, "not_found", "Session not found.");
      if (req.method === "DELETE") {
        const removed = await kv([
          "EVAL", CANCEL_LUA, 4,
          `nt:ws:rsv:${id}:${user.id}`,
          `nt:ws:rsvcount:${id}`,
          `nt:ws:rsvusers:${id}`,
          `nt:ws:myrsv:${user.id}`,
          user.id, id,
        ]);
        if (!Number(removed)) return fail(res, 404, "not_found", "No active reservation to cancel.");
        return res.status(200).json({ ok: true, reservation: { sessionId: id, status: "cancelled" } });
      }
      if (req.method !== "POST") return fail(res, 405, "method_not_allowed", "Method not supported.");
      if (session.status === "COMPLETED" || session.status === "CANCELLED") {
        return fail(res, 409, "unavailable", "This session is no longer open for reservations.");
      }
      const reservation = {
        id: `rsv-${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        sessionId: id,
        userId: user.id,
        user: String(user.name || "Trader").slice(0, 80),
        status: "active",
        createdAt: new Date().toISOString(),
      };
      const result = await kv([
        "EVAL", RESERVE_LUA, 4,
        `nt:ws:rsv:${id}:${user.id}`,
        `nt:ws:rsvcount:${id}`,
        `nt:ws:rsvusers:${id}`,
        `nt:ws:myrsv:${user.id}`,
        String(seatLimitOf(session)),
        JSON.stringify(reservation),
        user.id,
        id,
      ]);
      const code = Array.isArray(result) ? result[1] : "";
      if (code === "duplicate") return fail(res, 409, "duplicate", "You already reserved a seat for this session.");
      if (code === "full") return fail(res, 409, "full", "This session is full.");
      if (!Array.isArray(result) || Number(result[0]) !== 1) {
        return fail(res, 502, "store_unavailable", "Reservation could not be saved. Please try again.");
      }
      return res.status(201).json({ ok: true, reservation: publicReservation(reservation) });
    }

    if (kind === "session-reservations") {
      const user = await currentUser(req);
      if (!user || !["admin", "mentor"].includes(user.role)) {
        return fail(res, user ? 403 : 401, user ? "forbidden" : "unauthorized", "Mentor or administrator role required.");
      }
      const id = String(req.query?.id || "");
      const [session, userIdsRaw] = await Promise.all([
        readSessionById(id),
        kv(["SMEMBERS", `nt:ws:rsvusers:${id}`]),
      ]);
      if (!session) return fail(res, 404, "not_found", "Session not found.");
      const userIds = userIdsRaw || [];
      const raws = await Promise.all(userIds.map((userId) => kv(["GET", `nt:ws:rsv:${id}:${userId}`])));
      const reservations = [];
      for (const raw of raws) {
        if (!raw) continue;
        reservations.push(publicReservation(JSON.parse(raw)));
      }
      return res.status(200).json({ ok: true, reservations });
    }

    if (kind === "one") {
      const id = String(req.query?.id || "");
      if (!kvConfigured()) {
        const session = SESSIONS_SEED.find((s) => s.id === id);
        if (!session) return fail(res, 404, "not_found", "Session not found.");
        return res.status(200).json({ ok: true, session: publicSession(session, 0) });
      }
      const viewer = await currentUser(req);
      if (req.method === "PATCH") {
        const actor = await isMentorOrAdmin(req, viewer);
        if (!actor) return fail(res, 403, "forbidden", "Mentor or administrator role required.");
        const body = await readBody(req);
        const taken = await seatsTaken(id);
        let errOut = null;
        const updated = await updateSessionRecord(id, async (session) => {
          if (actor.role !== "admin") {
            if (!session.hostUserId || session.hostUserId !== actor.id) {
              errOut = { status: 403, error: "forbidden", message: "You can only modify sessions you created." };
              return { __abort: true };
            }
          }
          if (body.status) {
            const nextStatus = String(body.status).toUpperCase();
            if (!["DEMO_STREAM", "UPCOMING", "LIVE", "COMPLETED", "CANCELLED", "ENDED"].includes(nextStatus)) {
              errOut = { status: 422, error: "invalid_status", message: "Invalid session status." };
              return { __abort: true };
            }
            session.status = nextStatus;
          }
          if (body.title !== undefined) {
            const nextTitle = String(body.title || "").trim();
            if (!nextTitle) {
              errOut = { status: 422, error: "invalid_title", message: "Session title cannot be empty." };
              return { __abort: true };
            }
            session.title = nextTitle.slice(0, 200);
          }
          if (body.day != null) session.day = String(body.day).slice(0, 12);
          if (body.timeLabel != null) session.timeLabel = String(body.timeLabel).slice(0, 40);
          if (body.scheduledAt != null) session.scheduledAt = String(body.scheduledAt).slice(0, 80);
          if (body.startTime != null) {
            if (body.startTime && !Number.isFinite(Date.parse(body.startTime))) {
              errOut = { status: 422, error: "invalid_schedule", message: "Enter a valid date and time." };
              return { __abort: true };
            }
            session.startTime = String(body.startTime).slice(0, 80);
          }
          if (body.durationMinutes != null) {
            const dur = Number(body.durationMinutes);
            if (!Number.isFinite(dur) || dur < 5 || dur > 1440) {
              errOut = { status: 422, error: "invalid_duration", message: "Duration must be between 5 and 1440 minutes." };
              return { __abort: true };
            }
            session.durationMinutes = Math.round(dur);
          }
          if (body.seatLimit != null) {
            const nextLimit = Number(body.seatLimit);
            if (!Number.isFinite(nextLimit) || nextLimit < 1 || nextLimit > 500) {
              errOut = { status: 422, error: "invalid_seat_limit", message: "Seat limit must be between 1 and 500." };
              return { __abort: true };
            }
            if (Math.round(nextLimit) < taken) {
              errOut = { status: 409, error: "seat_limit_conflict", message: `Seat limit cannot be below ${taken} reserved seats.` };
              return { __abort: true };
            }
            session.seatLimit = Math.round(nextLimit);
          }
          if (body.meetingProvider !== undefined) {
            const nextProvider = String(body.meetingProvider || "").trim();
            const curProvider = session.meetingProvider === "google_meet" ? "google_meet" : "nobody_meet";
            if (nextProvider !== curProvider) {
              errOut = { status: 422, error: "provider_immutable", message: "Meeting provider cannot be changed after session creation." };
              return { __abort: true };
            }
          }
          if (body.description != null) session.description = String(body.description).slice(0, 2000);
          if (body.instructor != null) session.instructor = String(body.instructor).slice(0, 80);
          if (body.category != null) session.category = String(body.category).slice(0, 40);
          return session;
        });
        if (!updated) return fail(res, 404, "not_found", "Session not found.");
        if (errOut) return fail(res, errOut.status, errOut.error, errOut.message);
        const session = updated;
        if (session.meetingProvider === "google_meet" && session.googleMeetSpaceName) {
          if (["CANCELLED", "COMPLETED", "ENDED"].includes(session.status)) {
            await endMeetConferenceForUser(actor, session.googleMeetSpaceName).catch(() => null);
          }
        }
        return res.status(200).json({
          ok: true,
          session: await sessionForUser(session, taken, viewer || actor),
        });
      }
      const oneSession = await readSessionById(id);
      if (!oneSession) return fail(res, 404, "not_found", "Session not found.");
      return res.status(200).json({
        ok: true,
        session: await sessionForUser(oneSession, await seatsTaken(id), viewer),
      });
    }

    if (!kvConfigured() && req.method === "GET") {
      return res.status(200).json({
        ok: true,
        persistent: false,
        sessions: SESSIONS_SEED.map((s) => publicSession({ ...s, meetCode: null }, 0)),
        market: marketSessionsNow(),
        message: "KV is not configured; returning seed sessions only.",
      });
    }

    if (req.method === "GET") {
      const sessions = await readSessions();
      const viewer = await currentUser(req);
      return res.status(200).json({
        ok: true,
        persistent: true,
        sessions: await sessionsWithSeats(sessions, viewer),
        market: marketSessionsNow(),
      });
    }
    if (req.method === "POST") {
      const actor = await isMentorOrAdmin(req);
      if (!actor) return fail(res, 403, "forbidden", "Mentor or administrator role required.");
      const body = await readBody(req);
      const title = String(body.title || "").trim();
      if (!title) return fail(res, 422, "invalid_title", "Enter a session title.");
      const startTime = body.startTime ? String(body.startTime).slice(0, 80) : "";
      if (startTime && !Number.isFinite(Date.parse(startTime))) {
        return fail(res, 422, "invalid_schedule", "Enter a valid start date and time.");
      }
      const dur = body.durationMinutes != null ? Number(body.durationMinutes) : 90;
      if (!Number.isFinite(dur) || dur < 5 || dur > 1440) {
        return fail(res, 422, "invalid_duration", "Duration must be between 5 and 1440 minutes.");
      }
      const rawLimit = body.seatLimit != null ? Number(body.seatLimit) : 20;
      if (!Number.isFinite(rawLimit) || rawLimit < 1) {
        return fail(res, 422, "invalid_seat_limit", "Seat limit must be at least 1.");
      }
      const rawProvider = body.meetingProvider != null ? String(body.meetingProvider).trim() : "google_meet";
      if (rawProvider !== "google_meet") {
        return fail(res, 422, "invalid_provider", "Only Google Meet is supported for new sessions.");
      }
      const meetingProvider = "google_meet";
      const nextStatus = String(body.status || "UPCOMING").toUpperCase();
      const spaceRes = await createMeetSpaceForUser(actor.id, { accessType: body.googleAccessType });
      if (!spaceRes.ok) {
        return fail(res, spaceRes.status || 502, spaceRes.error || "google_meet_error", spaceRes.message || "Could not create Google Meet space.");
      }
      const googleMeetUri = spaceRes.space.meetingUri;
      const googleMeetSpaceName = spaceRes.space.spaceName;
      const session = {
        id: `ses-${randomUUID().replace(/-/g, "").slice(0, 10)}`,
        day: String(body.day || "").slice(0, 12),
        title: title.slice(0, 200),
        timeLabel: String(body.timeLabel || body.scheduledAt || "").slice(0, 40),
        instructor: String(body.instructor || actor.name || "Mr Nobody").slice(0, 80),
        instructorRole: body.instructorRole || "Lead Institutional Mentor",
        category: String(body.category || "Live Session").slice(0, 40),
        status: ["DEMO_STREAM", "UPCOMING", "LIVE", "COMPLETED"].includes(nextStatus) ? nextStatus : "UPCOMING",
        scheduledAt: String(body.scheduledAt || startTime || "").slice(0, 80),
        startTime,
        durationMinutes: Math.round(dur),
        description: String(body.description || body.agenda || "").slice(0, 2000),
        requiredTier: String(body.requiredTier || "Free").slice(0, 24),
        seatLimit: Math.min(500, Math.round(rawLimit)),
        meetingProvider,
        googleMeetUri,
        googleMeetSpaceName,
        hostUserId: actor.id || "",
        createdAt: new Date().toISOString(),
      };
      await ensureSeeded();
      await createSessionRecord(session);
      await writeJson(`nt:ws:chat:${session.id}`, CHAT_SEED.map((m) => ({
        id: `${session.id}-${m.id}`, user: m.user, text: m.text, createdAt: new Date().toISOString(),
      })));
      const created = publicSession(session, 0);
      created.googleMeetUri = session.googleMeetUri;
      created.googleMeetSpaceName = session.googleMeetSpaceName;
      return res.status(201).json({ ok: true, session: created });
    }
    return fail(res, 405, "method_not_allowed", "Method not supported.");
  } catch (err) {
    if (bodyErrorResponse(res, err)) return;
    if (err?.code === "rate_limited") {
      return fail(res, 429, "rate_limited", "Too many admin key attempts. Please wait and try again.");
    }
    if (err?.code === "lock_timeout") {
      return fail(res, 503, "lock_timeout", "Sessions service is temporarily busy. Please try again.");
    }
    console.error(supaMode ? "[sessions:db_error]" : "[sessions:kv_error]", String(err?.message || "unknown_error").slice(0, 80));
    return fail(res, 502, "store_unavailable", "Sessions backend could not reach its store. Please try again.");
  }
}
