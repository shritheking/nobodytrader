// Phase P1 regression tests: legacy pbkdf2_sha256 login + bcrypt rehash,
// skip redundant user SET on steady login, concurrent signup SET NX, concurrent login,
// and batched MGET in sessions.

import { pbkdf2Sync, randomBytes } from "node:crypto";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

process.env.KV_REST_API_URL = "https://kv.example";
process.env.KV_REST_API_TOKEN = "kv-test-token";
process.env.AUTH_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
process.env.ALLOWED_ORIGINS = "https://app.example.com";

const kvStore = new Map();
const kvOps = [];

globalThis.fetch = async (url, options = {}) => {
  if (!String(url).startsWith("https://kv.example")) {
    throw new Error(`Unexpected external fetch: ${url}`);
  }
  const cmd = JSON.parse(options.body);
  const op = cmd[0];
  kvOps.push(op);

  if (op === "GET") {
    return { ok: true, status: 200, json: async () => ({ result: kvStore.has(cmd[1]) ? kvStore.get(cmd[1]) : null }) };
  }
  if (op === "MGET") {
    const result = cmd.slice(1).map((k) => (kvStore.has(k) ? kvStore.get(k) : null));
    return { ok: true, status: 200, json: async () => ({ result }) };
  }
  if (op === "SET") {
    const [, key, val, ...flags] = cmd;
    if (flags.includes("NX") && kvStore.has(key)) {
      return { ok: true, status: 200, json: async () => ({ result: null }) };
    }
    kvStore.set(key, val);
    return { ok: true, status: 200, json: async () => ({ result: "OK" }) };
  }
  if (op === "INCR") {
    const key = cmd[1];
    const next = Number(kvStore.get(key) || 0) + 1;
    kvStore.set(key, String(next));
    return { ok: true, status: 200, json: async () => ({ result: next }) };
  }
  if (op === "EXPIRE") {
    return { ok: true, status: 200, json: async () => ({ result: 1 }) };
  }
  if (op === "DEL") {
    const deleted = kvStore.delete(cmd[1]) ? 1 : 0;
    return { ok: true, status: 200, json: async () => ({ result: deleted }) };
  }
  return { ok: true, status: 200, json: async () => ({ result: null }) };
};

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    getHeader(k) {
      return headers[k.toLowerCase()];
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
    end(b) {
      this.body = b;
      return this;
    },
  };
}

const { default: authHandler } = await import("../../api/auth.js");
const { default: sessionsHandler } = await import("../../api/sessions.js");

const originHeaders = {
  origin: "https://app.example.com",
  "x-forwarded-for": "203.0.113.10",
};

// 1. Legacy pbkdf2_sha256 login + automatic bcrypt rehash
const legacyEmail = "legacy.trader@example.com";
const legacyPassword = "LegacyPassword#2026";
const salt = randomBytes(16);
const digest = pbkdf2Sync(legacyPassword, salt, 10000, 32, "sha256");
const legacyHash = `pbkdf2_sha256$10000$${salt.toString("base64url")}$${digest.toString("base64url")}`;

kvStore.set(
  `nt:user:${legacyEmail}`,
  JSON.stringify({
    id: "usr-legacy-1",
    email: legacyEmail,
    name: "Legacy Trader",
    role: "student",
    status: "active",
    tokenVersion: 1,
    emailVerified: true,
    passwordHash: legacyHash,
  }),
);

const legRes = makeRes();
await authHandler(
  {
    method: "POST",
    query: { action: "login" },
    headers: originHeaders,
    body: { email: legacyEmail, password: legacyPassword },
  },
  legRes,
);
assert(legRes.statusCode === 200 && legRes.body?.ok === true, `Legacy login failed: ${JSON.stringify(legRes.body)}`);
const rehashedUser = JSON.parse(kvStore.get(`nt:user:${legacyEmail}`));
assert(
  typeof rehashedUser.passwordHash === "string" && rehashedUser.passwordHash.startsWith("$2"),
  "Legacy pbkdf2_sha256 password was not rehashed to bcrypt on login",
);

// 2. Subsequent steady login must NOT write nt:user:<email>
const userSetsBefore = kvOps.filter((o) => o === "SET").length;
const steadyRes = makeRes();
await authHandler(
  {
    method: "POST",
    query: { action: "login" },
    headers: originHeaders,
    body: { email: legacyEmail, password: legacyPassword },
  },
  steadyRes,
);
assert(steadyRes.statusCode === 200 && steadyRes.body?.ok === true, "Steady login failed");
// Only session SET (1 SET) should occur, not user record SET
const setsAfter = kvOps.filter((o) => o === "SET").length;
assert(setsAfter - userSetsBefore === 1, `Expected 1 SET (session only) on steady login, got ${setsAfter - userSetsBefore}`);

// 3. Concurrent signup duplicate protection via SET NX
const raceEmail = "race.signup@example.com";
const [s1, s2] = await Promise.all([
  (async () => {
    const r = makeRes();
    await authHandler(
      {
        method: "POST",
        query: { action: "signup" },
        headers: { ...originHeaders, "x-forwarded-for": "203.0.113.11" },
        body: { name: "Race One", email: raceEmail, password: "StrongPassword#1" },
      },
      r,
    );
    return r;
  })(),
  (async () => {
    const r = makeRes();
    await authHandler(
      {
        method: "POST",
        query: { action: "signup" },
        headers: { ...originHeaders, "x-forwarded-for": "203.0.113.12" },
        body: { name: "Race Two", email: raceEmail, password: "StrongPassword#1" },
      },
      r,
    );
    return r;
  })(),
]);
const statuses = [s1.statusCode, s2.statusCode].sort();
assert(statuses[0] === 201 && statuses[1] === 409, `Concurrent signup expected [201, 409], got ${JSON.stringify(statuses)}`);

// 4. Concurrent logins for the same user both succeed
const [l1, l2] = await Promise.all([
  (async () => {
    const r = makeRes();
    await authHandler(
      {
        method: "POST",
        query: { action: "login" },
        headers: { ...originHeaders, "x-forwarded-for": "203.0.113.13" },
        body: { email: legacyEmail, password: legacyPassword },
      },
      r,
    );
    return r;
  })(),
  (async () => {
    const r = makeRes();
    await authHandler(
      {
        method: "POST",
        query: { action: "login" },
        headers: { ...originHeaders, "x-forwarded-for": "203.0.113.14" },
        body: { email: legacyEmail, password: legacyPassword },
      },
      r,
    );
    return r;
  })(),
]);
assert(l1.statusCode === 200 && l2.statusCode === 200, `Concurrent logins failed: ${l1.statusCode}, ${l2.statusCode}`);
assert(Boolean(l1.headers["set-cookie"]) && Boolean(l2.headers["set-cookie"]), "Missing Set-Cookie on concurrent login");

// 5. Batched MGET in sessions (classroom list)
kvOps.length = 0;
const mktRes = makeRes();
await sessionsHandler(
  { method: "GET", query: { kind: "classroom" }, headers: originHeaders },
  mktRes,
);
assert(mktRes.statusCode === 200 && Array.isArray(mktRes.body?.sessions), "sessions kind=classroom failed");
assert(kvOps.includes("MGET"), `Expected sessionsWithSeats to batch via MGET, ops=${JSON.stringify(kvOps)} body=${JSON.stringify(mktRes.body)}`);

console.log("p1 auth and perf tests passed");
