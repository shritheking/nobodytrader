// Mocked Resend dispatch for the Vercel auth handler. No live email is sent.

import { createServer } from "node:http";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const store = new Map();
const sent = [];
const emailLogs = [];
const origInfo = console.info;
console.info = (...args) => {
  if (args[0] === "[auth:email]" && args[1]) emailLogs.push(String(args[1]));
  origInfo(...args);
};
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
    if (resendMode === "reject") return { ok: false, status: 403, json: async () => ({ message: "testing mode rejected" }) };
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
const failedBody = JSON.parse(failedText);
assert(failedBody.delivery === "failed", `Expected delivery=failed on network error, got ${failedBody.delivery}`);
assert(!failedText.includes("re_test_secret_key"), "api key leaked after send failure");

// Resend HTTP 403 rejection must return delivery=failed without leaking tokens/keys
resendMode = "reject";
const rejected = await fetch(`${base}/api/auth/resend-verification`, {
  method: "POST",
  headers: { "content-type": "application/json", origin: base, host: new URL(base).host },
  body: JSON.stringify({ email: "reset@example.com" }),
});
const rejectedBody = await rejected.json();
assert(rejected.status === 200 && rejectedBody.delivery === "failed", "Rejected Resend response must report delivery=failed");

// Resend testing mode restriction: onboarding@resend.dev only allows RESEND_TEST_TO
resendMode = "ok";
process.env.EMAIL_FROM = "onboarding@resend.dev";
process.env.RESEND_TEST_TO = "mrnobodytrader40@gmail.com";
const sentBefore = sent.length;
const blockedOther = await fetch(`${base}/api/auth/resend-verification`, {
  method: "POST",
  headers: { "content-type": "application/json", origin: base, host: new URL(base).host },
  body: JSON.stringify({ email: "reset@example.com" }),
});
const blockedBody = await blockedOther.json();
assert(blockedOther.status === 200 && blockedBody.delivery === "restricted" && sent.length === sentBefore, "Non-owner recipient must be blocked before calling Resend");

const blockedForgot = await fetch(`${base}/api/auth/forgot-password`, {
  method: "POST",
  headers: { "content-type": "application/json", origin: base, host: new URL(base).host },
  body: JSON.stringify({ email: "reset@example.com" }),
});
const blockedForgotBody = await blockedForgot.json();
assert(blockedForgot.status === 200 && blockedForgotBody.delivery === "restricted" && sent.length === sentBefore, "Forgot password must also enforce RESEND_TEST_TO");

await fetch(`${base}/api/auth/signup`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "mrnobodytrader40@gmail.com", name: "Owner", password: "password123" }),
});
const allowedVerify = await fetch(`${base}/api/auth/resend-verification`, {
  method: "POST",
  headers: { "content-type": "application/json", origin: base, host: new URL(base).host },
  body: JSON.stringify({ email: "mrnobodytrader40@gmail.com" }),
});
const allowedBody = await allowedVerify.json();
assert(allowedVerify.status === 200 && allowedBody.delivery === "email" && sent.length === sentBefore + 1, "Allowed RESEND_TEST_TO recipient must deliver via Resend");
assert(!JSON.stringify(allowedBody).includes("token"), "Verification token must never be exposed in response");

// Verify sanitized diagnostic outcomes (skipped_missing_account, skipped_already_verified, skipped_suspended)
delete process.env.EMAIL_FROM;
process.env.EMAIL_FROM = "noreply@example.com";
delete process.env.RESEND_TEST_TO;

await fetch(`${base}/api/auth/forgot-password`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "missing@example.com" }),
});
const uVer = JSON.parse(store.get("nt:user:mrnobodytrader40@gmail.com"));
uVer.emailVerified = true;
store.set("nt:user:mrnobodytrader40@gmail.com", JSON.stringify(uVer));
await fetch(`${base}/api/auth/resend-verification`, {
  method: "POST",
  headers: { "content-type": "application/json", origin: base, host: new URL(base).host },
  body: JSON.stringify({ email: "mrnobodytrader40@gmail.com" }),
});
const uSusp = JSON.parse(store.get("nt:user:reset@example.com"));
uSusp.status = "suspended";
store.set("nt:user:reset@example.com", JSON.stringify(uSusp));
await fetch(`${base}/api/auth/forgot-password`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "reset@example.com" }),
});

const parsedOutcomes = emailLogs.map((l) => JSON.parse(l).outcome);
for (const expected of ["resend_accepted", "resend_network_error", "resend_rejected", "skipped_missing_account", "skipped_already_verified", "skipped_suspended"]) {
  assert(parsedOutcomes.includes(expected), `Missing diagnostic outcome ${expected}`);
}
for (const logLine of emailLogs) {
  assert(!logLine.includes("@") && !logLine.includes("re_test_secret_key") && !logLine.includes("token=") && !logLine.includes("password123"), `Sensitive data leaked in log: ${logLine}`);
}

// Template mode: RESEND_RESET_TEMPLATE_ID uses Resend template API without text/html
process.env.RESEND_API_KEY = "re_test_secret_key";
process.env.EMAIL_FROM = "onboarding@resend.dev";
process.env.RESEND_TEST_TO = "mrnobodytrader40@gmail.com";
process.env.RESEND_RESET_TEMPLATE_ID = "tpl_test_reset_123";
resendMode = "ok";
const sentBeforeTpl = sent.length;
const tplRes = await fetch(`${base}/api/auth/forgot-password`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "mrnobodytrader40@gmail.com" }),
});
const tplBody = await tplRes.json();
assert(tplRes.status === 200 && tplBody.delivery === "email" && sent.length === sentBeforeTpl + 1, "Template reset email should send");
const tplPayload = sent[sent.length - 1].body;
assert(tplPayload.template?.id === "tpl_test_reset_123", "Template ID mismatch");
assert(String(tplPayload.template?.variables?.RESET_URL || "").includes("https://nobodytrader.example/#reset-password?email=mrnobodytrader40%40gmail.com&token="), "RESET_URL variable missing or malformed");
assert(tplPayload.text === undefined && tplPayload.html === undefined, "Template payload must not include text or html");
assert(!JSON.stringify(tplBody).includes("token"), "Reset token must never leak in API response");
delete process.env.RESEND_RESET_TEMPLATE_ID;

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
