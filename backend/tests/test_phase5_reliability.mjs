// Phase 5 reliability: TTL refresh, role demotion, meeting codes, atomic reset,
// IP rate limits, body limits, and session create validation.

import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const store = new Map();
const expires = [];
const realFetch = globalThis.fetch;

function hashOf(key) {
  return JSON.parse(store.get(key) || "{}");
}

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("http://127.0.0.1")) return realFetch(url, options);
  const command = JSON.parse(options.body);
  const [op, key, a, b] = command;
  let result = null;
  if (op === "GET") result = store.has(key) ? store.get(key) : null;
  if (op === "SET") { if (command.includes("NX") && store.has(key)) { result = null; } else { store.set(key, a); result = "OK"; } }
  if (op === "DEL") { store.delete(key); result = 1; }
  if (op === "GETDEL") {
    result = store.has(key) ? store.get(key) : null;
    store.delete(key);
  }
  if (op === "INCR") {
    const next = Number(store.get(key) || 0) + 1;
    store.set(key, String(next));
    result = next;
  }
  if (op === "EXPIRE") {
    expires.push({ key, ttl: Number(a) });
    result = 1;
  }
  if (op === "EVAL" && String(command[1]).includes("redis.call('GET'")) {
    result = store.get(command[3]) === command[4] ? (store.delete(command[3]), 1) : 0;
  }
  if (op === "SADD") {
    const set = new Set(JSON.parse(store.get(key) || "[]"));
    set.add(a);
    store.set(key, JSON.stringify([...set]));
    result = 1;
  }
  if (op === "SMEMBERS") result = JSON.parse(store.get(key) || "[]");
  if (op === "HSET") {
    const hash = hashOf(key);
    hash[a] = b;
    store.set(key, JSON.stringify(hash));
    result = 1;
  }
  if (op === "HGET") result = hashOf(key)[a] || null;
  if (op === "HDEL") {
    const hash = hashOf(key);
    delete hash[a];
    store.set(key, JSON.stringify(hash));
    result = 1;
  }
  if (op === "HGETALL") result = Object.entries(hashOf(key)).flat();
  if (op === "LPUSH" || op === "RPOP") result = null;
  if (op === "EVAL") {
    const resetKey = command[3];
    const tokenHash = command[4];
    const now = Number(command[5]);
    const raw = store.get(resetKey);
    if (!raw) result = null;
    else {
      const data = JSON.parse(raw);
      if (data.tokenHash !== tokenHash || Number(data.exp) <= now) result = null;
      else {
        store.delete(resetKey);
        result = raw;
      }
    }
  }
  return { ok: true, status: 200, json: async () => ({ result }) };
};

process.env.AUTH_SECRET = "phase5-secret";
process.env.KV_REST_API_URL = "https://kv.example";
process.env.KV_REST_API_TOKEN = "redis-secret-token";
process.env.ADMIN_EMAILS = "boss@example.com";
process.env.MENTOR_EMAILS = "mentor@example.com";
process.env.AUTH_RATE_LIMIT = "20";
process.env.AUTH_IP_RATE_LIMIT = "3";
process.env.APP_ENV = "development";

const workspaceSource = readFileSync(new URL("../../api/_workspace.js", import.meta.url), "utf8");
const meetSource = readFileSync(new URL("../../api/meet-signaling.js", import.meta.url), "utf8");
assert(workspaceSource.includes("randomInt(letters.length)"), "workspace meeting codes are not cryptographic");
assert(meetSource.includes("randomInt(letters.length)"), "meet meeting codes are not cryptographic");
assert(!/meetingCode\(\)[\s\S]{0,180}Math\.random/.test(workspaceSource), "workspace meetingCode still uses Math.random");
assert(!/function meetingCode\(\)[\s\S]{0,220}Math\.random/.test(meetSource), "meet meetingCode still uses Math.random");
assert(!meetSource.includes("function authPayload"), "dead authPayload remains in meet-signaling");

