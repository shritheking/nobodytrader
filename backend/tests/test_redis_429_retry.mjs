import assert from "node:assert/strict";

process.env.KV_REST_API_URL = "https://mock-redis.local";
process.env.KV_REST_API_TOKEN = "mock_secret_token_should_never_log";
process.env.AUTH_SECRET = "mock_auth_secret_value_1234567890";

const { kv } = await import("../../api/_workspace.js");
const sessionsHandler = (await import("../../api/sessions.js")).default;

const origFetch = globalThis.fetch;
const origConsoleError = console.error;

function mockRes() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.body = obj; return this; },
    end() { return this; },
  };
}

try {
  // 1. Immediate HTTP 200 success (1 attempt)
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return { ok: true, status: 200, json: async () => ({ result: "ok-val" }) };
  };
  assert.equal(await kv(["GET", "k1"]), "ok-val");
  assert.equal(calls, 1, "Expected exactly 1 attempt on HTTP 200");

  // 2. Single HTTP 429 -> succeeds on retry 1 (~200ms)
  calls = 0;
  const t1 = Date.now();
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return { ok: false, status: 429, json: async () => ({ error: "rate limited" }) };
    return { ok: true, status: 200, json: async () => ({ result: "after-1-retry" }) };
  };
  assert.equal(await kv(["GET", "k2"]), "after-1-retry");
  assert.equal(calls, 2, "Expected 2 attempts after single 429");
  assert.ok(Date.now() - t1 >= 150, "Expected ~200ms backoff on retry 1");

  // 3. Two HTTP 429s -> succeeds on retry 2 (~200ms + ~500ms)
  calls = 0;
  const t2 = Date.now();
  globalThis.fetch = async () => {
    calls += 1;
    if (calls <= 2) return { ok: false, status: 429, json: async () => ({ error: "rate limited" }) };
    return { ok: true, status: 200, json: async () => ({ result: "after-2-retries" }) };
  };
  assert.equal(await kv(["GET", "k3"]), "after-2-retries");
  assert.equal(calls, 3, "Expected 3 attempts after two 429s");
  assert.ok(Date.now() - t2 >= 600, "Expected ~700ms cumulative backoff on retry 2");

  // 4. Persistent HTTP 429 -> stops after 3 attempts (initial + 2 retries)
  calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return { ok: false, status: 429, json: async () => ({ error: "rate limited" }) };
  };
  await assert.rejects(() => kv(["GET", "k4"]), /KV request failed \(HTTP 429\)/);
  assert.equal(calls, 3, "Expected bounded cap of 3 attempts on persistent 429");

  // 5. Non-429 errors (500, 401) -> NO retry (1 attempt only)
  for (const code of [500, 401]) {
    calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return { ok: false, status: code, json: async () => ({ error: "fatal" }) };
    };
    await assert.rejects(() => kv(["GET", "k5"]), new RegExp(`HTTP ${code}`));
    assert.equal(calls, 1, `Expected NO retry for HTTP ${code}`);
  }

  // 6. Sessions handler logs sanitized error on persistent 429 without leaking URL/token
  const logged = [];
  console.error = (...args) => logged.push(args.join(" "));
  globalThis.fetch = async () => ({ ok: false, status: 429, json: async () => ({ error: "rate limited" }) });
  const req = { method: "GET", url: "/api/sessions", query: {}, headers: { host: "example.com" } };
  const res = mockRes();
  await sessionsHandler(req, res);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body?.error, "store_unavailable");
  const joined = logged.join("\n");
  assert.ok(joined.includes("[sessions:kv_error]") && joined.includes("HTTP 429"), "Expected sanitized 429 log");
  assert.ok(!joined.includes("mock_secret_token_should_never_log"), "Must never log KV token");
  assert.ok(!joined.includes("mock-redis.local"), "Must never log KV URL");

  console.log("REDIS HTTP 429 RETRY TESTS PASSED (6/6 scenarios)");
} finally {
  globalThis.fetch = origFetch;
  console.error = origConsoleError;
}
