/**
 * Regression tests for apiFetch() / extractApiErrMsg() error normalization
 * extracted directly from pipforge_trading_chart_v7.html.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync("pipforge_trading_chart_v7.html", "utf8");
const start = html.indexOf("function extractApiErrMsg(");
const end = html.indexOf("function setBtnBusy(", start);
assert.ok(start > 0 && end > start, "Could not locate extractApiErrMsg/apiFetch in HTML");
const code = html.slice(start, end);

function makeApiFetch(mockFetch) {
  const ctx = vm.createContext({
    fetch: mockFetch,
    AbortController,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    Math,
  });
  vm.runInContext(code, ctx);
  return ctx.apiFetch;
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

await test("Standard application error preserves human-readable message", async () => {
  const apiFetch = makeApiFetch(async () => new Response(
    JSON.stringify({ ok: false, error: "email_exists", message: "An account with this email already exists." }),
    { status: 409, headers: { "Content-Type": "application/json" } }
  ));
  const res = await apiFetch("/api/auth/signup", { method: "POST" });
  assert.equal(res.ok, false);
  assert.equal(res.status, 409);
  assert.equal(res.message, "An account with this email already exists.");
});

await test("Nested Vercel WAF 403 error object never renders [object Object]", async () => {
  const apiFetch = makeApiFetch(async () => new Response(
    JSON.stringify({ error: { code: "403", message: "Forbidden" } }),
    { status: 403, headers: { "Content-Type": "application/json" } }
  ));
  const res = await apiFetch("/api/auth/signup", { method: "POST" });
  assert.equal(res.ok, false);
  assert.equal(res.status, 403);
  assert.equal(typeof res.message, "string");
  assert.equal(res.message.includes("[object Object]"), false);
  assert.equal(res.message, "This action is temporarily unavailable. Please try again shortly.");
});

await test("Nested error object with custom message preserves safe string", async () => {
  const apiFetch = makeApiFetch(async () => new Response(
    JSON.stringify({ error: { code: "waf_block", message: "Community access is suspended." } }),
    { status: 403, headers: { "Content-Type": "application/json" } }
  ));
  const res = await apiFetch("/api/community", { method: "POST" });
  assert.equal(res.message, "Community access is suspended.");
});

await test("Unknown nested error object falls back cleanly without [object Object]", async () => {
  const apiFetch = makeApiFetch(async () => new Response(
    JSON.stringify({ error: { nested: true, code: 99 } }),
    { status: 500, headers: { "Content-Type": "application/json" } }
  ));
  const res = await apiFetch("/api/auth/signup", { method: "POST" });
  assert.equal(typeof res.message, "string");
  assert.equal(res.message.includes("[object Object]"), false);
  assert.equal(res.message, "Request failed (500).");
});

await test("HTTP 401 with object message normalizes to session-expired string", async () => {
  const apiFetch = makeApiFetch(async () => new Response(
    JSON.stringify({ message: { raw: "bad" }, error: { code: "401" } }),
    { status: 401, headers: { "Content-Type": "application/json" } }
  ));
  const res = await apiFetch("/api/auth/me");
  assert.equal(res.status, 401);
  assert.equal(res.message, "Your session expired. Please sign in again.");
});

await test("Non-JSON / invalid JSON 403 response returns friendly fallback string", async () => {
  const apiFetch = makeApiFetch(async () => new Response(
    "<html>Forbidden</html>",
    { status: 403, headers: { "Content-Type": "text/html" } }
  ));
  const res = await apiFetch("/api/auth/signup", { method: "POST" });
  assert.equal(res.status, 403);
  assert.equal(res.message, "This action is temporarily unavailable. Please try again shortly.");
});

await test("Non-JSON 500 response returns status fallback string", async () => {
  const apiFetch = makeApiFetch(async () => new Response(
    "Internal Server Error",
    { status: 500, headers: { "Content-Type": "text/plain" } }
  ));
  const res = await apiFetch("/api/auth/signup", { method: "POST" });
  assert.equal(res.message, "Request failed (500).");
});

await test("Successful response behavior is completely preserved", async () => {
  const apiFetch = makeApiFetch(async () => new Response(
    JSON.stringify({ ok: true, user: { name: "Trader" } }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  ));
  const res = await apiFetch("/api/auth/me");
  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(res.message, "");
  assert.equal(res.data.user.name, "Trader");
});

console.log(`ALL ${passed} API ERROR NORMALIZATION TESTS PASSED`);
