// Combined Vercel function for the live HTML Sessions view.
// Reservations use Upstash Redis EVAL so concurrent requests cannot overwrite
// each other. Students must be signed in. Public payloads never include email.

import {
  SESSIONS_SEED,
  cors,
  marketSessionsNow,
  ensureMeet,
  ensureSeeded,
  isAdmin,
  currentUser,
  kv,
  kvConfigured,
  meetingCode,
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

export const config = { api: { bodyParser: false } };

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

async function isMentorOrAdmin(req) {
  const user = await currentUser(req);
  if (user && (user.role === "admin" || user.role === "mentor")) return user;
  if (await isAdmin(req)) return { id: "admin", role: "admin", name: "Admin" };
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

async function canSeeMeetCode(user, session) {
  if (!user || !session) return false;
  if (session.meetingProvider !== "google_meet" && !session.meetCode) return false;
  if (session.meetingProvider === "google_meet" && !session.googleMeetUri) return false;
  if (["COMPLETED", "CANCELLED", "ENDED", "EXPIRED"].includes(session.status)) return false;
  if (session.meetCode && kvConfigured()) {
    const rawMeet = await kv(["GET", `nt:meet:${session.meetCode}`]);
    if (rawMeet) {
      try {
        const meet = JSON.parse(rawMeet);
        if (["cancelled", "ended", "expired"].includes(meet.status)) return false;
      } catch { /* ignore */ }
    }
  }
  if (user.role === "admin") return true;
  if (user.role === "mentor" && (!session.hostUserId || session.hostUserId === user.id)) return true;
  if (!kvConfigured()) return false;
  const raw = await kv(["GET", `nt:ws:rsv:${session.id}:${user.id}`]);
  return Boolean(raw);
}

async function sessionForUser(session, seatsTaken, user) {
  const item = publicSession(session, seatsTaken);
  if (await canSeeMeetCode(user, session)) {
    if (session.meetCode) item.meetCode = session.meetCode;
    if (session.meetingProvider === "google_meet" && session.googleMeetUri) {
      item.googleMeetUri = session.googleMeetUri;
      if (user.role === "admin" || (user.role === "mentor" && session.hostUserId === user.id)) {
        item.googleMeetSpaceName = session.googleMeetSpaceName || "";
      }
    }
  }
  return item;
}

async function sessionsWithSeats(sessions, user) {
  const out = [];
  for (const session of sessions) {
    out.push(await sessionForUser(session, kvConfigured() ? await seatsTaken(session.id) : 0, user));
  }
  return out;
}

export default async function handler(req, res) {
  cors(res, req);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!requireTrustedOrigin(req, res)) return;
  const kind = routeKind(req);

  if (kind === "market") {
    return res.status(200).json({ ok: true, sessions: marketSessionsNow() });
  }

  if (!kvConfigured() && kind !== "list" && kind !== "market") {
    return notConfigured(res);
  }

  try {
    if (kvConfigured()) await ensureSeeded();

    if (kind === "mine") {
      const user = await currentUser(req);
      if (!user) return fail(res, 401, "unauthorized", "Please sign in to continue.");
      const ids = (await kv(["SMEMBERS", `nt:ws:myrsv:${user.id}`])) || [];
      const reservations = [];
      const sessions = await readSessions();
      for (const sessionId of ids) {
        const raw = await kv(["GET", `nt:ws:rsv:${sessionId}:${user.id}`]);
        if (!raw) continue;
        const row = JSON.parse(raw);
        const session = sessions.find((s) => s.id === sessionId) || {};
        const item = publicReservation({
          ...row,
          title: session.title || "",
          day: session.day || "",
          timeLabel: session.timeLabel || "",
        });
        if (await canSeeMeetCode(user, session)) {
          if (session.meetCode) item.meetCode = session.meetCode;
          if (session.meetingProvider === "google_meet" && session.googleMeetUri) {
            item.googleMeetUri = session.googleMeetUri;
          }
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
      if (!(await readSessionById(id))) return fail(res, 404, "not_found", "Session not found.");
      const userIds = (await kv(["SMEMBERS", `nt:ws:rsvusers:${id}`])) || [];
      const reservations = [];
      for (const userId of userIds) {
        const raw = await kv(["GET", `nt:ws:rsv:${id}:${userId}`]);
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
        const actor = await isMentorOrAdmin(req);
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
        if (session.meetCode) {
          const rawMeet = await kv(["GET", `nt:meet:${session.meetCode}`]);
          if (rawMeet) {
            try {
              const meet = JSON.parse(rawMeet);
              meet.title = session.title;
              if (session.durationMinutes) meet.durationMinutes = session.durationMinutes;
              if (session.startTime) meet.startTime = session.startTime;
              if (session.description != null) meet.agenda = session.description;
              if (session.status === "CANCELLED") {
                meet.status = "cancelled";
                await kv(["DEL", `nt:meet:presence:${session.meetCode}`]);
                await kv(["SREM", "nt:meet:index", session.meetCode]);
              } else if (session.status === "COMPLETED" || session.status === "ENDED") {
                meet.status = "ended";
                await kv(["DEL", `nt:meet:presence:${session.meetCode}`]);
                await kv(["SREM", "nt:meet:index", session.meetCode]);
              } else if (session.status === "LIVE") {
                meet.status = "live";
              } else if (session.status === "UPCOMING" && meet.status === "cancelled") {
                meet.status = "scheduled";
              }
              await kv(["SET", `nt:meet:${session.meetCode}`, JSON.stringify(meet)]);
            } catch { /* ignore */ }
          } else if (session.status === "LIVE" || session.status === "UPCOMING") {
            await ensureMeet(session);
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
      const meetingProvider = body.meetingProvider != null ? String(body.meetingProvider).trim() : "nobody_meet";
      if (!["nobody_meet", "google_meet"].includes(meetingProvider)) {
        return fail(res, 422, "invalid_provider", "Meeting provider must be nobody_meet or google_meet.");
      }
      const nextStatus = String(body.status || "UPCOMING").toUpperCase();
      let googleMeetUri = "";
      let googleMeetSpaceName = "";
      if (meetingProvider === "google_meet") {
        const spaceRes = await createMeetSpaceForUser(actor.id, { accessType: body.googleAccessType });
        if (!spaceRes.ok) {
          return fail(res, spaceRes.status || 502, spaceRes.error || "google_meet_error", spaceRes.message || "Could not create Google Meet space.");
        }
        googleMeetUri = spaceRes.space.meetingUri;
        googleMeetSpaceName = spaceRes.space.spaceName;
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
        meetingProvider,
        meetCode: meetingProvider === "nobody_meet" ? meetingCode() : "",
        googleMeetUri,
        googleMeetSpaceName,
        hostUserId: actor.id || "",
        createdAt: new Date().toISOString(),
      };
      await ensureSeeded();
      await createSessionRecord(session);
      if (session.meetCode) {
        await ensureMeet(session);
      }
      if (session.meetCode && (startTime || session.status === "LIVE" || body.agenda)) {
        const rawMeet = await kv(["GET", `nt:meet:${session.meetCode}`]);
        if (rawMeet) {
          try {
            const m = JSON.parse(rawMeet);
            if (startTime) m.startTime = startTime;
            if (body.agenda || session.description) m.agenda = String(body.agenda || session.description).slice(0, 2000);
            if (session.hostUserId) m.hostUserId = session.hostUserId;
            if (session.status === "LIVE") m.status = "live";
            await kv(["SET", `nt:meet:${session.meetCode}`, JSON.stringify(m)]);
          } catch { /* ignore */ }
        }
      }
      await writeJson(`nt:ws:chat:${session.id}`, CHAT_SEED.map((m) => ({
        id: `${session.id}-${m.id}`, user: m.user, text: m.text, createdAt: new Date().toISOString(),
      })));
      const created = publicSession(session, 0);
      if (session.meetCode) created.meetCode = session.meetCode;
      if (session.meetingProvider === "google_meet" && session.googleMeetUri) {
        created.googleMeetUri = session.googleMeetUri;
        created.googleMeetSpaceName = session.googleMeetSpaceName;
      }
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
    return fail(res, 502, "store_unavailable", "Sessions backend could not reach its store. Please try again.");
  }
}
