// Regression tests for Priority 2: demoted-host authorization enforcement
// on Vercel serverless Nobody Meet signaling (api/meet-signaling.js).

import { createServer } from "node:http";
import { createHmac } from "node:crypto";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const store = new Map();
const lists = new Map();
const sets = new Map();
const realFetch = globalThis.fetch;

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("http://127.0.0.1")) return realFetch(url, options);
  const command = JSON.parse(options.body);
  const [op, key, a, b] = command;
  let result = null;
  if (op === "GET") result = store.has(key) ? store.get(key) : null;
  if (op === "SET") { if (command.includes("NX") && store.has(key)) { result = null; } else { store.set(key, a); result = "OK"; } }
  if (op === "DEL") { store.delete(key); result = 1; }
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
  if (op === "EVAL" && String(command[1]).includes("redis.call('GET'")) {
    result = store.get(command[3]) === command[4] ? (store.delete(command[3]), 1) : 0;
  }
  return { ok: true, status: 200, json: async () => ({ result }) };
};

process.env.AUTH_SECRET = "auth-secret-value";
process.env.KV_REST_API_URL = "https://kv.example";
process.env.KV_REST_API_TOKEN = "redis-secret-token";
process.env.ADMIN_EMAILS = "admin@example.com";
process.env.MENTOR_EMAILS = "mentor@example.com,cohost@example.com";

const users = {
  admin: { id: "usr-admin", email: "admin@example.com", name: "Admin", role: "admin", status: "active", tokenVersion: 1 },
  mentor: { id: "usr-mentor", email: "mentor@example.com", name: "Mentor", role: "mentor", status: "active", tokenVersion: 1 },
  cohost: { id: "usr-cohost", email: "cohost@example.com", name: "Cohost", role: "mentor", status: "active", tokenVersion: 1 },
  student: { id: "usr-student", email: "student@example.com", name: "Student", role: "member", status: "active", tokenVersion: 1 },
};
for (const u of Object.values(users)) {
  store.set(`nt:user:${u.email}`, JSON.stringify(u));
}

