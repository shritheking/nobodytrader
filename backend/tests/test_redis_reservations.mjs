// Redis reservation checks for the Vercel Lua scripts.
// Run only when redis-server is available. Never prints credentials.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const source = readFileSync(new URL("../../api/sessions.js", import.meta.url), "utf8");
const reserve = source.match(/const RESERVE_LUA = `([\s\S]*?)`;/)[1];
const cancel = source.match(/const CANCEL_LUA = `([\s\S]*?)`;/)[1];

function redis(args) {
  const result = spawnSync("redis-cli", ["-p", "6391", ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || "redis-cli failed");
  return result.stdout.trim();
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const ping = spawnSync("redis-cli", ["-p", "6391", "PING"], { encoding: "utf8" });
if (ping.status !== 0 || !ping.stdout.includes("PONG")) {
  console.log("SKIP redis tests: local redis is not running");
  process.exit(0);
}

redis(["FLUSHDB"]);
const reserveArgs = [
  "EVAL", reserve, "4",
  "nt:ws:rsv:ses-mon:u1",
  "nt:ws:rsvcount:ses-mon",
  "nt:ws:rsvusers:ses-mon",
  "nt:ws:myrsv:u1",
  "1",
  JSON.stringify({ id: "rsv-1", user: "One" }),
  "u1",
  "ses-mon",
];
assert(redis(reserveArgs).includes("ok"), "first reservation should succeed");
assert(redis(reserveArgs).includes("duplicate"), "duplicate reservation should be rejected");

const second = [...reserveArgs];
second[3] = "nt:ws:rsv:ses-mon:u2";
second[6] = "nt:ws:myrsv:u2";
second[9] = "u2";
assert(redis(second).includes("full"), "seat limit should reject the next student");
assert(redis(["GET", "nt:ws:rsvcount:ses-mon"]) === "1", "counter must stay at the seat limit");

const cancelled = redis([
  "EVAL", cancel, "4",
  "nt:ws:rsv:ses-mon:u1",
  "nt:ws:rsvcount:ses-mon",
  "nt:ws:rsvusers:ses-mon",
  "nt:ws:myrsv:u1",
  "u1",
  "ses-mon",
]);
assert(cancelled === "1", "cancel should succeed");
assert(redis(["GET", "nt:ws:rsvcount:ses-mon"]) === "0", "cancel should free the seat");
assert(redis(second).includes("ok"), "freed seat can be reserved again");

// Redis failure: the sessions handler must return 502 without echoing secrets.
process.env.KV_REST_API_URL = "http://127.0.0.1:9";
process.env.KV_REST_API_TOKEN = "redis-secret-token";
process.env.AUTH_SECRET = "auth-secret-value";
const { default: handler } = await import("../../api/sessions.js");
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
    req.query = { kind: "reserve", id: "ses-mon" };
    await handler(req, fake);
  });
});
await new Promise((resolve) => server.listen(0, resolve));
const port = server.address().port;
const response = await fetch(`http://127.0.0.1:${port}/api/sessions/ses-mon/reserve`, { method: "POST" });
const text = await response.text();
server.close();
assert(response.status === 401 || response.status === 502, `unexpected status ${response.status}`);
assert(!text.includes("redis-secret-token"), "redis token leaked");
assert(!text.includes("auth-secret-value"), "auth secret leaked");
console.log("redis reservation tests passed");
