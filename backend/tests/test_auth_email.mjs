// Mocked Resend dispatch for the Vercel auth handler. No live email is sent.

import { createServer } from "node:http";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const store = new Map();
const sent = [];
let resendMode = "ok";
const realFetch = globalThis.fetch;

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("http://127.0.0.1")) return realFetch(url, options);
  if (target === "https://api.resend.com/emails") {
    sent.push({
      auth: options.headers?.Authorization || "",
      body: JSON.parse(options.body),
    });
    if (resendMode === "fail") throw new Error("resend down re_test_secret_key");
    return { ok: true, status: 200, json: async () => ({ id: "email_1" }) };
  }
  const command = JSON.parse(options.body);
  const [op, key, value] = command;
  let result = null;
  if (op === "GET") result = store.has(key) ? store.get(key) : null;
  if (op === "SET") {
    if (command.includes("NX") && store.has(key)) result = null;
    else {
      store.set(key, value);
      result = "OK";
    }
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
  return { ok: true, status: 200, json: async () => ({ result }) };
};

process.env.AUTH_SECRET = "auth-secret-value";
process.env.KV_REST_API_URL = "https://kv.example";
process.env.KV_REST_API_TOKEN = "redis-secret-token";
process.env.RESEND_API_KEY = "re_test_secret_key";
process.env.EMAIL_FROM = "noreply@example.com";
process.env.APP_BASE_URL = "https://nobodytrader.example";

const { default: handler } = await import("../../api/auth.js");

function serve() {
  return createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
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
      const action = new URL(req.url, "http://127.0.0.1").searchParams.get("action")
        || new URL(req.url, "http://127.0.0.1").pathname.split("/").pop();
      req.query = { action };
      req.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      await handler(req, fake);
    });
  });
}

const server = serve();
await new Promise((resolve) => server.listen(0, resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const signup = await fetch(`${base}/api/auth/signup`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "reset@example.com", name: "Reset User", password: "password123" }),
});
assert(signup.status === 201, `signup ${signup.status}`);

const forgot = await fetch(`${base}/api/auth/forgot-password`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "reset@example.com" }),
});
const forgotText = await forgot.text();
assert(forgot.status === 200, forgotText);
assert(!forgotText.includes("re_test_secret_key"), "api key leaked");
assert(!forgotText.includes("token="), "reset token leaked");
assert(sent.length === 1, "reset email was not sent");
assert(sent[0].auth === "Bearer re_test_secret_key", "resend auth header missing");
assert(sent[0].body.text.includes("https://nobodytrader.example/#reset-password?email=reset%40example.com&token="), sent[0].body.text);

resendMode = "fail";
const failed = await fetch(`${base}/api/auth/forgot-password`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "reset@example.com" }),
});
const failedText = await failed.text();
assert(failed.status === 200, failedText);
assert(!failedText.includes("re_test_secret_key"), "api key leaked after send failure");

delete process.env.RESEND_API_KEY;
const pending = await fetch(`${base}/api/auth/forgot-password`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "reset@example.com" }),
});
const pendingBody = await pending.json();
assert(pendingBody.delivery === "pending", "unconfigured delivery should stay pending");
assert(!JSON.stringify(pendingBody).includes("token"), "token returned while unconfigured");

server.close();
console.log("auth email tests passed");
