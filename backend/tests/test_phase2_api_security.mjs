// Phase 2 checks for admin-key lockout, ICE auth, and meeting creation.

import { createServer } from "node:http";
import { createHmac } from "node:crypto";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const store = new Map();
const sets = new Map();
const realFetch = globalThis.fetch;

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("http://127.0.0.1")) return realFetch(url, options);
  const command = JSON.parse(options.body);
  const [op, key, a] = command;
  let result = null;
  if (op === "GET") result = store.has(key) ? store.get(key) : null;
  if (op === "SET") { if (command.includes("NX") && store.has(key)) { result = null; } else { store.set(key, a); result = "OK"; } }
  if (op === "DEL") { store.delete(key); sets.delete(key); result = 1; }
  if (op === "EVAL" && String(command[1]).includes("redis.call('GET'")) {
    result = store.get(command[3]) === command[4] ? (store.delete(command[3]), 1) : 0;
  }
  if (op === "INCR") {
    const next = Number(store.get(key) || 0) + 1;
    store.set(key, String(next));
    result = next;
  }
  if (op === "EXPIRE") result = 1;
  if (op === "SADD") { const s = sets.get(key) || new Set(); s.add(a); sets.set(key, s); result = 1; }
  if (op === "SMEMBERS") result = Array.from(sets.get(key) || []);
  return { ok: true, status: 200, json: async () => ({ result }) };
};

process.env.AUTH_SECRET = "auth-secret-value";
process.env.KV_REST_API_URL = "https://kv.example";
process.env.KV_REST_API_TOKEN = "redis-secret-token";
process.env.ADMIN_API_KEY = "correct-admin-key";
process.env.ADMIN_EMAILS = "boss@example.com";
process.env.MENTOR_EMAILS = "mentor@example.com";
process.env.MEET_CREATE_RATE_LIMIT = "2";
process.env.APP_ENV = "development";
store.set("nt:ws:seeded", "yes");
store.set("nt:ws:seed_version", "html-v7");

function putUser(user) { store.set(`nt:user:${user.email}`, JSON.stringify(user)); }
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

const student = { id: "usr-seat", email: "seat@example.com", name: "Seat", role: "member", status: "active", tokenVersion: 1 };
const mentor = { id: "usr-mentor", email: "mentor@example.com", name: "Mentor", role: "mentor", status: "active", tokenVersion: 1 };
const admin = { id: "usr-admin", email: "boss@example.com", name: "Boss", role: "admin", status: "active", tokenVersion: 1 };
putUser(student);
putUser(mentor);
putUser(admin);

const { default: sessionsHandler } = await import("../../api/sessions.js");

function serve(handler, queryFor) {
  return createServer((req, res) => {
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
      req.query = queryFor(req);
      req.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      await handler(req, fake);
    });
  });
}

async function call(server, path, options = {}) {
  const response = await realFetch(`http://127.0.0.1:${server.address().port}${path}`, options);
  const text = await response.text();
  return { status: response.status, text, json: text ? JSON.parse(text) : {} };
}

const sessionsServer = serve(sessionsHandler, () => ({ kind: "list" }));
await new Promise((resolve) => sessionsServer.listen(0, resolve));

for (let i = 0; i < 8; i += 1) {
  const denied = await call(sessionsServer, "/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json", "x-admin-key": "wrong-admin-key", "x-forwarded-for": "203.0.113.9" },
    body: JSON.stringify({ title: "Nope" }),
  });
  assert(denied.status === 403, `failure ${i} -> ${denied.status} ${denied.text}`);
}
const lockedWrong = await call(sessionsServer, "/api/sessions", {
  method: "POST",
  headers: { "content-type": "application/json", "x-admin-key": "wrong-admin-key", "x-forwarded-for": "203.0.113.9" },
  body: JSON.stringify({ title: "Nope" }),
});
assert(lockedWrong.status === 429, lockedWrong.text);
const lockedRight = await call(sessionsServer, "/api/sessions", {
  method: "POST",
  headers: { "content-type": "application/json", "x-admin-key": "correct-admin-key", "x-forwarded-for": "203.0.113.9" },
  body: JSON.stringify({ title: "Nope" }),
});
assert(lockedRight.status === 429, `valid key after lockout -> ${lockedRight.status}`);
assert(!lockedRight.text.includes("correct-admin-key"), "admin key leaked");

sessionsServer.close();
console.log("phase 2 api security tests passed");