function cookieFor(user) {
  const jti = `jti-${user.id}`;
  store.set(`nt:session:${jti}`, JSON.stringify({
    userId: user.id, email: user.email, exp: Math.floor(Date.now() / 1000) + 600, tv: 1,
  }));
  const payload = {
    sub: user.id, email: user.email, role: user.role, jti, tv: 1,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return `nt_session=${encodeURIComponent(`v1.${body}.${sig}`)}`;
}

const { default: handler } = await import("../../api/meet-signaling.js");
const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", async () => {
    const fake = {
      status(code) { this.code = code; return this; },
      setHeader() {},
      json(body) { this.body = body; this.end(); },
      end() {
        res.statusCode = this.code || 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(this.body || {}));
      },
    };
    const url = new URL(req.url, "http://127.0.0.1");
    req.query = {
      action: url.searchParams.get("action"),
      code: url.searchParams.get("code"),
      peerId: url.searchParams.get("peerId"),
    };
    req.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    await handler(req, fake);
  });
});
await new Promise((resolve) => server.listen(0, resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function call(action, { method = "POST", user, body, query = "" } = {}) {
  const res = await realFetch(`${base}/api/meet-signaling?action=${action}${query}`, {
    method,
    headers: {
      origin: base,
      "content-type": "application/json",
      ...(user ? { cookie: cookieFor(user) } : {}),
    },
    ...(method === "POST" ? { body: JSON.stringify(body || {}) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: JSON.parse(text), text };
}

// --- Scenario 1: Demoted creator mentor loses host powers immediately ---
const created = await call("create-meeting", { user: users.mentor, body: { title: "Mentor Created" } });
assert(created.status === 201, created.text);
const code = created.json.meeting.code;
const createdSesId = created.json.session.id;
store.set(`nt:ws:rsv:${createdSesId}:usr-student`, JSON.stringify({ sessionId: createdSesId, userId: "usr-student" }));

const creatorJoin = await call("join", { user: users.mentor, body: { code } });
assert(creatorJoin.status === 200 && creatorJoin.json.role === "host", creatorJoin.text);
const creatorPeer = creatorJoin.json.peerId;

const studentJoin = await call("join", { user: users.student, body: { code } });
assert(studentJoin.status === 200 && studentJoin.json.role === "participant", studentJoin.text);
const studentPeer = studentJoin.json.peerId;

// Demote mentor (who created the meeting!).
process.env.MENTOR_EMAILS = "cohost@example.com";

for (const [control, extra] of [
  ["mute-all", {}],
  ["mute-request", { targetPeerId: studentPeer }],
  ["remove", { targetPeerId: studentPeer }],
  ["end", {}],
]) {
  const r = await call("host-control", {
    user: users.mentor,
    body: { code, peerId: creatorPeer, control, ...extra },
  });
  assert(r.status === 403, `Demoted creator ${control} returned ${r.status}`);
}

// Creator cannot cancel meeting they created after demotion.
const cancelDenied = await call("cancel-meeting", { user: users.mentor, query: `&code=${code}` });
assert(cancelDenied.status === 403, `Demoted creator cancel returned ${cancelDenied.status}`);

// Cached peer role in KV is downgraded to participant.
const storedPresence = JSON.parse(store.get(`nt:meet:presence:${code}`));
assert(JSON.parse(storedPresence[creatorPeer]).role === "participant", "Creator peer role stayed host");

// Rejoin without reservation denied; rejoin with reservation gets participant (never host).
const rejoinDenied = await call("join", { user: users.mentor, body: { code } });
assert(rejoinDenied.status === 403, `Demoted creator rejoin without rsv returned ${rejoinDenied.status}`);
store.set(`nt:ws:rsv:${createdSesId}:usr-mentor`, JSON.stringify({ sessionId: createdSesId, userId: "usr-mentor" }));
const rejoinOk = await call("join", { user: users.mentor, body: { code } });
assert(rejoinOk.status === 200 && rejoinOk.json.role === "participant", rejoinOk.text);

// Student received no mute/remove/end messages; meeting stayed active.
const sPoll = await call("poll", { method: "GET", user: users.student, query: `&code=${code}&peerId=${studentPeer}` });
assert(sPoll.status === 200, sPoll.text);
const types = sPoll.json.messages.map((m) => m.type);
assert(!types.includes("mute-request") && !types.includes("removed") && !types.includes("ended"), JSON.stringify(types));
assert(JSON.parse(store.get(`nt:meet:${code}`)).status !== "ended", "Meeting was ended by demoted creator");

// --- Scenario 2: Demoted non-creator + self/host removal guards ---
process.env.MENTOR_EMAILS = "mentor@example.com,cohost@example.com";
const nonCreatorCode = "xyz-abcd-efg";
store.set(`nt:meet:${nonCreatorCode}`, JSON.stringify({
  id: "meet-nc", code: nonCreatorCode, title: "Non-Creator", hostUserId: "usr-admin", status: "scheduled",
}));
store.set("nt:ws:sessions", JSON.stringify([
  { id: "ses-1", meetCode: code, status: "UPCOMING" },
  { id: "ses-2", meetCode: nonCreatorCode, status: "UPCOMING" },
]));
store.delete("nt:ws:sessions:migrated");
store.set("nt:ws:rsv:ses-2:usr-student", JSON.stringify({ sessionId: "ses-2", userId: "usr-student" }));

const m2 = await call("join", { user: users.mentor, body: { code: nonCreatorCode } });
const c2 = await call("join", { user: users.cohost, body: { code: nonCreatorCode } });
const s2 = await call("join", { user: users.student, body: { code: nonCreatorCode } });
assert(m2.json.role === "host" && c2.json.role === "host" && s2.json.role === "participant", "roles mismatch");

// Self-remove, missing target, and host-on-host removal rejected for active host.
assert((await call("host-control", {
  user: users.mentor, body: { code: nonCreatorCode, peerId: m2.json.peerId, control: "remove", targetPeerId: m2.json.peerId },
})).status === 422, "self-remove should be 422");
assert((await call("host-control", {
  user: users.mentor, body: { code: nonCreatorCode, peerId: m2.json.peerId, control: "remove", targetPeerId: "missing" },
})).status === 404, "missing target should be 404");
assert((await call("host-control", {
  user: users.mentor, body: { code: nonCreatorCode, peerId: m2.json.peerId, control: "remove", targetPeerId: c2.json.peerId },
})).status === 403, "host-on-host remove should be 403");

// Demote non-creator mentor -> loses host control immediately.
process.env.MENTOR_EMAILS = "cohost@example.com";
for (const [control, extra] of [
  ["mute-all", {}],
  ["mute-request", { targetPeerId: s2.json.peerId }],
  ["remove", { targetPeerId: s2.json.peerId }],
  ["end", {}],
]) {
  const r = await call("host-control", {
    user: users.mentor, body: { code: nonCreatorCode, peerId: m2.json.peerId, control, ...extra },
  });
  assert(r.status === 403, `Demoted non-creator ${control} returned ${r.status}`);
}

// Active cohost can still remove student and end meeting.
assert((await call("host-control", {
  user: users.cohost, body: { code: nonCreatorCode, peerId: c2.json.peerId, control: "remove", targetPeerId: s2.json.peerId },
})).status === 200, "Active cohost remove failed");
assert((await call("host-control", {
  user: users.cohost, body: { code: nonCreatorCode, peerId: c2.json.peerId, control: "end" },
})).status === 200, "Active cohost end failed");

// Active admin can cancel original meeting.
assert((await call("cancel-meeting", { user: users.admin, query: `&code=${code}` })).status === 200, "Admin cancel failed");

server.close();
console.log("meet host demotion tests passed");
