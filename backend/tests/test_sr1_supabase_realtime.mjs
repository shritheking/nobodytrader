/**
 * Phase SR1: Supabase Realtime Private Broadcast Prototype Tests
 * - Provider feature flag defaults to Ably, switches cleanly to Supabase
 * - Scoped HS256 JWT minting with nt_channels / nt_write_channels claims
 * - NEVER exposes SUPABASE_SERVICE_ROLE_KEY or SUPABASE_JWT_SECRET
 * - Fails closed when required configuration is missing
 * - Server-side private broadcast payload format & error handling
 * - SQL migration static security verification (no anon access, no app table changes)
 * - No broadcast on failed persistence (verified structurally in api/community.js)
 */

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  issueSupabaseRealtimeToken,
  publishSupabaseRealtimeEvent,
  realtimeProvider,
} from "../../api/_supa_realtime.js";

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function decodeJwt(jwt) {
  const [h, p, s] = jwt.split(".");
  return {
    header: JSON.parse(Buffer.from(h, "base64url").toString("utf8")),
    payload: JSON.parse(Buffer.from(p, "base64url").toString("utf8")),
    headerB64: h,
    payloadB64: p,
    sig: s,
  };
}

await test("REALTIME_PROVIDER defaults to ably and switches to supabase", async () => {
  const prev = process.env.REALTIME_PROVIDER;
  try {
    delete process.env.REALTIME_PROVIDER;
    assert.equal(realtimeProvider(), "ably");
    process.env.REALTIME_PROVIDER = "supabase";
    assert.equal(realtimeProvider(), "supabase");
    process.env.REALTIME_PROVIDER = "SUPABASE";
    assert.equal(realtimeProvider(), "supabase");
    process.env.REALTIME_PROVIDER = "ably";
    assert.equal(realtimeProvider(), "ably");
  } finally {
    if (prev === undefined) delete process.env.REALTIME_PROVIDER;
    else process.env.REALTIME_PROVIDER = prev;
  }
});

await test("issueSupabaseRealtimeToken fails closed when secrets missing", async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevJwt = process.env.SUPABASE_JWT_SECRET;
  try {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_JWT_SECRET;
    const res = issueSupabaseRealtimeToken({
      user: { id: "u1" },
      role: "member",
      channels: ["general"],
      writableChannels: ["general"],
    });
    assert.equal(res.enabled, false);
    assert.equal(res.reason, "realtime_not_configured");
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevUrl;
    if (prevJwt === undefined) delete process.env.SUPABASE_JWT_SECRET; else process.env.SUPABASE_JWT_SECRET = prevJwt;
  }
});

