// Nobody Meet polling signaling fallback for Vercel serverless.
//
// WebSocket signaling cannot run on Vercel functions, so when the frontend
// is deployed on Vercel without a FastAPI signaling host
// (VITE_SIGNALING_URL unset and same-origin /ws/meet unavailable), it falls
// back to this endpoint: meetings + presence + signal mailboxes in
// Upstash/Vercel KV (KV_REST_API_URL / KV_REST_API_TOKEN). Without KV it
// honestly returns 503 not_configured. Preferred production setup is the
// FastAPI WebSocket signaling server (backend/api/routes/meet.py).
//
// Actions (?action=):
//   status                       public
//   create-meeting  POST         signed-in user (auth cookie/bearer)
//   list-meetings   GET          public upcoming sessions
//   get-meeting     GET ?code=   public
//   cancel-meeting  POST ?code=  host/admin
//   join            POST         {code, peerId, name} -> participants + role
//   presence        POST         {code, peerId, mic, cam, hand, sharing}
//   leave           POST         {code, peerId}
//   signal          POST         {code, from, to, type, payload} relay mailbox
//   poll            GET ?code=&peerId=  drain queued signals + participants
//   chat            POST         {code, peerId, name, text} (via mailboxes)
//   host-control    POST         {code, peerId, control, to} host only
//   ice-config      GET          STUN + TURN from env

import { randomInt, randomUUID } from "node:crypto";
import { bodyErrorResponse, currentUser, kv as workspaceKv, readBody, readJson } from "./_workspace.js";

export const config = { api: { bodyParser: false } };

function missingEnv() {
  const missing = [];
  if (!process.env.KV_REST_API_URL?.trim()) missing.push("KV_REST_API_URL");
  if (!process.env.KV_REST_API_TOKEN?.trim()) missing.push("KV_REST_API_TOKEN");
  if (!process.env.AUTH_SECRET?.trim()) missing.push("AUTH_SECRET");
  return missing;
}

async function kv(command) {
  const r = await fetch(process.env.KV_REST_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.error) throw new Error(`KV request failed (HTTP ${r.status})`);
  return data.result;
}

function meetingCode() {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const part = (n) => Array.from({ length: n },
    () => letters[randomInt(letters.length)]).join("");
  return `${part(3)}-${part(4)}-${part(3)}`;
}

async function refreshMeetingTtl(code) {
  await kv(["EXPIRE", presenceKey(code), 3600]);
  await kv(["EXPIRE", meetKey(code), 3600]);
}

const meetKey = (code) => `nt:meet:${code}`;
const presenceKey = (code) => `nt:meet:presence:${code}`;
const mailboxKey = (code, peerId) => `nt:meet:signal:${code}:${peerId}`;

async function getMeeting(code) {
  const raw = await kv(["GET", meetKey(code)]);
  return raw ? JSON.parse(raw) : null;
}

async function participants(code) {
  const all = await kv(["HGETALL", presenceKey(code)]);
  const now = Date.now();
  const list = [];
  if (Array.isArray(all)) {
    for (let i = 0; i < all.length; i += 2) {
      try {
        const peer = JSON.parse(all[i + 1]);
        if (now - (peer.ts || 0) < 20000) list.push(peer);
        else await kv(["HDEL", presenceKey(code), all[i]]);
      } catch { /* ignore malformed presence */ }
    }
  }
  return list.map(({ ts, userId, ...peer }) => peer);
}

