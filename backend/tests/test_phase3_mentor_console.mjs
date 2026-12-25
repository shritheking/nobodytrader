import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const store = new Map();
const lists = new Map();
const sets = new Map();
const realFetch = globalThis.fetch;

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (!target.startsWith("https://kv.phase3.test")) {
    return realFetch(url, options);
  }
  const command = JSON.parse(options.body);
  const [op, key, a, b] = command;
  let result = null;
  if (op === "GET") result = store.has(key) ? store.get(key) : null;
  if (op === "SET") { if (command.includes("NX") && store.has(key)) { result = null; } else { store.set(key, a); result = "OK"; } }
  if (op === "DEL") { store.delete(key); lists.delete(key); sets.delete(key); result = 1; }
  if (op === "EXPIRE") result = 1;
  if (op === "INCR") {
    const n = Number(store.get(key) || 0) + 1;
    store.set(key, String(n));
    result = n;
  }
  if (op === "SADD") {
    const s = sets.get(key) || new Set(); s.add(a); sets.set(key, s); result = 1;
  }
  if (op === "SREM") {
    const s = sets.get(key) || new Set(); s.delete(a); sets.set(key, s); result = 1;
  }
  if (op === "SMEMBERS") result = Array.from(sets.get(key) || []);
  if (op === "HSET") {
    const hash = JSON.parse(store.get(key) || "{}"); hash[a] = b; store.set(key, JSON.stringify(hash)); result = 1;
  }
  if (op === "HGET") result = JSON.parse(store.get(key) || "{}")[a] || null;
  if (op === "HDEL") {
    const hash = JSON.parse(store.get(key) || "{}"); delete hash[a]; store.set(key, JSON.stringify(hash)); result = 1;
  }
  if (op === "HGETALL") result = Object.entries(JSON.parse(store.get(key) || "{}")).flat();
  if (op === "LPUSH") {
    const list = lists.get(key) || []; list.unshift(a); lists.set(key, list); result = list.length;
  }
  if (op === "RPOP") {
    const list = lists.get(key) || []; result = list.pop() || null; lists.set(key, list);
  }
  if (op === "EVAL") {
    const script = command[1];
    const numKeys = Number(command[2]);
    const keys = command.slice(3, 3 + numKeys);
    const args = command.slice(3 + numKeys);
    if (String(script).includes("redis.call('GET', KEYS[1]) == ARGV[1]")) {
      result = store.get(keys[0]) === args[0] ? (store.delete(keys[0]), 1) : 0;
    } else if (script.includes("duplicate")) {
      const [rsvKey, countKey, usersKey, myKey] = keys;
      const [limitStr, rsvVal, userId, sessionId] = args;
      if (store.has(rsvKey)) result = [0, "duplicate"];
      else if (Number(store.get(countKey) || "0") >= Number(limitStr)) result = [0, "full"];
      else {
        store.set(rsvKey, rsvVal);
        store.set(countKey, String(Number(store.get(countKey) || "0") + 1));
        const su = sets.get(usersKey) || new Set(); su.add(userId); sets.set(usersKey, su);
        const sm = sets.get(myKey) || new Set(); sm.add(sessionId); sets.set(myKey, sm);
        result = [1, "ok"];
      }
    } else {
      const [rsvKey, countKey, usersKey, myKey] = keys;
      const [userId, sessionId] = args;
      if (!store.has(rsvKey)) result = 0;
      else {
        store.delete(rsvKey);
        const c = Number(store.get(countKey) || "0");
        if (c > 0) store.set(countKey, String(c - 1));
        (sets.get(usersKey) || new Set()).delete(userId);
        (sets.get(myKey) || new Set()).delete(sessionId);
        result = 1;
      }
    }
  }
  return { ok: true, status: 200, json: async () => ({ result }) };
};

process.env.AUTH_SECRET = "phase3-auth-secret";
process.env.KV_REST_API_URL = "https://kv.phase3.test";
process.env.KV_REST_API_TOKEN = "phase3-kv-token";
process.env.ADMIN_EMAILS = "admin@example.com";
process.env.MENTOR_EMAILS = "mentor@example.com";

const users = {
  admin: { id: "usr-admin", email: "admin@example.com", name: "Admin User", role: "admin", status: "active", tokenVersion: 1 },
  mentor: { id: "usr-mentor", email: "mentor@example.com", name: "Mentor User", role: "mentor", status: "active", tokenVersion: 1 },
  student1: { id: "usr-s1", email: "s1@example.com", name: "Student One", role: "member", status: "active", tokenVersion: 1 },
  student2: { id: "usr-s2", email: "s2@example.com", name: "Student Two", role: "member", status: "active", tokenVersion: 1 },
};
for (const u of Object.values(users)) store.set(`nt:user:${u.email}`, JSON.stringify(u));

