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
  writeJson,
  seatLimitOf,
  CHAT_SEED,
} from "./_workspace.js";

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
    durationMinutes: session.durationMinutes || 60,
    description: session.description || "",
    requiredTier: session.requiredTier || "Free",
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
  if (user.role === "admin" || user.role === "mentor") return true;
  if (!kvConfigured()) return false;
  const raw = await kv(["GET", `nt:ws:rsv:${session.id}:${user.id}`]);
  return Boolean(raw);
}

async function sessionForUser(session, seatsTaken, user) {
  const item = publicSession(session, seatsTaken);
  if (session.meetCode && await canSeeMeetCode(user, session)) item.meetCode = session.meetCode;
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
      const sessions = await readJson("nt:ws:sessions", SESSIONS_SEED);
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
        if (session.meetCode) item.meetCode = session.meetCode;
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
      const sessions = await readJson("nt:ws:sessions", []);
      const session = sessions.find((s) => s.id === id);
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
      if (session.status === "COMPLETED") {
        return fail(res, 409, "completed", "This session is completed and cannot be reserved.");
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
      const sessions = await readJson("nt:ws:sessions", []);
      if (!sessions.some((s) => s.id === id)) return fail(res, 404, "not_found", "Session not found.");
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
      const sessions = await readJson("nt:ws:sessions", []);
      const index = sessions.findIndex((s) => s.id === id);
      if (index < 0) return fail(res, 404, "not_found", "Session not found.");
      const viewer = await currentUser(req);
      if (req.method === "PATCH") {
        if (!(await isAdmin(req))) return fail(res, 403, "forbidden", "Administrator role required.");
        const body = await readBody(req);
        const session = sessions[index];
        if (body.status) {
          if (!["DEMO_STREAM", "UPCOMING", "COMPLETED"].includes(body.status)) {
            return fail(res, 422, "invalid_status", "Invalid session status.");
          }
          session.status = body.status;
        }
        if (body.title) session.title = String(body.title).slice(0, 200);
        if (body.day != null) session.day = String(body.day).slice(0, 12);
        if (body.timeLabel != null) session.timeLabel = String(body.timeLabel).slice(0, 40);
        if (body.seatLimit != null) session.seatLimit = Math.max(1, Math.min(500, Number(body.seatLimit) || 20));
        if (body.description != null) session.description = String(body.description).slice(0, 2000);
        sessions[index] = session;
        await writeJson("nt:ws:sessions", sessions);
        const updated = publicSession(session, await seatsTaken(id));
        if (session.meetCode) updated.meetCode = session.meetCode;
        return res.status(200).json({ ok: true, session: updated });
      }
      return res.status(200).json({
        ok: true,
        session: await sessionForUser(sessions[index], await seatsTaken(id), viewer),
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
      const sessions = await readJson("nt:ws:sessions", []);
      const viewer = await currentUser(req);
      return res.status(200).json({
        ok: true,
        persistent: true,
        sessions: await sessionsWithSeats(sessions, viewer),
        market: marketSessionsNow(),
      });
    }
    if (req.method === "POST") {
      if (!(await isAdmin(req))) return fail(res, 403, "forbidden", "Administrator role required.");
      const body = await readBody(req);
      const title = String(body.title || "").trim();
      if (!title) return fail(res, 422, "invalid_title", "Enter a session title.");
      const session = {
        id: `ses-${randomUUID().replace(/-/g, "").slice(0, 10)}`,
        day: String(body.day || "").slice(0, 12),
        title: title.slice(0, 200),
        timeLabel: String(body.timeLabel || body.scheduledAt || "").slice(0, 40),
        instructor: body.instructor || "Mr Nobody",
        instructorRole: body.instructorRole || "Lead Institutional Mentor",
        category: body.category || "London Killzone",
        status: ["DEMO_STREAM", "UPCOMING", "COMPLETED"].includes(body.status) ? body.status : "UPCOMING",
        scheduledAt: body.scheduledAt || "",
        durationMinutes: Number(body.durationMinutes || 90),
        description: String(body.description || "").slice(0, 2000),
        requiredTier: body.requiredTier || "Free",
        seatLimit: Math.max(1, Math.min(500, seatLimitOf(body))),
        meetCode: meetingCode(),
        createdAt: new Date().toISOString(),
      };
      const sessions = await readJson("nt:ws:sessions", []);
      sessions.unshift(session);
      await writeJson("nt:ws:sessions", sessions);
      await ensureMeet(session);
      await writeJson(`nt:ws:chat:${session.id}`, CHAT_SEED.map((m) => ({
        id: `${session.id}-${m.id}`, user: m.user, text: m.text, createdAt: new Date().toISOString(),
      })));
      const created = publicSession(session, 0);
      created.meetCode = session.meetCode;
      return res.status(201).json({ ok: true, session: created });
    }
    return fail(res, 405, "method_not_allowed", "Method not supported.");
  } catch (err) {
    if (bodyErrorResponse(res, err)) return;
    if (err?.code === "rate_limited") {
      return fail(res, 429, "rate_limited", "Too many admin key attempts. Please wait and try again.");
    }
    return fail(res, 502, "store_unavailable", "Sessions backend could not reach its store. Please try again.");
  }
}