async function loadPeer(code, peerId) {
  if (!peerId) return null;
  const raw = await kv(["HGET", presenceKey(code), String(peerId)]);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function publicPeer(peer) {
  if (!peer) return null;
  const { ts, userId, ...rest } = peer;
  return rest;
}

async function deliver(code, to, message) {
  await kv(["LPUSH", mailboxKey(code, to), JSON.stringify(message)]);
  await kv(["EXPIRE", mailboxKey(code, to), 300]);
}

function iceServers() {
  const servers = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  const turnUrls = (process.env.TURN_URLS || "").split(",").map((u) => u.trim()).filter(Boolean);
  if (turnUrls.length) {
    const turn = { urls: turnUrls };
    if (process.env.TURN_USERNAME) turn.username = process.env.TURN_USERNAME;
    if (process.env.TURN_CREDENTIAL) turn.credential = process.env.TURN_CREDENTIAL;
    servers.push(turn);
  }
  return servers;
}

function fail(res, status, error, message) {
  return res.status(status).json({ ok: false, error, message });
}

function publicMeeting(meeting, includeCode) {
  const item = { ...meeting };
  if (!includeCode) {
    delete item.code;
    delete item.joinPath;
  }
  return item;
}

function hasHostRole(user) {
  return Boolean(user && (user.role === "admin" || user.role === "mentor"));
}

async function canAccessMeeting(user, meeting) {
  if (!user || !meeting) return false;
  if (hasHostRole(user)) return true;
  const sessions = await readJson("nt:ws:sessions", []);
  const session = sessions.find((row) => row.meetCode === meeting.code);
  if (!session) return false;
  const raw = await workspaceKv(["GET", `nt:ws:rsv:${session.id}:${user.id}`]);
  return Boolean(raw);
}

async function syncPeerRole(code, peer, user) {
  const expectedRole = hasHostRole(user) ? "host" : "participant";
  if (peer.role === expectedRole) return peer;
  const updated = { ...peer, role: expectedRole, ts: Date.now() };
  await kv(["HSET", presenceKey(code), updated.peerId, JSON.stringify(updated)]);
  for (const other of await participants(code)) {
    if (other.peerId !== updated.peerId) {
      await deliver(code, other.peerId, { type: "presence", peer: publicPeer(updated) });
    }
  }
  return updated;
}

async function requireMeetingAccess(req, res, code) {
  const user = await currentUser(req);
  if (!user) {
    fail(res, 401, "unauthorized", "Please sign in to continue.");
    return null;
  }
  const meeting = await getMeeting(code);
  if (!meeting) {
    fail(res, 404, "not_found", "Meeting not found. Check the code.");
    return null;
  }
  if (!(await canAccessMeeting(user, meeting))) {
    fail(res, 403, "forbidden", "You do not have access to this meeting.");
    return null;
  }
  return { user, meeting };
}

async function requireOwnedPeer(req, res, code, claimedPeerId) {
  const access = await requireMeetingAccess(req, res, code);
  if (!access) return null;
  const peer = await loadPeer(code, claimedPeerId);
  if (!peer || peer.userId !== access.user.id) {
    fail(res, 403, "forbidden", "That meeting peer does not belong to you.");
    return null;
  }
  return { ...access, peer };
}

export default async function handler(req, res) {
  const action = String(req.query?.action || "status").toLowerCase();
  const missing = missingEnv();

  if (action === "status") {
    return res.status(200).json({
      ok: true, provider: "nobody-meet", mode: "polling",
      configured: missing.length === 0, missing,
      message: missing.length === 0
        ? "Nobody Meet polling signaling is ready."
        : `Set ${missing.join(", ")} for polling signaling, or host the FastAPI WebSocket signaling server and set VITE_SIGNALING_URL.`,
    });
  }
  if (action === "ice-config") {
    try {
      const user = await currentUser(req);
      if (!user) return fail(res, 401, "unauthorized", "Please sign in to continue.");
      return res.status(200).json({ ok: true, provider: "nobody-meet", iceServers: iceServers() });
    } catch {
      return fail(res, 502, "meet_request_failed", "Nobody Meet signaling could not reach its store. Please try again.");
    }
  }
  if (missing.length) {
    return res.status(503).json({
      ok: false, error: "not_configured", missing,
      message: `Nobody Meet signaling is not configured. Set ${missing.join(", ")}, or deploy the FastAPI signaling host.`,
    });
  }

  try {
    if (req.method === "POST" && action === "create-meeting") {
      const user = await currentUser(req);
      if (!user) return fail(res, 401, "unauthorized", "Sign in to schedule a Nobody Meet session.");
      if (user.role !== "admin" && user.role !== "mentor") {
        return fail(res, 403, "forbidden", "Mentor or administrator role required.");
      }
      const created = await kv(["INCR", `nt:rl:meetcreate:${user.id}`]);
      if (created === 1) await kv(["EXPIRE", `nt:rl:meetcreate:${user.id}`, 900]);
      if (created > Number(process.env.MEET_CREATE_RATE_LIMIT || 10)) {
        return fail(res, 429, "rate_limited", "Too many meetings created. Please wait and try again.");
      }
      const body = await readBody(req);
      const title = String(body.title || "").trim();
      if (!title || title.length > 200) return fail(res, 422, "invalid_title", "Enter a session title.");
      let code = meetingCode();
      while (await getMeeting(code)) code = meetingCode();
      const meeting = {
        id: `meet-${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        code, title,
        agenda: String(body.agenda || "").slice(0, 2000),
        hostName: String(body.hostName || body.host_name || user.name || "Host").slice(0, 80),
        hostUserId: user.id,
        startTime: body.startTime || body.start_time || null,
        durationMinutes: Math.min(1440, Math.max(5, Number(body.durationMinutes || body.duration || 60))),
        timezone: String(body.timezone || "Asia/Kolkata"),
        status: "scheduled", provider: "nobody-meet",
        joinPath: `/sessions?meet=${code}`,
        createdAt: new Date().toISOString(),
      };
      await kv(["SET", meetKey(code), JSON.stringify(meeting)]);
      await kv(["SADD", "nt:meet:index", code]);
      return res.status(201).json({ ok: true, provider: "nobody-meet", meeting });
    }

    if (req.method === "GET" && action === "list-meetings") {
      const user = await currentUser(req);
      const codes = (await kv(["SMEMBERS", "nt:meet:index"])) || [];
      const meetings = [];
      for (const code of codes) {
        const meeting = await getMeeting(code);
        if (meeting && ["scheduled", "live"].includes(meeting.status)) {
          const peers = await participants(code);
          const allowed = user ? await canAccessMeeting(user, meeting) : false;
          meetings.push({
            ...publicMeeting(meeting, allowed),
            participantCount: peers.length,
            status: peers.length ? "live" : meeting.status,
          });
        }
      }
      meetings.sort((a, b) => String(a.startTime || a.createdAt).localeCompare(String(b.startTime || b.createdAt)));
      return res.status(200).json({ ok: true, provider: "nobody-meet", meetings });
    }

    if (req.method === "GET" && action === "get-meeting") {
      const access = await requireMeetingAccess(req, res, String(req.query?.code || "").toLowerCase());
      if (!access) return;
      return res.status(200).json({ ok: true, provider: "nobody-meet", meeting: access.meeting });
    }

    if (req.method === "POST" && action === "cancel-meeting") {
      const code = String(req.query?.code || "").toLowerCase();
      const meeting = await getMeeting(code);
      if (!meeting) return fail(res, 404, "not_found", "Meeting not found.");
      const user = await currentUser(req);
      if (!user) return fail(res, 401, "unauthorized", "Please sign in to continue.");
      const canCancel = user.role === "admin"
        || (user.role === "mentor" && meeting.hostUserId === user.id);
      if (!canCancel) {
        return fail(res, 403, "forbidden", "Only the host or an admin can cancel this meeting.");
      }
      meeting.status = "cancelled";
      await kv(["SET", meetKey(code), JSON.stringify(meeting)]);
      return res.status(200).json({ ok: true, meeting });
    }

    if (req.method === "POST" && action === "join") {
      const body = await readBody(req);
      const code = String(body.code || "").toLowerCase();
      const access = await requireMeetingAccess(req, res, code);
      if (!access) return;
      const meeting = access.meeting;
      if (["cancelled", "ended"].includes(meeting.status)) {
        return fail(res, 404, "not_found", "Meeting not found or already ended.");
      }
      const user = access.user;
      const role = hasHostRole(user) ? "host" : "participant";
      let peerId = randomUUID().replace(/-/g, "");
      while (await loadPeer(code, peerId)) peerId = randomUUID().replace(/-/g, "");
      const peer = {
        peerId,
        userId: user.id,
        name: String(user.name || "Trader").slice(0, 60),
        role, mic: false, cam: false, hand: false, sharing: false, ts: Date.now(),
      };
      const existing = await participants(code);
      await kv(["HSET", presenceKey(code), peer.peerId, JSON.stringify(peer)]);
      await kv(["EXPIRE", presenceKey(code), 3600]);
      for (const other of existing) {
        await deliver(code, other.peerId, { type: "peer-joined", peer: publicPeer(peer) });
      }
      return res.status(200).json({
        ok: true, type: "welcome", code, peerId: peer.peerId, role,
        participants: existing, meeting, iceServers: iceServers(),
      });
    }

    if (req.method === "POST" && action === "presence") {
      const body = await readBody(req);
      const code = String(body.code || "").toLowerCase();
      const owned = await requireOwnedPeer(req, res, code, String(body.peerId || ""));
      if (!owned) return;
      const synced = await syncPeerRole(code, owned.peer, owned.user);
      const peer = { ...synced,
        mic: Boolean(body.mic), cam: Boolean(body.cam),
        hand: Boolean(body.hand), sharing: Boolean(body.sharing), ts: Date.now() };
      await kv(["HSET", presenceKey(code), peer.peerId, JSON.stringify(peer)]);
      await refreshMeetingTtl(code);
      for (const other of await participants(code)) {
        if (other.peerId !== peer.peerId) {
          await deliver(code, other.peerId, { type: "presence", peer: publicPeer(peer) });
        }
      }
      return res.status(200).json({ ok: true });
    }

    if (req.method === "POST" && action === "leave") {
      const body = await readBody(req);
      const code = String(body.code || "").toLowerCase();
      const owned = await requireOwnedPeer(req, res, code, String(body.peerId || ""));
      if (!owned) return;
      await kv(["HDEL", presenceKey(code), owned.peer.peerId]);
      for (const other of await participants(code)) {
        await deliver(code, other.peerId, { type: "peer-left", peerId: owned.peer.peerId });
      }
      return res.status(200).json({ ok: true });
    }

    if (req.method === "POST" && action === "signal") {
      const body = await readBody(req);
      const code = String(body.code || "").toLowerCase();
      const owned = await requireOwnedPeer(req, res, code, String(body.peerId || body.from || ""));
      if (!owned) return;
      if (!["offer", "answer", "ice"].includes(body.type)) {
        return fail(res, 422, "invalid_signal", "Signal type must be offer, answer or ice.");
      }
      await deliver(code, String(body.to || ""),
        { type: body.type, from: owned.peer.peerId, payload: body.payload });
      return res.status(200).json({ ok: true });
    }

    if (req.method === "POST" && action === "chat") {
      const body = await readBody(req);
      const code = String(body.code || "").toLowerCase();
      const owned = await requireOwnedPeer(req, res, code, String(body.peerId || ""));
      if (!owned) return;
      const text = String(body.text || "").trim().slice(0, 1000);
      if (!text) return fail(res, 422, "empty_chat", "Message is empty.");
      for (const other of await participants(code)) {
        if (other.peerId !== owned.peer.peerId) {
          await deliver(code, other.peerId, {
            type: "chat", from: owned.peer.peerId,
            name: owned.peer.name, text,
            at: new Date().toISOString(),
          });
        }
      }
      return res.status(200).json({ ok: true });
    }

    if (req.method === "POST" && action === "host-control") {
      const body = await readBody(req);
      const code = String(body.code || "").toLowerCase();
      const user = await currentUser(req);
      if (!user) return fail(res, 401, "unauthorized", "Please sign in to continue.");
      const meeting = await getMeeting(code);
      if (!meeting) return fail(res, 404, "not_found", "Meeting not found. Check the code.");
      const existingPeer = await loadPeer(code, String(body.peerId || ""));
      if (!existingPeer || existingPeer.userId !== user.id) {
        return fail(res, 403, "forbidden", "That meeting peer does not belong to you.");
      }
      const syncedPeer = await syncPeerRole(code, existingPeer, user);
      if (!hasHostRole(user)) {
        return fail(res, 403, "forbidden", "Only the host can do that.");
      }
      const peers = await participants(code);
      if (body.control === "end") {
        meeting.status = "ended";
        await kv(["SET", meetKey(code), JSON.stringify(meeting)]);
        for (const other of peers) {
          if (other.peerId !== syncedPeer.peerId) {
            await deliver(code, other.peerId, { type: "ended", from: syncedPeer.peerId });
          }
        }
      } else if (body.control === "mute-all") {
        for (const other of peers) {
          if (other.peerId !== syncedPeer.peerId) {
            await deliver(code, other.peerId, { type: "mute-request", from: syncedPeer.peerId });
          }
        }
      } else if (["mute-request", "remove"].includes(body.control)) {
        const target = String(body.targetPeerId || body.to || "");
        if (!target || target === syncedPeer.peerId) {
          return fail(res, 422, "invalid_target", "Choose another participant.");
        }
        const targetPeer = await loadPeer(code, target);
        if (!targetPeer) {
          return fail(res, 404, "not_found", "Participant not found.");
        }
        if (body.control === "remove" && targetPeer.role === "host") {
          return fail(res, 403, "forbidden", "Cannot remove another host.");
        }
        await deliver(code, target, {
          type: body.control === "remove" ? "removed" : "mute-request", from: syncedPeer.peerId,
        });
        if (body.control === "remove") {
          await kv(["SET", `nt:meet:removed:${code}:${target}`, "1", "EX", 120]);
          await kv(["HDEL", presenceKey(code), target]);
        }
      } else {
        return fail(res, 422, "invalid_control", "Unknown host control.");
      }
      return res.status(200).json({ ok: true });
    }

    if ((req.method === "GET" || req.method === "POST") && action === "poll") {
      const body = req.method === "POST" ? await readBody(req) : {};
      const code = String(body.code || req.query?.code || "").toLowerCase();
      const peerId = String(body.peerId || req.query?.peerId || "");
      const user = await currentUser(req);
      if (!user) return fail(res, 401, "unauthorized", "Please sign in to continue.");
      const removed = await kv(["GET", `nt:meet:removed:${code}:${peerId}`]);
      if (removed) {
        await kv(["DEL", `nt:meet:removed:${code}:${peerId}`]);
        return res.status(200).json({ ok: true, messages: [{ type: "removed" }], participants: [] });
      }
      const owned = await requireOwnedPeer(req, res, code, peerId);
      if (!owned) return;
      const synced = await syncPeerRole(code, owned.peer, owned.user);
      const peer = { ...synced, ts: Date.now() };
      await kv(["HSET", presenceKey(code), owned.peer.peerId, JSON.stringify(peer)]);
      await refreshMeetingTtl(code);
      const messages = [];
      for (let i = 0; i < 20; i += 1) {
        const item = await kv(["RPOP", mailboxKey(code, peerId)]);
        if (!item) break;
        try { messages.push(JSON.parse(item)); } catch { /* skip */ }
      }
      return res.status(200).json({
        ok: true, messages, participants: await participants(code),
      });
    }

    return fail(res, 405, "method_not_allowed", "Method/action not supported.");
  } catch (err) {
    if (bodyErrorResponse(res, err)) return;
    return res.status(502).json({
      ok: false, error: "meet_request_failed",
      message: "Nobody Meet signaling could not reach its store. Please try again.",
    });
  }
}