const { meetingCode, currentUser, roleForEmail } = await import("../../api/_workspace.js");
const codes = new Set();
for (let i = 0; i < 40; i += 1) {
  const code = meetingCode();
  assert(/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(code), `bad meeting code ${code}`);
  codes.add(code);
}
assert(codes.size > 30, "meeting codes were not random enough");
assert(roleForEmail("mentor@example.com") === "mentor", "mentor role lookup failed");

store.set("nt:ws:sessions", JSON.stringify([
  { id: "ses-mon", day: "Mon", title: "London Open Breakdown", timeLabel: "07:30 UTC", instructor: "Mr Nobody", status: "UPCOMING", seatLimit: 20, meetCode: "abc-defg-hij" },
]));
store.set("nt:ws:seeded", "yes");
store.set("nt:ws:seed_version", "html-v7");
store.set("nt:meet:abc-defg-hij", JSON.stringify({
  id: "meet-ses-mon", code: "abc-defg-hij", title: "London Open Breakdown",
  hostUserId: "", status: "scheduled",
}));

function putUser(user) {
  store.set(`nt:user:${user.email}`, JSON.stringify(user));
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
  const signature = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return `nt_session=${encodeURIComponent(`v1.${body}.${signature}`)}`;
}

const mentor = { id: "usr-mentor", email: "mentor@example.com", name: "Mentor", role: "mentor", status: "active", tokenVersion: 1, passwordHash: "x" };
const admin = { id: "usr-admin", email: "boss@example.com", name: "Boss", role: "admin", status: "active", tokenVersion: 1, passwordHash: "x" };
putUser(mentor);
putUser(admin);

const { default: sessionsHandler } = await import("../../api/sessions.js");
const { default: meetHandler } = await import("../../api/meet-signaling.js");
const { default: authHandler } = await import("../../api/auth.js");

function serve(handler) {
  return createServer((req, res) => {
    const fake = {
      req,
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
    req.query = Object.fromEntries(url.searchParams.entries());
    handler(req, fake);
  });
}

async function call(server, path, options = {}) {
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await realFetch(`${origin}${path}`, {
    ...options,
    headers: { origin, ...(options.headers || {}) },
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: response.status, json, text };
}

const sessionsServer = serve(sessionsHandler);
const meetServer = serve(meetHandler);
const authServer = serve(authHandler);
await new Promise((resolve) => sessionsServer.listen(0, resolve));
await new Promise((resolve) => meetServer.listen(0, resolve));
await new Promise((resolve) => authServer.listen(0, resolve));

const mentorCookie = cookieFor(mentor);
const listed = await call(sessionsServer, "/api/sessions", { headers: { cookie: mentorCookie } });
assert(listed.status === 200 && listed.json.sessions[0].meetCode === "abc-defg-hij", "mentor should see meet code");

const demoted = await currentUser({ headers: { cookie: mentorCookie } });
assert(demoted.role === "mentor", "mentor role missing before demotion");
process.env.MENTOR_EMAILS = "";
const after = await currentUser({ headers: { cookie: mentorCookie } });
assert(after.role === "member", `demotion not applied: ${after.role}`);
const listedAfter = await call(sessionsServer, "/api/sessions", { headers: { cookie: mentorCookie } });
assert(!listedAfter.json.sessions[0].meetCode, "demoted mentor still received meetCode");
const joinAfter = await call(meetServer, "/api/meet-signaling?action=join", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: mentorCookie },
  body: JSON.stringify({ code: "abc-defg-hij" }),
});
assert(joinAfter.status === 403, `demoted mentor join status ${joinAfter.status}`);

