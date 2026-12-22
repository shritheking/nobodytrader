// Combined Vercel function for the live HTML Sessions view.
// vercel.json rewrites /api/sessions, /api/sessions/market and
// /api/sessions/:id/reserve here so Hobby stays within 12 functions.

import {
  SESSIONS_SEED,
  cors,
  marketSessionsNow,
  ensureMeet,
  ensureSeeded,
  isAdmin,
  kvConfigured,
  meetingCode,
  notConfigured,
  randomUUID,
  readBody,
  readJson,
  writeJson,
  CHAT_SEED,
} from "./_workspace.js";

export const config = { api: { bodyParser: false } };

function publicSession(session) {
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
    meetCode: session.meetCode,
  };
  if (session.recordingDuration) item.recordingDuration = session.recordingDuration;
  return item;
}

function routeKind(req) {
  const explicit = String(req.query?.kind || "").toLowerCase();
  if (explicit) return explicit;
  const url = String(req.url || "");
  if (url.includes("/market")) return "market";
  if (url.includes("/reserve")) return "reserve";
  return "list";
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  const kind = routeKind(req);

  if (kind === "market") {
    return res.status(200).json({ ok: true, sessions: marketSessionsNow() });
  }

  if (kind === "reserve") {
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "method_not_allowed" });
    const id = String(req.query?.id || "");
    if (!kvConfigured()) return notConfigured(res);
    try {
      await ensureSeeded();
      const sessions = await readJson("nt:ws:sessions", []);
      if (!sessions.some((s) => s.id === id)) {
        return res.status(404).json({ ok: false, error: "not_found" });
      }
      const body = await readBody(req);
      const reservation = {
        id: `rsv-${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        sessionId: id,
        user: String(body.user || "Trader").slice(0, 80),
        createdAt: new Date().toISOString(),
      };
      const key = `nt:ws:reserve:${id}`;
      const rows = await readJson(key, []);
      rows.push(reservation);
      await writeJson(key, rows);
      return res.status(201).json({ ok: true, reservation });
    } catch {
      return res.status(502).json({ ok: false, error: "store_unavailable" });
    }
  }

  if (!kvConfigured()) {
    if (req.method === "GET") {
      return res.status(200).json({
        ok: true,
        persistent: false,
        sessions: SESSIONS_SEED.map((s) => publicSession({ ...s, meetCode: null })),
        market: marketSessionsNow(),
        message: "KV is not configured; returning seed sessions only.",
      });
    }
    return notConfigured(res);
  }
  try {
    await ensureSeeded();
    if (req.method === "GET") {
      const sessions = await readJson("nt:ws:sessions", []);
      return res.status(200).json({
        ok: true, persistent: true, sessions: sessions.map(publicSession), market: marketSessionsNow(),
      });
    }
    if (req.method === "POST") {
      if (!isAdmin(req)) return res.status(403).json({ ok: false, error: "forbidden" });
      const body = await readBody(req);
      const title = String(body.title || "").trim();
      if (!title) return res.status(422).json({ ok: false, error: "invalid_title" });
      const session = {
        id: `ses-${randomUUID().replace(/-/g, "").slice(0, 10)}`,
        title,
        instructor: body.instructor || "Mr Nobody",
        instructorRole: body.instructorRole || "Lead Institutional Mentor",
        category: body.category || "London Killzone",
        status: ["DEMO_STREAM", "UPCOMING", "COMPLETED"].includes(body.status) ? body.status : "UPCOMING",
        scheduledAt: body.scheduledAt || "",
        durationMinutes: Number(body.durationMinutes || 60),
        description: body.description || "",
        requiredTier: body.requiredTier || "Premium",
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
      return res.status(201).json({ ok: true, session: publicSession(session) });
    }
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  } catch {
    return res.status(502).json({ ok: false, error: "store_unavailable" });
  }
}
