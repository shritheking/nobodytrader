/**
 * Phase SR3: Poll & Heartbeat Optimization Regression Tests
 * - Unchanged action=poll performs ZERO presence HSET writes
 * - Heartbeat remains responsible for presence updates (and stays at 20s)
 * - Healthy WebSocket uses 45,000ms catch-up poll interval
 * - Disconnected WebSocket immediately restores 2,000ms fallback polling
 * - Presence idle TTL (120,000ms) keeps 20s heartbeat safely online
 */

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import handler from "../../api/community.js";

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function makeCookie(secret, payload) {
  const b = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(`v1.${b}`, "utf8").digest("base64url");
  return `nt_session=v1.${b}.${sig}`;
}

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end() { return this; },
  };
}

await test("Unchanged poll performs ZERO presence HSET writes; heartbeat still updates presence", async () => {
  const SECRET = "sr3-poll-opt-secret-1234567890";
  const prev = {
    DATA_BACKEND: process.env.DATA_BACKEND,
    AUTH_SECRET: process.env.AUTH_SECRET,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  const origFetch = globalThis.fetch;
  process.env.DATA_BACKEND = "supabase";
  process.env.AUTH_SECRET = SECRET;
  process.env.SUPABASE_URL = "https://sr3-poll-mock.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_sr3_poll_123456";

  const presenceWrites = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/rpc/nt_get_comm_request_context")) {
      return new Response(JSON.stringify({
        session: { jti: "jti-1", userId: "u1" },
        user: { id: "u1", email: "user@example.test", name: "Alice", role: "member", tier: "Free", status: "active", emailVerified: true, tokenVersion: 1 },
        banRaw: null,
        modRole: null,
        muteRaw: null,
        membershipRaw: JSON.stringify({ status: "active" }),
        seeded: true,
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.pathname.endsWith("/rpc/nt_kv_hset")) {
      const b = JSON.parse(init.body || "{}");
      if (String(b.p_key || "").includes("presence")) presenceWrites.push(b);
      return new Response("1", { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.pathname.endsWith("/workspace_kv")) {
      const eq = u.searchParams.get("key") || "";
      if (eq.includes("nt:comm:seq")) {
        return new Response(JSON.stringify({ value: { v: "10", exp: null } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ value: {} }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  };

  try {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const cookie = makeCookie(SECRET, { jti: "jti-1", email: "user@example.test", tv: 1, exp });

    // Unchanged poll -> 0 presence writes
    const pollRes = mockRes();
    await handler({ method: "GET", url: "/api/community?action=poll&channel=general&sinceSeq=10", headers: { cookie, host: "localhost:3000" } }, pollRes);
    assert.equal(pollRes.statusCode, 200);
    assert.equal(pollRes.body.unchanged, true);
    assert.equal(presenceWrites.length, 0, "poll must NOT write presence");

    // Heartbeat -> MUST still update presence
    const hbRes = mockRes();
    await handler({
      method: "POST",
      url: "/api/community?action=heartbeat",
      headers: { cookie, host: "localhost:3000", origin: "http://localhost:3000", "content-type": "application/json" },
      body: { channel: "general", tabId: "tab-1", state: "online" },
    }, hbRes);
    assert.equal(hbRes.statusCode, 200);
    assert.equal(presenceWrites.length, 1, "heartbeat must update presence");
  } finally {
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

await test("startCommPoll uses 45,000ms when connected and 2,000ms immediately on disconnect", async () => {
  const html = readFileSync("pipforge_trading_chart_v7.html", "utf8");
  const start = html.indexOf("function startCommPoll(");
  const end = html.indexOf("async function hydrateCommunity(", start);
  const intervals = [];
  let nextId = 1;
  const ctx = vm.createContext({
    location: { hash: "#community" },
    U: { id: "u1" },
    document: { hidden: false },
    commState: { pollTimer: null },
    commRt: { connected: true },
    pollCommunity: () => {},
    setInterval: (_fn, ms) => { const id = nextId++; intervals.push(ms); return id; },
    clearInterval: () => {},
  });
  vm.runInContext(html.slice(start, end), ctx);

  ctx.startCommPoll();
  assert.equal(intervals[0], 45000);

  ctx.commRt.connected = false;
  ctx.restartCommPoll();
  assert.equal(intervals[1], 2000);
});

await test("Presence idle TTL (120s) safely exceeds 20s heartbeat interval", async () => {
  const src = readFileSync("api/community.js", "utf8");
  const html = readFileSync("pipforge_trading_chart_v7.html", "utf8");
  assert.match(src, /const PRESENCE_IDLE_TTL_MS = 120_000;/);
  assert.match(html, /sendCommHeartbeat\(document\.hidden\?"idle":"online",true\)\},20000\)/);
});

console.log(`ALL ${passed} SR3 POLL OPTIMIZATION TESTS PASSED`);
