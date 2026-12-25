import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// Local Upstash KV REST store (supporting EVAL for RESERVE_LUA and CANCEL_LUA)
const store = new Map();
const lists = new Map();
const sets = new Map();
const realFetch = globalThis.fetch;

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (!target.startsWith("https://kv.phase2.test")) {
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
    const s = sets.get(key) || new Set();
    s.add(a);
    sets.set(key, s);
    result = 1;
  }
  if (op === "SREM") {
    const s = sets.get(key) || new Set();
    s.delete(a);
    sets.set(key, s);
    result = 1;
  }
  if (op === "SMEMBERS") result = Array.from(sets.get(key) || []);
  if (op === "HSET") {
    const hash = JSON.parse(store.get(key) || "{}");
    hash[a] = b;
    store.set(key, JSON.stringify(hash));
    result = 1;
  }
  if (op === "HGET") result = JSON.parse(store.get(key) || "{}")[a] || null;
  if (op === "HDEL") {
    const hash = JSON.parse(store.get(key) || "{}");
    delete hash[a];
    store.set(key, JSON.stringify(hash));
    result = 1;
  }
  if (op === "HGETALL") result = Object.entries(JSON.parse(store.get(key) || "{}")).flat();
  if (op === "LPUSH") {
    const list = lists.get(key) || [];
    list.unshift(a);
    lists.set(key, list);
    result = list.length;
  }
  if (op === "RPOP") {
    const list = lists.get(key) || [];
    result = list.pop() || null;
    lists.set(key, list);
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
      if (store.has(rsvKey)) {
        result = [0, "duplicate"];
      } else if (Number(store.get(countKey) || "0") >= Number(limitStr)) {
        result = [0, "full"];
      } else {
        store.set(rsvKey, rsvVal);
        store.set(countKey, String(Number(store.get(countKey) || "0") + 1));
        const su = sets.get(usersKey) || new Set(); su.add(userId); sets.set(usersKey, su);
        const sm = sets.get(myKey) || new Set(); sm.add(sessionId); sets.set(myKey, sm);
        result = [1, "ok"];
      }
    } else {
      const [rsvKey, countKey, usersKey, myKey] = keys;
      const [userId, sessionId] = args;
      if (!store.has(rsvKey)) {
        result = 0;
      } else {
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

process.env.AUTH_SECRET = "phase2-auth-secret";
process.env.KV_REST_API_URL = "https://kv.phase2.test";
process.env.KV_REST_API_TOKEN = "phase2-kv-token";
process.env.ALLOWED_ORIGINS = "https://app.nobodytrader.test";
process.env.MENTOR_EMAILS = "mentor@example.com";

const users = {
  mentor: { id: "usr-mentor", email: "mentor@example.com", name: "Mentor", role: "mentor", status: "active", tokenVersion: 1 },
  student1: { id: "usr-s1", email: "s1@example.com", name: "Student One", role: "member", status: "active", tokenVersion: 1 },
  student2: { id: "usr-s2", email: "s2@example.com", name: "Student Two", role: "member", status: "active", tokenVersion: 1 },
};
for (const u of Object.values(users)) {
  store.set(`nt:user:${u.email}`, JSON.stringify(u));
}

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
    if (reserveMatch) req.query.id = reserveMatch[1];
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
    if (url.pathname.startsWith("/api/sessions")) {
      await sessionsHandler(req, fakeRes);
      return;
    }
    if (url.pathname.startsWith("/api/meet-signaling")) {
      await meetHandler(req, fakeRes);
      return;
    }
    res.statusCode = 404;
    res.end();
  });
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