function cookieFor(user) {
  const jti = `jti-${user.id}`;
  store.set(`nt:session:${jti}`, JSON.stringify({
    userId: user.id, email: user.email, exp: Math.floor(Date.now() / 1000) + 1800, tv: 1,
  }));
  const payload = {
    sub: user.id, email: user.email, role: user.role, jti, tv: 1,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 1800,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return `nt_session=${encodeURIComponent(`v1.${body}.${sig}`)}`;
}

const { default: meetHandler } = await import("../../api/meet-signaling.js");
const { default: sessionsHandler } = await import("../../api/sessions.js");

const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url, "http://127.0.0.1");
    req.query = Object.fromEntries(url.searchParams.entries());
    const reserveMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/reserve$/);
    const rsvListMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/reservations$/);
    const oneMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (reserveMatch) req.query.id = reserveMatch[1];
    else if (rsvListMatch) req.query.id = rsvListMatch[1];
    else if (oneMatch && oneMatch[1] !== "reservations" && oneMatch[1] !== "market") req.query.id = oneMatch[1];
    req.body = raw ? JSON.parse(raw) : {};
    const fakeRes = {
      statusCode: 200,
      headers: {},
      status(c) { this.statusCode = c; return this; },
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      json(obj) {
        res.statusCode = this.statusCode;
        for (const [k, v] of Object.entries(this.headers)) res.setHeader(k, v);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(obj));
      },
      end(body = "") {
        res.statusCode = this.statusCode;
        for (const [k, v] of Object.entries(this.headers)) res.setHeader(k, v);
        res.end(body);
      },
    };
    if (url.pathname.startsWith("/api/sessions")) await sessionsHandler(req, fakeRes);
    else if (url.pathname.startsWith("/api/meet-signaling")) await meetHandler(req, fakeRes);
    else { res.statusCode = 404; res.end(); }
  });
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