process.env.MENTOR_EMAILS = "mentor@example.com";
putUser(mentor);
const join = await call(meetServer, "/api/meet-signaling?action=join", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: mentorCookie },
  body: JSON.stringify({ code: "abc-defg-hij" }),
});
assert(join.status === 200 && join.json.peerId, join.text);
expires.length = 0;
const polled = await call(meetServer, "/api/meet-signaling?action=poll", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: mentorCookie },
  body: JSON.stringify({ code: "abc-defg-hij", peerId: join.json.peerId }),
});
assert(polled.status === 200, polled.text);
assert(expires.some((row) => row.key === "nt:meet:presence:abc-defg-hij" && row.ttl === 3600), "poll did not refresh presence TTL");
assert(expires.some((row) => row.key === "nt:meet:abc-defg-hij" && row.ttl === 3600), "poll did not refresh meeting heartbeat TTL");
expires.length = 0;
const presence = await call(meetServer, "/api/meet-signaling?action=presence", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: mentorCookie },
  body: JSON.stringify({ code: "abc-defg-hij", peerId: join.json.peerId, mic: true }),
});
assert(presence.status === 200, presence.text);
assert(expires.some((row) => row.key === "nt:meet:presence:abc-defg-hij" && row.ttl === 3600), "presence did not refresh presence TTL");

const oversized = await call(authServer, "/api/auth?action=login", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "a@example.com", password: "x".repeat(70_000) }),
});
assert(oversized.status === 413 && oversized.json.error === "payload_too_large", `oversized status ${oversized.status} ${oversized.text}`);
const malformed = await call(meetServer, "/api/meet-signaling?action=join", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: mentorCookie },
  body: "{not-json",
});
assert(malformed.status === 400 && malformed.json.error === "invalid_json", `malformed status ${malformed.status} ${malformed.text}`);

const adminCookie = cookieFor(admin);
const created = await call(sessionsServer, "/api/sessions", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: adminCookie },
  body: JSON.stringify({
    title: "T".repeat(250),
    day: "Wednesday-long",
    timeLabel: "L".repeat(80),
    description: "D".repeat(2500),
    seatLimit: 900,
  }),
});
assert(created.status === 201, created.text);
assert(created.json.session.seatLimit === 500, `seatLimit ${created.json.session.seatLimit}`);
assert(created.json.session.title.length === 200, "title cap missing");
assert(created.json.session.day.length === 12, "day cap missing");
assert(created.json.session.timeLabel.length === 40, "timeLabel cap missing");
assert(created.json.session.description.length === 2000, "description cap missing");

const signup = await call(authServer, "/api/auth?action=signup", {
  method: "POST",
  headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
  body: JSON.stringify({ email: "reset-user@example.com", name: "Reset User", password: "password123" }),
});
assert(signup.status === 201, signup.text);
const forgot = await call(authServer, "/api/auth?action=forgot-password", {
  method: "POST",
  headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
  body: JSON.stringify({ email: "reset-user@example.com" }),
});
assert(forgot.status === 200, forgot.text);
const resetRaw = store.get("nt:reset:reset-user@example.com");
assert(resetRaw, "reset record missing");
// The raw token is not stored. Recreate a known token for the atomic consume test.
const { createHash, randomBytes } = await import("node:crypto");
const token = randomBytes(16).toString("base64url");
store.set("nt:reset:reset-user@example.com", JSON.stringify({
  tokenHash: createHash("sha256").update(token).digest("hex"),
  exp: Math.floor(Date.now() / 1000) + 600,
}));
const resetBody = JSON.stringify({ email: "reset-user@example.com", token, new_password: "newpassword456" });
const [firstReset, secondReset] = await Promise.all([
  call(authServer, "/api/auth?action=reset-password", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10" },
    body: resetBody,
  }),
  call(authServer, "/api/auth?action=reset-password", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10" },
    body: resetBody,
  }),
]);
const resetStatuses = [firstReset.status, secondReset.status].sort();
assert(resetStatuses[0] === 200 && resetStatuses[1] === 400, `reset replay statuses ${resetStatuses}`);
assert(!store.get("nt:reset:reset-user@example.com"), "reset key survived consumption");

let limited = null;
for (let i = 0; i < 4; i += 1) {
  limited = await call(authServer, "/api/auth?action=signup", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.20" },
    body: JSON.stringify({ email: `spray${i}@example.com`, name: "Spray User", password: "password123" }),
  });
}
assert(limited.status === 429, `IP rate limit status ${limited.status}`);

sessionsServer.close();
meetServer.close();
authServer.close();
console.log("phase 5 reliability tests passed");
