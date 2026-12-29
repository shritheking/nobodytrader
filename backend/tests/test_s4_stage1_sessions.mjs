// Phase S4 Stage 1 route-level tests for api/sessions.js
// Tests Redis default mode, explicit DATA_BACKEND=supabase mode, NO silent fallback,
// atomic reservations/cancellations, auth checks, seat-limit conflicts & error handling.

import assert from "node:assert/strict";
import crypto from "node:crypto";

const savedEnv = { ...process.env };
const origFetch = globalThis.fetch;

function makeSessionCookie(user, secret) {
  const payload = Buffer.from(JSON.stringify({
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    jti: user.jti || "jti-s4-test",
    tv: 1,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(`v1.${payload}`).digest("base64url");
  return `nt_session=v1.${payload}.${sig}`;
}

function makeRes() {
  const headers = {};
  let statusCode = 200;
  let body = null;
  const res = {
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(c) { statusCode = c; return res; },
    json(p) { body = p; return res; },
    end(p) { if (p !== undefined) body = p; return res; },
    get statusCode() { return statusCode; },
    get body() { return body; },
  };
  return res;
}

function makeReq({ method = "GET", url = "/api/sessions", query = {}, headers = {}, body = undefined } = {}) {
  return {
    method,
    url,
    query,
    headers: { host: "localhost:3000", origin: "http://localhost:3000", ...headers },
    body,
    async *[Symbol.asyncIterator]() {},
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const { default: handler } = await import("../../api/sessions.js");

const TEST_SECRET = "s4-stage1-test-secret-0123456789";
const TEST_USER = { id: "u1", email: "student@example.invalid", name: "Student One", role: "member", jti: "jti-u1" };
const TEST_USER2 = { id: "u2", email: "student2@example.invalid", name: "Student Two", role: "member", jti: "jti-u2" };
const TEST_ADMIN = { id: "adm1", email: "admin@example.invalid", name: "Admin One", role: "admin", jti: "jti-adm" };

try {
  // 1. Market route works with no backend configured
  await test("1. GET /api/sessions?kind=market succeeds without DB/KV", async () => {
    delete process.env.DATA_BACKEND;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;

    const req = makeReq({ url: "/api/sessions/market", query: { kind: "market" } });
    const res = makeRes();
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body?.ok, true);
    assert.ok(Array.isArray(res.body?.sessions));
  });

  // 2. Redis default mode returns seed sessions when KV is unconfigured
  await test("2. Redis default mode returns non-persistent seed list when KV unconfigured", async () => {
    delete process.env.DATA_BACKEND;
    const req = makeReq({ url: "/api/sessions", query: {} });
    const res = makeRes();
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body?.ok, true);
    assert.equal(res.body?.persistent, false);
  });

  // 3. Explicit DATA_BACKEND=supabase with missing creds returns 503 db_not_configured (NO silent fallback!)
  await test("3. DATA_BACKEND=supabase without creds returns 503 (no silent fallback to Redis)", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.KV_REST_API_URL = "https://mock-redis.invalid";
    process.env.KV_REST_API_TOKEN = "mock-redis-token";
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const req = makeReq({ url: "/api/sessions", query: {} });
    const res = makeRes();
    await handler(req, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body?.ok, false);
    assert.equal(res.body?.error, "db_not_configured");
  });

  // 4. Full Supabase mode handler test via mocked PostgREST + Redis session check
  await test("4. Supabase mode: list, reserve, duplicate, full, cancel, mine, patch conflict & error handling", async () => {
    process.env.DATA_BACKEND = "supabase";
    process.env.SUPABASE_URL = "https://mock-supa.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-role-key";
    process.env.AUTH_SECRET = TEST_SECRET;
    process.env.ADMIN_EMAILS = TEST_ADMIN.email;
    process.env.KV_REST_API_URL = "https://mock-redis.invalid";
    process.env.KV_REST_API_TOKEN = "mock-redis-token";

    const sessions = new Map([
      ["ses-1", {
        id: "ses-1",
        title: "S4 Live Class",
        day: "Mon",
        time_label: "09:00 UTC",
        instructor: "Mr Nobody",
        instructor_role: "Mentor",
        category: "SMC",
        status: "UPCOMING",
        scheduled_at: "Mon • 09:00 UTC",
        start_time: new Date().toISOString(),
        duration_minutes: 60,
        description: "Test session",
        required_tier: "Free",
        host_user_id: TEST_ADMIN.id,
        meeting_provider: "google_meet",
        google_meet_uri: "https://meet.google.com/s4-test-abc",
        google_meet_space_name: "spaces/s4",
        seat_limit: 1,
        seats_taken: 0,
        created_at: new Date().toISOString(),
      }],
    ]);
    const reservations = new Map();
    const rlCounts = new Map();
    let forceDbError = false;

    const jsonResp = (data, status = 200) => new Response(JSON.stringify(data), {
      status,
      headers: { "content-type": "application/json" },
    });

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      // Redis mock (used only for currentUser session verification & rate limiting)
      if (u.startsWith("https://mock-redis.invalid")) {
        const cmd = JSON.parse(init.body || "[]");
        if (cmd[0] === "GET" && String(cmd[1]).startsWith("nt:session:")) {
          const jti = String(cmd[1]).slice("nt:session:".length);
          const owner = jti === TEST_USER.jti ? TEST_USER : jti === TEST_USER2.jti ? TEST_USER2 : TEST_ADMIN;
          return jsonResp({ result: JSON.stringify({ userId: owner.id, email: owner.email, role: owner.role }) });
        }
        if (cmd[0] === "GET" && String(cmd[1]).startsWith("nt:user:")) {
          const email = String(cmd[1]).slice("nt:user:".length);
          const owner = email === TEST_USER.email ? TEST_USER : email === TEST_USER2.email ? TEST_USER2 : TEST_ADMIN;
          return jsonResp({ result: JSON.stringify({ id: owner.id, email: owner.email, name: owner.name, role: owner.role, status: "active", emailVerified: true, tokenVersion: 1 }) });
        }
        if (cmd[0] === "INCR") {
          const next = (rlCounts.get(cmd[1]) || 0) + 1;
          rlCounts.set(cmd[1], next);
          return jsonResp({ result: next });
        }
        if (cmd[0] === "EXPIRE") return jsonResp({ result: 1 });
        return jsonResp({ result: null });
      }

      // Supabase mock (PostgREST)
      if (u.startsWith("https://mock-supa.supabase.co")) {
        if (forceDbError) return jsonResp({ code: "08006", message: "db unreachable secret-token" }, 500);
        const parsed = new URL(u);
        const p = parsed.pathname;
        const body = init.body ? JSON.parse(init.body) : null;

        if (p === "/rest/v1/mentor_sessions" && (init.method === "GET" || !init.method)) {
          const idEq = parsed.searchParams.get("id");
          const rows = idEq
            ? [sessions.get(idEq.replace(/^eq\./, ""))].filter(Boolean)
            : [...sessions.values()];
          const isSingle = String(init.headers?.accept || init.headers?.Accept || "").includes("vnd.pgrst.object");
          return jsonResp(isSingle ? (rows[0] || null) : rows, rows.length || !isSingle ? 200 : 200);
        }

        if (p === "/rest/v1/mentor_sessions" && init.method === "POST") {
          const row = Array.isArray(body) ? body[0] : body;
          sessions.set(row.id, { ...sessions.get(row.id), ...row });
          return jsonResp(sessions.get(row.id), 200);
        }

        if (p === "/rest/v1/session_reservations" && (init.method === "GET" || !init.method)) {
          const userEq = parsed.searchParams.get("user_id");
          const sessEq = parsed.searchParams.get("session_id");
          let rows = [...reservations.values()];
          if (userEq) rows = rows.filter((r) => r.user_id === userEq.replace(/^eq\./, ""));
          if (sessEq) rows = rows.filter((r) => r.session_id === sessEq.replace(/^eq\./, ""));
          return jsonResp(rows, 200);
        }

        if (p === "/rest/v1/rpc/nt_get_auth_context") {
          const jtiEq = body.p_jti;
          const owner = jtiEq === TEST_USER.jti ? TEST_USER : jtiEq === TEST_USER2.jti ? TEST_USER2 : TEST_ADMIN;
          return jsonResp({
            session: { jti: jtiEq, userId: owner.id, expiresAt: new Date(Date.now() + 3600_000).toISOString() },
            user: { id: owner.id, email: owner.email, name: owner.name, role: owner.role, status: "active", emailVerified: true, tokenVersion: 1 },
          }, 200);
        }

        if (p === "/rest/v1/rpc/nt_kv_incr") {
          const next = (rlCounts.get(body.p_key) || 0) + 1;
          rlCounts.set(body.p_key, next);
          return jsonResp(next);
        }

        if (p === "/rest/v1/rpc/nt_reserve_session") {
          const s = sessions.get(body.p_session_id);
          if (!s) return jsonResp({ ok: false, code: "not_found" });
          const key = `${body.p_session_id}:${body.p_user_id}`;
          if (reservations.has(key)) return jsonResp({ ok: false, code: "duplicate" });
          if (s.seats_taken >= s.seat_limit) return jsonResp({ ok: false, code: "full" });
          reservations.set(key, {
            id: body.p_reservation_id,
            session_id: body.p_session_id,
            user_id: body.p_user_id,
            status: "active",
            created_at: new Date().toISOString(),
          });
          s.seats_taken += 1;
          return jsonResp({ ok: true, code: "ok", reservation_id: body.p_reservation_id });
        }

        if (p === "/rest/v1/rpc/nt_cancel_reservation") {
          const key = `${body.p_session_id}:${body.p_user_id}`;
          if (!reservations.has(key)) return jsonResp({ ok: false, code: "not_found" });
          reservations.delete(key);
          const s = sessions.get(body.p_session_id);
          if (s) s.seats_taken = Math.max(0, s.seats_taken - 1);
          return jsonResp({ ok: true, code: "cancelled" });
        }

        if (p === "/rest/v1/user_sessions" && (init.method === "GET" || !init.method)) {
          const jtiEq = parsed.searchParams.get("jti")?.replace(/^eq\./, "");
          const owner = jtiEq === TEST_USER.jti ? TEST_USER : jtiEq === TEST_USER2.jti ? TEST_USER2 : TEST_ADMIN;
          const row = { jti: jtiEq, user_id: owner.id, expires_at: new Date(Date.now() + 3600_000).toISOString() };
          const isSingle = String(init.headers?.accept || init.headers?.Accept || "").includes("vnd.pgrst.object");
          return jsonResp(isSingle ? row : [row], 200);
        }

        if (p === "/rest/v1/workspace_kv" && (init.method === "GET" || !init.method)) {
          const keyEq = parsed.searchParams.get("key")?.replace(/^eq\./, "");
          const isSingle = String(init.headers?.accept || init.headers?.Accept || "").includes("vnd.pgrst.object");
          if (keyEq?.startsWith("nt:user_meta:")) {
            const email = keyEq.slice("nt:user_meta:".length);
            const owner = email === TEST_USER.email ? TEST_USER : email === TEST_USER2.email ? TEST_USER2 : TEST_ADMIN;
            const rec = { value: { id: owner.id, email: owner.email, name: owner.name, role: owner.role, status: "active", emailVerified: true, tokenVersion: 1 } };
            return jsonResp(isSingle ? rec : [rec], 200);
          }
          return jsonResp(isSingle ? null : [], 200);
        }

        if (p === "/rest/v1/users" && (init.method === "GET" || !init.method)) {
          const emailEq = parsed.searchParams.get("email")?.replace(/^eq\./, "")?.toLowerCase();
          const idEq = parsed.searchParams.get("id")?.replace(/^eq\./, "");
          const pick = [TEST_USER, TEST_USER2, TEST_ADMIN].find((u) => (emailEq && u.email === emailEq) || (idEq && u.id === idEq)) || TEST_USER;
          const row = {
            id: pick.id,
            email: pick.email,
            handle: pick.id,
            name: pick.name,
            role: pick.role,
            tier: "Free",
            email_verified: true,
            status: "active",
          };
          const isSingle = String(init.headers?.accept || init.headers?.Accept || "").includes("vnd.pgrst.object");
          return jsonResp(isSingle ? row : [row], 200);
        }
      }
      throw new Error(`Unexpected fetch: ${u}`);
    };

    // Unauthenticated list hides googleMeetUri
    const listAnon = makeRes();
    await handler(makeReq({ method: "GET", url: "/api/sessions" }), listAnon);
    assert.equal(listAnon.statusCode, 200);
    assert.equal(listAnon.body?.persistent, true);
    assert.equal(listAnon.body?.sessions?.[0]?.googleMeetUri, undefined);
    assert.equal(listAnon.body?.sessions?.[0]?.seatsLeft, 1);

    // Reserve requires auth
    const unauthRsv = makeRes();
    await handler(makeReq({ method: "POST", url: "/api/sessions/ses-1/reserve", query: { kind: "reserve", id: "ses-1" } }), unauthRsv);
    assert.equal(unauthRsv.statusCode, 401);

    // Student 1 reserves seat
    const c1 = makeSessionCookie(TEST_USER, TEST_SECRET);
    const rsv1 = makeRes();
    await handler(makeReq({
      method: "POST",
      url: "/api/sessions/ses-1/reserve",
      query: { kind: "reserve", id: "ses-1" },
      headers: { cookie: c1 },
    }), rsv1);
    assert.equal(rsv1.statusCode, 201);
    assert.equal(rsv1.body?.ok, true);

    // Duplicate rejected
    const dup = makeRes();
    await handler(makeReq({
      method: "POST",
      url: "/api/sessions/ses-1/reserve",
      query: { kind: "reserve", id: "ses-1" },
      headers: { cookie: c1 },
    }), dup);
    assert.equal(dup.statusCode, 409);
    assert.equal(dup.body?.error, "duplicate");

    // Full capacity rejected for student 2
    const c2 = makeSessionCookie(TEST_USER2, TEST_SECRET);
    const full = makeRes();
    await handler(makeReq({
      method: "POST",
      url: "/api/sessions/ses-1/reserve",
      query: { kind: "reserve", id: "ses-1" },
      headers: { cookie: c2 },
    }), full);
    assert.equal(full.statusCode, 409);
    assert.equal(full.body?.error, "full");

    // Reserved student sees googleMeetUri in list & mine
    const mine = makeRes();
    await handler(makeReq({
      method: "GET",
      url: "/api/sessions/reservations",
      query: { kind: "mine" },
      headers: { cookie: c1 },
    }), mine);
    assert.equal(mine.statusCode, 200);
    assert.equal(mine.body?.reservations?.length, 1);
    assert.equal(mine.body?.reservations?.[0]?.googleMeetUri, "https://meet.google.com/s4-test-abc");

    // Admin sees session-reservations; student gets 403
    const forbidRsv = makeRes();
    await handler(makeReq({
      method: "GET",
      url: "/api/sessions/ses-1/reservations",
      query: { kind: "session-reservations", id: "ses-1" },
      headers: { cookie: c1 },
    }), forbidRsv);
    assert.equal(forbidRsv.statusCode, 403);

    const cAdm = makeSessionCookie(TEST_ADMIN, TEST_SECRET);
    const admList = makeRes();
    await handler(makeReq({
      method: "GET",
      url: "/api/sessions/ses-1/reservations",
      query: { kind: "session-reservations", id: "ses-1" },
      headers: { cookie: cAdm },
    }), admList);
    assert.equal(admList.statusCode, 200);
    assert.equal(admList.body?.reservations?.length, 1);

    // PATCH seat_limit below taken returns 409
    const badPatch = makeRes();
    await handler(makeReq({
      method: "PATCH",
      url: "/api/sessions/ses-1",
      query: { kind: "one", id: "ses-1" },
      headers: { cookie: cAdm },
      body: { seatLimit: 0 },
    }), badPatch);
    assert.equal(badPatch.statusCode, 422);

    const okPatch = makeRes();
    await handler(makeReq({
      method: "PATCH",
      url: "/api/sessions/ses-1",
      query: { kind: "one", id: "ses-1" },
      headers: { cookie: cAdm },
      body: { title: "S4 Live Class Updated", seatLimit: 5 },
    }), okPatch);
    assert.equal(okPatch.statusCode, 200);
    assert.equal(okPatch.body?.session?.title, "S4 Live Class Updated");
    assert.equal(okPatch.body?.session?.seatLimit, 5);

    // Cancel frees seat; repeat cancel returns 404
    const cancel1 = makeRes();
    await handler(makeReq({
      method: "DELETE",
      url: "/api/sessions/ses-1/reserve",
      query: { kind: "reserve", id: "ses-1" },
      headers: { cookie: c1 },
    }), cancel1);
    assert.equal(cancel1.statusCode, 200);
    assert.equal(cancel1.body?.reservation?.status, "cancelled");
    assert.equal(sessions.get("ses-1").seats_taken, 0);

    const cancel2 = makeRes();
    await handler(makeReq({
      method: "DELETE",
      url: "/api/sessions/ses-1/reserve",
      query: { kind: "reserve", id: "ses-1" },
      headers: { cookie: c1 },
    }), cancel2);
    assert.equal(cancel2.statusCode, 404);

    // DB failure returns 502 store_unavailable (NO silent fallback to Redis!)
    forceDbError = true;
    const dbFail = makeRes();
    await handler(makeReq({ method: "GET", url: "/api/sessions" }), dbFail);
    assert.equal(dbFail.statusCode, 502);
    assert.equal(dbFail.body?.error, "store_unavailable");
    assert.ok(!JSON.stringify(dbFail.body).includes("secret-token"));
  });

  console.log(`\nPHASE S4 STAGE 1 SESSIONS TESTS PASSED (${passed}/4)`);
} finally {
  globalThis.fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(savedEnv)) process.env[k] = v;
}
