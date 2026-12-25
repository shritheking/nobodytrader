// Vercel handler checks for meeting-code privacy, signaling auth, and cookie logout.

import { createServer } from "node:http";
import { createHmac } from "node:crypto";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const store = new Map();
const realFetch = globalThis.fetch;

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("http://127.0.0.1")) return realFetch(url, options);
  const command = JSON.parse(options.body);
  const [op, key, a, b] = command;
  let result = null;
  if (op === "GET") result = store.has(key) ? store.get(key) : null;
  if (op === "SET") {
    if (command.includes("NX") && store.has(key)) { result = null; }
    else { store.set(key, a); result = "OK"; }
  }
  if (op === "DEL") {
    store.delete(key);
    result = 1;
  }
  if (op === "INCR") {
    const next = Number(store.get(key) || 0) + 1;
    store.set(key, String(next));
    result = next;
  }
  if (op === "EXPIRE") result = 1;
  if (op === "SADD") {
    const set = new Set(JSON.parse(store.get(key) || "[]"));
    set.add(a);
    store.set(key, JSON.stringify([...set]));
    result = 1;
  }
  if (op === "SMEMBERS") result = JSON.parse(store.get(key) || "[]");
  if (op === "HSET") {
    const hash = JSON.parse(store.get(key) || "{}");
    hash[a] = b;
    store.set(key, JSON.stringify(hash));
    result = 1;
  }
  if (op === "HGET") result = JSON.parse(store.get(key) || "{}")[a] || null;
  if (op === "HGETALL") {
    const hash = JSON.parse(store.get(key) || "{}");
    result = Object.entries(hash).flat();
  }
  if (op === "HDEL") result = 1;
  if (op === "EVAL") {
    if (String(command[1]).includes("redis.call('GET'")) {
      result = store.get(command[3]) === command[4] ? (store.delete(command[3]), 1) : 0;
    } else result = [1, "ok"];
  }
  return { ok: true, status: 200, json: async () => ({ result }) };
};

process.env.AUTH_SECRET = "auth-secret-value";
process.env.KV_REST_API_URL = "https://kv.example";
process.env.KV_REST_API_TOKEN = "redis-secret-token";
process.env.MENTOR_EMAILS = "mentor@example.com";

const sessions = [
  { id: "ses-mon", day: "Mon", title: "London Open Breakdown", timeLabel: "07:30 UTC", instructor: "Mr Nobody", status: "UPCOMING", seatLimit: 20, meetCode: "abc-defg-hij" },
];
store.set("nt:ws:sessions", JSON.stringify(sessions));
store.set("nt:ws:seeded", "yes");
store.set("nt:ws:seed_version", "html-v7");
store.set("nt:meet:abc-defg-hij", JSON.stringify({
  id: "meet-ses-mon", code: "abc-defg-hij", title: "London Open Breakdown",
  hostUserId: "", status: "scheduled", joinPath: "/sessions?meet=abc-defg-hij",
}));
store.set("nt:meet:index", JSON.stringify(["abc-defg-hij"]));

function putUser(user) {
  store.set(`nt:user:${user.email}`, JSON.stringify(user));
}

function cookieFor(user) {
  const jti = `jti-${user.id}`;
  store.set(`nt:session:${jti}`, JSON.stringify({ userId: user.id, email: user.email, exp: Math.floor(Date.now() / 1000) + 600, tv: 1 }));
  const payload = {
    sub: user.id, email: user.email, role: user.role, jti, tv: 1,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return `nt_session=${encodeURIComponent(`v1.${body}.${signature}`)}`;
}

const student = { id: "usr-student", email: "student@example.com", name: "Student", role: "member", status: "active", tokenVersion: 1, passwordHash: "x" };
const reserved = { id: "usr-seat", email: "seat@example.com", name: "Seat", role: "member", status: "active", tokenVersion: 1, passwordHash: "x" };
const mentor = { id: "usr-mentor", email: "mentor@example.com", name: "Mentor", role: "mentor", status: "active", tokenVersion: 1, passwordHash: "x" };
putUser(student);
putUser(reserved);
putUser(mentor);
store.set("nt:ws:rsv:ses-mon:usr-seat", JSON.stringify({ sessionId: "ses-mon", userId: "usr-seat", status: "active" }));

const { default: sessionsHandler } = await import("../../api/sessions.js");
const { default: meetHandler } = await import("../../api/meet-signaling.js");
const { default: authHandler } = await import("../../api/auth.js");

function serve(handler, queryFor) {
  return createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      let setCookie = "";
      const fake = {
        req,
        status(code) { this.code = code; return this; },
        setHeader(name, value) { if (String(name).toLowerCase() === "set-cookie") setCookie = value; },
        json(body) { this.body = body; this.end(); },
        end() {
          res.statusCode = this.code || 200;
          if (setCookie) res.setHeader("set-cookie", setCookie);
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(this.body || {}));
        },
      };
      req.query = queryFor(req);
      req.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      await handler(req, fake);
    });
  });
}