async function api(urlPath, { method = "GET", user, body } = {}) {
  const headers = { origin: base };
  if (user) headers.cookie = cookieFor(user);
  if (body) headers["content-type"] = "application/json";
  const r = await realFetch(`${base}${urlPath}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

try {
  // 1. Mentor session creation
  const startIso = new Date(Date.now() + 3600_000).toISOString();
  const mCreate = await api("/api/sessions", {
    method: "POST",
    user: users.mentor,
    body: {
      title: "Mentor London Live",
      description: "Liquidity & order block walkthrough",
      startTime: startIso,
      timeLabel: "2026-12-26 · 09:00",
      durationMinutes: 75,
      seatLimit: 2,
    },
  });
  assert(mCreate.status === 201 && mCreate.data.session?.meetCode, "Test 1 failed: mentor session creation");
  const sesId = mCreate.data.session.id;
  const meetCode = mCreate.data.session.meetCode;

  // 2. Admin session creation
  const aCreate = await api("/api/sessions", {
    method: "POST",
    user: users.admin,
    body: { title: "Admin Risk Workshop", startTime: startIso, durationMinutes: 60, seatLimit: 10 },
  });
  assert(aCreate.status === 201 && aCreate.data.session?.id, "Test 2 failed: admin session creation");
  const adminSesId = aCreate.data.session.id;

  // 3. Unauthorized session creation rejection
  const sCreate = await api("/api/sessions", {
    method: "POST",
    user: users.student1,
    body: { title: "Unauthorized Class", seatLimit: 10 },
  });
  assert(sCreate.status === 403, `Test 3 failed: expected 403, got ${sCreate.status}`);

  // 4. Session editing
  const mEdit = await api(`/api/sessions/${sesId}`, {
    method: "PATCH",
    user: users.mentor,
    body: { title: "Mentor London Live Updated", durationMinutes: 90, description: "Updated agenda" },
  });
  assert(mEdit.status === 200 && mEdit.data.session.title === "Mentor London Live Updated" && mEdit.data.session.durationMinutes === 90, "Test 4 failed: session editing");

  // 8. Student reservation
  const r1 = await api(`/api/sessions/${sesId}/reserve`, { method: "POST", user: users.student1 });
  const r2 = await api(`/api/sessions/${sesId}/reserve`, { method: "POST", user: users.student2 });
  assert(r1.status === 201 && r2.status === 201, "Test 8 failed: student reservations");

  // 6. Seat-limit validation (cannot lower below 2 reserved seats)
  const lowerLimit = await api(`/api/sessions/${sesId}`, {
    method: "PATCH",
    user: users.mentor,
    body: { seatLimit: 1 },
  });
  assert(lowerLimit.status === 409 && lowerLimit.data.error === "seat_limit_conflict", `Test 6 failed: expected 409 seat_limit_conflict, got ${lowerLimit.status}`);

  // 7. Reservation roster accuracy (no email leaked, student denied)
  const roster = await api(`/api/sessions/${sesId}/reservations`, { user: users.mentor });
  assert(roster.status === 200 && roster.data.reservations.length === 2, "Test 7 failed: roster count");
  assert(roster.data.reservations.every((row) => !row.email && row.user && row.createdAt && row.status === "active"), "Test 7 failed: roster format or PII leak");
  const studentRoster = await api(`/api/sessions/${sesId}/reservations`, { user: users.student1 });
  assert(studentRoster.status === 403, "Test 7 failed: student should not access full roster");

  // 9. Student cancellation (restores seat)
  const cancelR2 = await api(`/api/sessions/${sesId}/reserve`, { method: "DELETE", user: users.student2 });
  assert(cancelR2.status === 200, "Test 9 failed: student cancellation");
  const sesAfterCancel = await api(`/api/sessions/${sesId}`, { user: users.student2 });
  assert(sesAfterCancel.data.session.seatsLeft === 1 && !sesAfterCancel.data.session.meetCode, "Test 9/13 failed: seat not restored or unreserved student saw meetCode");

  // 13. Student access restrictions (unreserved student2 cannot join)
  const unreservedJoin = await api("/api/meet-signaling?action=join", {
    method: "POST", user: users.student2, body: { code: meetCode },
  });
  assert(unreservedJoin.status === 403, "Test 13 failed: unreserved student allowed to join");

  // 10. Host starting a meeting
  const startPatch = await api(`/api/sessions/${sesId}`, {
    method: "PATCH", user: users.mentor, body: { status: "LIVE" },
  });
  assert(startPatch.status === 200 && startPatch.data.session.status === "LIVE", "Test 10 failed: start live PATCH");
  const mJoin = await api("/api/meet-signaling?action=join", { method: "POST", user: users.mentor, body: { code: meetCode } });
  const s1Join = await api("/api/meet-signaling?action=join", { method: "POST", user: users.student1, body: { code: meetCode } });
  assert(mJoin.status === 200 && s1Join.status === 200, "Test 10 failed: host/student join");
  const startCtrl = await api("/api/meet-signaling?action=host-control", {
    method: "POST", user: users.mentor, body: { code: meetCode, peerId: mJoin.data.peerId, control: "start" },
  });
  assert(startCtrl.status === 200, "Test 10 failed: host-control start");

  // 12. Participant unmute request + removal
  const unmuteCtrl = await api("/api/meet-signaling?action=host-control", {
    method: "POST",
    user: users.mentor,
    body: { code: meetCode, peerId: mJoin.data.peerId, control: "unmute-request", targetPeerId: s1Join.data.peerId },
  });
  assert(unmuteCtrl.status === 200, "Test 12 failed: unmute-request");
  const s1Poll = await api(`/api/meet-signaling?action=poll&code=${meetCode}&peerId=${s1Join.data.peerId}`, { user: users.student1 });
  assert(s1Poll.data.messages.some((m) => m.type === "unmute-request"), "Test 12 failed: unmute-request not delivered");
  const removeCtrl = await api("/api/meet-signaling?action=host-control", {
    method: "POST",
    user: users.mentor,
    body: { code: meetCode, peerId: mJoin.data.peerId, control: "remove", targetPeerId: s1Join.data.peerId },
  });
  assert(removeCtrl.status === 200, "Test 12 failed: remove participant");
  const s1Rejoin = await api("/api/meet-signaling?action=join", { method: "POST", user: users.student1, body: { code: meetCode } });
  assert(s1Rejoin.status === 403, "Test 12 failed: removed participant rejoined");

  // 11. Host ending a meeting
  const endCtrl = await api("/api/meet-signaling?action=host-control", {
    method: "POST", user: users.mentor, body: { code: meetCode, peerId: mJoin.data.peerId, control: "end" },
  });
  assert(endCtrl.status === 200 && !store.has(`nt:meet:presence:${meetCode}`), "Test 11 failed: end meeting");
  const sesAfterEnd = await api(`/api/sessions/${sesId}`, { user: users.mentor });
  assert(sesAfterEnd.data.session.status === "COMPLETED", "Test 11 failed: linked session not marked COMPLETED");

  // 5. Session cancellation (ownership enforced + preserves reservation history)
  const mentorCancelAdmin = await api(`/api/sessions/${adminSesId}`, {
    method: "PATCH", user: users.mentor, body: { status: "CANCELLED" },
  });
  assert(mentorCancelAdmin.status === 403, "Test 5 failed: mentor cancelled admin session");
  const cancelAdminSes = await api(`/api/sessions/${adminSesId}`, {
    method: "PATCH", user: users.admin, body: { status: "CANCELLED" },
  });
  assert(cancelAdminSes.status === 200 && cancelAdminSes.data.session.status === "CANCELLED", "Test 5 failed: cancel session");
  const rosterPreserved = await api(`/api/sessions/${sesId}/reservations`, { user: users.mentor });
  assert(rosterPreserved.data.reservations.length === 1, "Test 5 failed: reservation history not preserved");

  // HTML UI assertions
  const html = readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
  assert(html.includes("renderMentorConsole") && html.includes("Mentor &amp; Admin Session Console"), "Mentor console missing from HTML");
  assert(html.includes("renderMyReservations") && html.includes("My reserved classes"), "Student reserved classes section missing");
  assert(html.includes('data-unmute=') && html.includes("Ask Unmute"), "Ask Unmute host control missing");
  assert(html.includes("unmute-request"), "unmute-request poll handler missing");

  console.log("phase 3 mentor console tests passed (13/13 scenarios)");
} finally {
  server.closeAllConnections?.();
  server.close();
}