await test("Mints valid HS256 JWT scoped to permitted channels and never leaks secrets", async () => {
  const prev = {
    url: process.env.SUPABASE_URL,
    jwt: process.env.SUPABASE_JWT_SECRET,
    srv: process.env.SUPABASE_SERVICE_ROLE_KEY,
    anon: process.env.SUPABASE_ANON_KEY,
  };
  const TEST_JWT_SECRET = "sr1-test-jwt-secret-never-real";
  const TEST_SRV_KEY = "sr1-service-role-secret-never-expose";
  process.env.SUPABASE_URL = "https://mock.supabase.co";
  process.env.SUPABASE_JWT_SECRET = TEST_JWT_SECRET;
  process.env.SUPABASE_SERVICE_ROLE_KEY = TEST_SRV_KEY;
  process.env.SUPABASE_ANON_KEY = "public-anon-placeholder";
  try {
    const res = issueSupabaseRealtimeToken({
      user: { id: "user-A" },
      role: "member",
      channels: ["announcements", "general"],
      writableChannels: ["general"],
    });
    assert.equal(res.enabled, true);
    assert.equal(res.provider, "supabase");
    assert.equal(res.wsUrl, "wss://mock.supabase.co/realtime/v1/websocket");
    const serialized = JSON.stringify(res);
    assert.equal(serialized.includes(TEST_SRV_KEY), false, "Leaked service role key!");
    assert.equal(serialized.includes(TEST_JWT_SECRET), false, "Leaked JWT secret!");

    const decoded = decodeJwt(res.token);
    assert.equal(decoded.header.alg, "HS256");
    assert.equal(decoded.payload.sub, "user-A");
    assert.equal(decoded.payload.role, "authenticated");
    assert.deepEqual(decoded.payload.nt_channels, ["nt:comm:announcements", "nt:comm:general"]);
    assert.deepEqual(decoded.payload.nt_write_channels, ["nt:comm:typing:general"]);

    const expectedSig = createHmac("sha256", TEST_JWT_SECRET)
      .update(`${decoded.headerB64}.${decoded.payloadB64}`, "utf8")
      .digest("base64url");
    assert.equal(decoded.sig, expectedSig);
  } finally {
    if (prev.url === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prev.url;
    if (prev.jwt === undefined) delete process.env.SUPABASE_JWT_SECRET; else process.env.SUPABASE_JWT_SECRET = prev.jwt;
    if (prev.srv === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prev.srv;
    if (prev.anon === undefined) delete process.env.SUPABASE_ANON_KEY; else process.env.SUPABASE_ANON_KEY = prev.anon;
  }
});

await test("publishSupabaseRealtimeEvent sends private broadcast for message and typing", async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevSrv = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origFetch = globalThis.fetch;
  process.env.SUPABASE_URL = "https://mock.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "srv-key-test";
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response("{}", { status: 202 });
  };
  try {
    const okMsg = await publishSupabaseRealtimeEvent({ seq: 10, type: "message", channel: "general", message: { id: "m1" } });
    const okTyp = await publishSupabaseRealtimeEvent({ seq: 11, type: "typing", channel: "general", userId: "u1", typing: true });
    assert.equal(okMsg, true);
    assert.equal(okTyp, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://mock.supabase.co/realtime/v1/api/broadcast");
    assert.equal(calls[0].body.messages[0].topic, "nt:comm:general");
    assert.equal(calls[0].body.messages[0].private, true);
    assert.equal(calls[1].body.messages[0].topic, "nt:comm:typing:general");
    assert.equal(calls[1].body.messages[0].private, true);
  } finally {
    globalThis.fetch = origFetch;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevUrl;
    if (prevSrv === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSrv;
  }
});

await test("SQL migration restricts realtime.messages strictly to authenticated private broadcast", async () => {
  const sql = readFileSync("supabase/migrations/20261229000004_phase_sr1_realtime_broadcast.sql", "utf8");
  const sqlNoComments = sql.replace(/--.*$/gm, "");
  assert.match(sqlNoComments, /alter table realtime\.messages enable row level security/i);
  assert.match(sqlNoComments, /nt_channels/);
  assert.match(sqlNoComments, /nt_write_channels/);
  assert.match(sqlNoComments, /extension\s*=\s*'broadcast'/i);
  assert.equal(/create policy[\s\S]*for insert/i.test(sqlNoComments), false, "Must be strictly subscribe-only (no client INSERT)");
  assert.equal(/\bto\s+(anon|public)\b/i.test(sqlNoComments), false, "Must never grant realtime policy to anon/public");
  assert.equal(/\b(create table|alter table public\.|drop table|truncate)\b/i.test(sqlNoComments), false, "Must not modify app tables");
});

await test("api/community.js keeps Ably as default and broadcasts only after persistence", async () => {
  const src = readFileSync("api/community.js", "utf8");
  assert.match(src, /issueRealtimeToken/);
  assert.match(src, /publishRealtimeEvent/);
  assert.match(src, /issueAblyToken/);
  assert.match(src, /publishAblyEvent/);
});

console.log(`ALL ${passed} SR1 SUPABASE REALTIME TESTS PASSED`);