async function api(urlPath, { method = "GET", user, body, headers = {} } = {}) {
  const h = { origin: base, ...headers };
  if (user) h.cookie = cookieFor(user);
  if (body) h["content-type"] = "application/json";
  const r = await realFetch(`${base}${urlPath}`, {
    method,
    headers: h,
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, headers: r.headers, data: d };
}

try {
  // Test 11: CORS preflight & trusted-origin restrictions on api/meet-signaling.js
  const preflightTrusted = await api("/api/meet-signaling?action=status", {
    method: "OPTIONS",
    headers: { origin: "https://app.nobodytrader.test" },
  });
  assert(preflightTrusted.status === 204, `CORS preflight expected 204, got ${preflightTrusted.status}`);
  assert(
    preflightTrusted.headers.get("access-control-allow-origin") === "https://app.nobodytrader.test",
    "Trusted origin did not receive ACAO header"
  );
  assert(
    preflightTrusted.headers.get("access-control-allow-credentials") === "true",
    "Trusted origin missing Allow-Credentials"
  );
  const untrusted = await api("/api/meet-signaling?action=status", {
    method: "GET",
    headers: { origin: "https://evil.example.com" },
  });
  assert(!untrusted.headers.get("access-control-allow-origin"), "Untrusted origin received ACAO");

  // Test 2 + 12: Mentor creates linked meeting with seatLimit=1
  const created = await api("/api/meet-signaling?action=create-meeting", {
    method: "POST",
    user: users.mentor,
    body: { title: "Phase 2 Linked Class", seatLimit: 1 },
  });
  assert(created.status === 201 && created.data.meeting?.code && created.data.session?.id, "create-meeting did not create linked session");
  const code = created.data.meeting.code;
  const sessionId = created.data.session.id;

  // Test 3: Unauthorized user cannot access meeting code via /api/sessions or list-meetings
  const anonSessions = await api("/api/sessions");
  const anonRow = anonSessions.data.sessions.find((s) => s.id === sessionId);
  assert(anonRow && !anonRow.meetCode, "Anonymous /api/sessions exposed private meetCode");
  const unreservedList = await api("/api/meet-signaling?action=list-meetings", { user: users.student1 });
  const unreservedMeet = unreservedList.data.meetings.find((m) => m.id === created.data.meeting.id);
  assert(unreservedMeet && !unreservedMeet.code, "Unreserved student received private meeting code in list-meetings");

  // Test 2 (Unreserved rejected) & Test 12 (Reservation + seat limit)
  const unreservedJoin = await api("/api/meet-signaling?action=join", {
    method: "POST",
    user: users.student1,
    body: { code },
  });
  assert(unreservedJoin.status === 403, `Unreserved student join expected 403, got ${unreservedJoin.status}`);

  const reserve1 = await api(`/api/sessions/${sessionId}/reserve`, { method: "POST", user: users.student1 });
  assert(reserve1.status === 201, `Student1 reserve failed: ${reserve1.status}`);
  const dupReserve = await api(`/api/sessions/${sessionId}/reserve`, { method: "POST", user: users.student1 });
  assert(dupReserve.status === 409 && dupReserve.data.error === "duplicate", "Duplicate reservation not rejected");
  const fullReserve = await api(`/api/sessions/${sessionId}/reserve`, { method: "POST", user: users.student2 });
  assert(fullReserve.status === 409 && fullReserve.data.error === "full", "Seat limit (1) did not reject student2");

  // Test 1: Authorized reserved student joins linked meeting
  const mentorJoin = await api("/api/meet-signaling?action=join", {
    method: "POST", user: users.mentor, body: { code },
  });
  assert(mentorJoin.status === 200 && mentorJoin.data.role === "host", "Mentor join failed");
  const s1Join = await api("/api/meet-signaling?action=join", {
    method: "POST", user: users.student1, body: { code },
  });
  assert(s1Join.status === 200 && s1Join.data.role === "participant", "Reserved student join failed");

  // Test 8: Removed participant cannot signal or rejoin
  const remRes = await api("/api/meet-signaling?action=host-control", {
    method: "POST",
    user: users.mentor,
    body: { code, peerId: mentorJoin.data.peerId, control: "remove", targetPeerId: s1Join.data.peerId },
  });
  assert(remRes.status === 200, "Host remove failed");
  const sigAfterRem = await api("/api/meet-signaling?action=signal", {
    method: "POST",
    user: users.student1,
    body: { code, peerId: s1Join.data.peerId, to: mentorJoin.data.peerId, type: "offer", payload: {} },
  });
  assert(sigAfterRem.status === 403, `Removed peer signaling expected 403, got ${sigAfterRem.status}`);
  const rejoinAfterRem = await api("/api/meet-signaling?action=join", {
    method: "POST",
    user: users.student1,
    body: { code },
  });
  assert(rejoinAfterRem.status === 403 && rejoinAfterRem.data.error === "removed", `Removed user rejoin expected 403 removed, got ${rejoinAfterRem.status}`);

  // Test 9: Host demotion prevents host-only actions
  process.env.MENTOR_EMAILS = "";
  const demoted = { ...users.mentor, role: "member" };
  store.set(`nt:user:${demoted.email}`, JSON.stringify(demoted));
  const demotedEnd = await api("/api/meet-signaling?action=host-control", {
    method: "POST",
    user: demoted,
    body: { code, peerId: mentorJoin.data.peerId, control: "end" },
  });
  assert(demotedEnd.status === 403, `Demoted creator host-control expected 403, got ${demotedEnd.status}`);
  process.env.MENTOR_EMAILS = "mentor@example.com";
  store.set(`nt:user:${users.mentor.email}`, JSON.stringify(users.mentor));

  // Test 4 & 7: Ended meeting cleans up presence data and rejects join & signaling
  const endRes = await api("/api/meet-signaling?action=host-control", {
    method: "POST",
    user: users.mentor,
    body: { code, peerId: mentorJoin.data.peerId, control: "end" },
  });
  assert(endRes.status === 200, "Host end failed");
  assert(!store.has(`nt:meet:presence:${code}`), "Presence data was not cleaned up on meeting end");
  const joinEnded = await api("/api/meet-signaling?action=join", {
    method: "POST", user: users.mentor, body: { code },
  });
  assert(joinEnded.status === 410 && joinEnded.data.error === "ended", `Ended join expected 410, got ${joinEnded.status}`);
  const sigEnded = await api("/api/meet-signaling?action=signal", {
    method: "POST",
    user: users.mentor,
    body: { code, peerId: mentorJoin.data.peerId, to: "x", type: "ice", payload: {} },
  });
  assert(sigEnded.status === 410 && sigEnded.data.error === "ended", `Ended signal expected 410, got ${sigEnded.status}`);

  // Test 5: Cancelled meeting rejects join and signaling
  const created2 = await api("/api/meet-signaling?action=create-meeting", {
    method: "POST", user: users.mentor, body: { title: "Cancelled Class" },
  });
  const code2 = created2.data.meeting.code;
  const m2Join = await api("/api/meet-signaling?action=join", {
    method: "POST", user: users.mentor, body: { code: code2 },
  });
  assert(m2Join.status === 200, "Join meeting 2 failed");
  const cancelRes = await api(`/api/meet-signaling?action=cancel-meeting&code=${code2}`, {
    method: "POST", user: users.mentor,
  });
  assert(cancelRes.status === 200 && !store.has(`nt:meet:presence:${code2}`), "Cancel meeting did not clean presence");
  const joinCancelled = await api("/api/meet-signaling?action=join", {
    method: "POST", user: users.mentor, body: { code: code2 },
  });
  assert(joinCancelled.status === 410 && joinCancelled.data.error === "cancelled", `Cancelled join expected 410, got ${joinCancelled.status}`);
  const sigCancelled = await api("/api/meet-signaling?action=signal", {
    method: "POST",
    user: users.mentor,
    body: { code: code2, peerId: m2Join.data.peerId, to: "x", type: "offer", payload: {} },
  });
  assert(sigCancelled.status === 410 && sigCancelled.data.error === "cancelled", `Cancelled signal expected 410, got ${sigCancelled.status}`);

  // Test 6: Expired meeting rejects access
  const created3 = await api("/api/meet-signaling?action=create-meeting", {
    method: "POST",
    user: users.mentor,
    body: {
      title: "Expired Class",
      startTime: new Date(Date.now() - 120 * 60_000).toISOString(),
      durationMinutes: 30,
    },
  });
  const code3 = created3.data.meeting.code;
  const joinExpired = await api("/api/meet-signaling?action=get-meeting&code=" + code3, {
    method: "GET", user: users.mentor,
  });
  assert(joinExpired.status === 410 && joinExpired.data.error === "expired", `Expired meeting expected 410, got ${joinExpired.status}`);

  // Test 10: Community Join & Sessions UI wiring in pipforge_trading_chart_v7.html
  const html = readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
  assert(html.includes("joinAuthorizedRoom"), "Community/Live joinAuthorizedRoom helper missing");
  assert(html.includes("hydrateCommunity"), "hydrateCommunity missing");
  assert(html.includes('q("[data-room]").forEach(b=>b.onclick=()=>joinAuthorizedRoom(b))'), "Community [data-room] button not wired to joinAuthorizedRoom");
  assert(!html.includes("Checking seats…"), "Static fallback 'Checking seats…' card still present");
  assert(html.includes("Loading live mentor sessions…") && html.includes("No live mentor sessions are scheduled right now."), "Loading/empty session states missing");

  console.log("phase 2 lifecycle & access tests passed (12/12 scenarios)");
} finally {
  server.closeAllConnections?.();
  server.close();
}