async function call(server, path, options = {}) {
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await realFetch(`${origin}${path}`, {
    ...options,
    headers: { origin, ...(options.headers || {}) },
  });
  const text = await response.text();
  return { status: response.status, text, json: text ? JSON.parse(text) : {}, cookie: response.headers.get("set-cookie") || "" };
}

const sessionsServer = serve(sessionsHandler, (req) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/api/sessions") return { kind: "list" };
  return { kind: "one", id: "ses-mon" };
});
const meetServer = serve(meetHandler, (req) => {
  const url = new URL(req.url, "http://127.0.0.1");
  return { action: url.searchParams.get("action"), code: url.searchParams.get("code") };
});
const authServer = serve(authHandler, (req) => ({ action: new URL(req.url, "http://127.0.0.1").searchParams.get("action") }));
await new Promise((resolve) => sessionsServer.listen(0, resolve));
await new Promise((resolve) => meetServer.listen(0, resolve));
await new Promise((resolve) => authServer.listen(0, resolve));

const publicList = await call(sessionsServer, "/api/sessions");
assert(publicList.status === 200, publicList.text);
assert(!publicList.text.includes("abc-defg-hij"), "public session list leaked meet code");
const publicOne = await call(sessionsServer, "/api/sessions/ses-mon");
assert(!publicOne.text.includes("abc-defg-hij"), "public session detail leaked meet code");
const publicMeetings = await call(meetServer, "/api/meet-signaling?action=list-meetings");
assert(publicMeetings.status === 200, publicMeetings.text);
assert(!publicMeetings.text.includes("abc-defg-hij"), "list-meetings leaked meet code");

const unauthJoin = await call(meetServer, "/api/meet-signaling?action=join", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: "abc-defg-hij", peerId: "p1", name: "Guest" }),
});
assert(unauthJoin.status === 401, `unauth join ${unauthJoin.status}`);

const studentJoin = await call(meetServer, "/api/meet-signaling?action=join", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: cookieFor(student) },
  body: JSON.stringify({ code: "abc-defg-hij", peerId: "p2", name: "Student" }),
});
assert(studentJoin.status === 403, `student join ${studentJoin.status} ${studentJoin.text}`);

const reservedList = await call(sessionsServer, "/api/sessions", { headers: { cookie: cookieFor(reserved) } });
assert(reservedList.text.includes("abc-defg-hij"), "reserved student did not receive meet code");
const reservedJoin = await call(meetServer, "/api/meet-signaling?action=join", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: cookieFor(reserved) },
  body: JSON.stringify({ code: "abc-defg-hij", peerId: "p3", name: "Seat" }),
});
assert(reservedJoin.status === 200, reservedJoin.text);

const mentorList = await call(sessionsServer, "/api/sessions/ses-mon", { headers: { cookie: cookieFor(mentor) } });
assert(mentorList.json.session?.meetCode === "abc-defg-hij", mentorList.text);
const mentorJoin = await call(meetServer, "/api/meet-signaling?action=join", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: cookieFor(mentor) },
  body: JSON.stringify({ code: "abc-defg-hij", peerId: "p4", name: "Mentor" }),
});
assert(mentorJoin.status === 200, mentorJoin.text);

store.set("nt:user:login@example.com", JSON.stringify({
  id: "usr-login", email: "login@example.com", name: "Login User", role: "member",
  status: "active", tokenVersion: 1,
  passwordHash: "$2a$12$abcdefghijklmnopqrstuuJ8K5vK5vK5vK5vK5vK5vK5vK5vK5vK5e",
}));
const logout = await call(authServer, "/api/auth?action=logout", {
  method: "POST",
  headers: { "x-forwarded-proto": "https" },
});
assert(logout.cookie.includes("Max-Age=0"), logout.cookie);
assert(logout.cookie.includes("HttpOnly"), logout.cookie);
assert(logout.cookie.includes("SameSite=Lax"), logout.cookie);
assert(logout.cookie.includes("Path=/"), logout.cookie);
assert(logout.cookie.includes("Secure"), logout.cookie);

sessionsServer.close();
meetServer.close();
authServer.close();
console.log("meet access security tests passed");
