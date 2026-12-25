import { createServer } from "node:http";
import { createHmac } from "node:crypto";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const store = new Map();
const lists = new Map();
const sets = new Map();
const lockLog = [];
const realFetch = globalThis.fetch;

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (!target.startsWith("https://kv.phase6.test")) return realFetch(url, options);
  const command = JSON.parse(options.body);
  const [op, key, a, b, c, d] = command;
  let result = null;
  if (op === "GET") result = store.has(key) ? store.get(key) : null;
  if (op === "SET") {
    const isNx = command.includes("NX");
    const exIdx = command.indexOf("EX");
    const ttl = exIdx >= 0 ? Number(command[exIdx + 1]) : null;
    if (isNx) lockLog.push({ key, token: a, ttl, acquired: !store.has(key) });
    if (isNx && store.has(key)) {
      result = null;
    } else {
      store.set(key, a);
      result = "OK";
    }
  }
  if (op === "DEL") { store.delete(key); lists.delete(key); sets.delete(key); result = 1; }
  if (op === "EXPIRE") result = 1;
  if (op === "INCR") {
    const n = Number(store.get(key) || 0) + 1;
    store.set(key, String(n));
    result = n;
  }
  if (op === "SADD") {
    const s = sets.get(key) || new Set(); s.add(a); sets.set(key, s); result = 1;
  }
  if (op === "SREM") {
    const s = sets.get(key) || new Set(); s.delete(a); sets.set(key, s); result = 1;
  }
  if (op === "SMEMBERS") result = Array.from(sets.get(key) || []);
  if (op === "HSET") {
    const hash = JSON.parse(store.get(key) || "{}"); hash[a] = b; store.set(key, JSON.stringify(hash)); result = 1;
  }
  if (op === "HGET") result = JSON.parse(store.get(key) || "{}")[a] || null;
  if (op === "HDEL") {
    const hash = JSON.parse(store.get(key) || "{}"); delete hash[a]; store.set(key, JSON.stringify(hash)); result = 1;
  }
  if (op === "HGETALL") result = Object.entries(JSON.parse(store.get(key) || "{}")).flat();
  if (op === "LPUSH") {
    const list = lists.get(key) || []; list.unshift(a); lists.set(key, list); result = list.length;
  }
  if (op === "RPOP") {
    const list = lists.get(key) || []; result = list.pop() || null; lists.set(key, list);
  }
  if (op === "EVAL") {
    const script = command[1];
    const numKeys = Number(command[2]);
    const keys = command.slice(3, 3 + numKeys);
    const args = command.slice(3 + numKeys);
    if (String(script).includes("redis.call('GET', KEYS[1]) == ARGV[1]")) {
      result = store.get(keys[0]) === args[0] ? (store.delete(keys[0]), 1) : 0;
    } else if (script.includes("duplicate")) {
      const [rsvKey, countKey, usersKey, myKey] = keys;
      const [limitStr, rsvVal, userId, sessionId] = args;
      if (store.has(rsvKey)) result = [0, "duplicate"];
      else if (Number(store.get(countKey) || "0") >= Number(limitStr)) result = [0, "full"];
      else {
        store.set(rsvKey, rsvVal);
        store.set(countKey, String(Number(store.get(countKey) || "0") + 1));
        const su = sets.get(usersKey) || new Set(); su.add(userId); sets.set(usersKey, su);
        const sm = sets.get(myKey) || new Set(); sm.add(sessionId); sets.set(myKey, sm);
        result = [1, "ok"];
      }
    } else {
      const [rsvKey, countKey, usersKey, myKey] = keys;
      const [userId, sessionId] = args;
      if (!store.has(rsvKey)) result = 0;
      else {
        store.delete(rsvKey);
        const c = Number(store.get(countKey) || "0");
        if (c > 0) store.set(countKey, String(c - 1));
        (sets.get(usersKey) || new Set()).delete(userId);
        (sets.get(myKey) || new Set()).delete(sessionId);
        result = 1;
      }
    }
  }
  return { ok: true, status: 200, json: async () => ({ result }) };
};

process.env.AUTH_SECRET = "phase6-auth-secret";
process.env.KV_REST_API_URL = "https://kv.phase6.test";
process.env.KV_REST_API_TOKEN = "phase6-kv-token";
process.env.ADMIN_EMAILS = "admin@example.com";
process.env.MENTOR_EMAILS = "mentor1@example.com,mentor2@example.com";
process.env.ALLOWED_ORIGINS = "https://trusted.nobodytrader.test";

const users = {
  admin: { id: "usr-admin", email: "admin@example.com", name: "Admin", role: "admin", status: "active", tokenVersion: 1 },
  mentor1: { id: "usr-m1", email: "mentor1@example.com", name: "Mentor One", role: "mentor", status: "active", tokenVersion: 1 },
  mentor2: { id: "usr-m2", email: "mentor2@example.com", name: "Mentor Two", role: "mentor", status: "active", tokenVersion: 1 },
  s1: { id: "usr-s1", email: "s1@example.com", name: "Student 1", role: "member", status: "active", tokenVersion: 1 },
  s2: { id: "usr-s2", email: "s2@example.com", name: "Student 2", role: "member", status: "active", tokenVersion: 1 },
  s3: { id: "usr-s3", email: "s3@example.com", name: "Student 3", role: "member", status: "active", tokenVersion: 1 },
};
for (const u of Object.values(users)) store.set(`nt:user:${u.email}`, JSON.stringify(u));

function tokenFor(user) {
  const jti = `jti-${user.id}`;
  store.set(`nt:session:${jti}`, JSON.stringify({
    userId: user.id, email: user.email, exp: Math.floor(Date.now() / 1000) + 1800, tv: 1,
  }));
  const payload = {
    sub: user.id, email: user.email, role: user.role, jti, tv: 1,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 1800,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return `v1.${body}.${sig}`;
}

const { readSessions, withKvLock } = await import("../../api/_workspace.js");
const { default: authHandler } = await import("../../api/auth.js");
const { default: meetHandler } = await import("../../api/meet-signaling.js");
const { default: sessionsHandler } = await import("../../api/sessions.js");

const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url, "http://127.0.0.1");
    req.query = Object.fromEntries(url.searchParams.entries());
    const reserveMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/reserve$/);
    const oneMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (reserveMatch) req.query.id = reserveMatch[1];
    else if (oneMatch && oneMatch[1] !== "reservations" && oneMatch[1] !== "market") req.query.id = oneMatch[1];
    req.body = raw ? JSON.parse(raw) : {};
    const fakeRes = {
      statusCode: 200,
      headers: {},
      status(c) { this.statusCode = c; return this; },
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      json(obj) {
        res.statusCode = this.statusCode;
        for (const [k, v] of Object.entries(this.headers)) res.setHeader(k, v);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(obj));
      },
      end(body = "") {
        res.statusCode = this.statusCode;
        for (const [k, v] of Object.entries(this.headers)) res.setHeader(k, v);
        res.end(body);
      },
    };
    if (url.pathname.startsWith("/api/auth")) {
      const m = url.pathname.match(/^\/api\/auth\/([^/]+)$/);
      if (m) req.query.action = m[1];
      await authHandler(req, fakeRes);
    } else if (url.pathname.startsWith("/api/sessions")) await sessionsHandler(req, fakeRes);
    else if (url.pathname.startsWith("/api/meet-signaling")) await meetHandler(req, fakeRes);
    else { res.statusCode = 404; res.end(); }
  });
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

async function api(urlPath, { method = "GET", user, bearerUser, body, origin = base, omitOrigin = false, referer } = {}) {
  const headers = {};
  if (!omitOrigin && origin) headers.origin = origin;
  if (referer) headers.referer = referer;
  if (user) headers.cookie = `nt_session=${encodeURIComponent(tokenFor(user))}`;
  if (bearerUser) headers.authorization = `Bearer ${tokenFor(bearerUser)}`;
  if (body) headers["content-type"] = "application/json";
  const r = await realFetch(`${base}${urlPath}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

try {
  // Test 4: Migration retry after simulated interruption
  store.set("nt:ws:seeded", new Date().toISOString());
  store.set("nt:ws:seed_version", "html-v7");
  store.set("nt:ws:sessions", JSON.stringify([
    { id: "ses-legacy-1", title: "Legacy Unowned", status: "UPCOMING", seatLimit: 10, meetCode: "leg-abcd-efg" },
    { id: "ses-legacy-2", title: "Legacy Two", status: "UPCOMING", seatLimit: 10, meetCode: "leg-hijk-lmn", hostUserId: users.mentor1.id },
  ]));
  // Simulate partial write before interruption (only ses-legacy-1 migrated, flag unset)
  store.set("nt:ws:session:ses-legacy-1", JSON.stringify({ id: "ses-legacy-1", title: "Legacy Unowned", status: "UPCOMING", seatLimit: 10, meetCode: "leg-abcd-efg", _v: 1 }));
  const migrated = await readSessions();
  assert(migrated.length === 2, `Test 4 failed: expected 2 migrated sessions, got ${migrated.length}`);
  assert(store.get("nt:ws:sessions:migrated") === "1", "Test 4 failed: migrated flag not set after verification");

  // Test 1 & 5: Concurrent session creation (8 simultaneous POSTs -> zero lost sessions)
  const createBatch = await Promise.all(
    Array.from({ length: 8 }, (_, i) => api("/api/sessions", {
      method: "POST", user: users.mentor1, body: { title: `Concurrent ${i}`, seatLimit: 5 },
    }))
  );
  assert(createBatch.every((r) => r.status === 201), "Test 1 failed: not all concurrent creates returned 201");
  const allAfterCreate = await readSessions();
  assert(allAfterCreate.length === 10, `Test 1/5 failed: expected 10 sessions (2 legacy + 8 created), got ${allAfterCreate.length}`);

  // Test 2 & 3: Concurrent session editing + simultaneous create & edit
  const targetId = createBatch[0].data.session.id;
  const targetId2 = createBatch[1].data.session.id;
  const mixedBatch = await Promise.all([
    api(`/api/sessions/${targetId}`, { method: "PATCH", user: users.mentor1, body: { title: "Edited A" } }),
    api(`/api/sessions/${targetId}`, { method: "PATCH", user: users.mentor1, body: { seatLimit: 8 } }),
    api(`/api/sessions/${targetId2}`, { method: "PATCH", user: users.mentor1, body: { durationMinutes: 120 } }),
    api("/api/sessions", { method: "POST", user: users.mentor1, body: { title: "Concurrent During Edit", seatLimit: 2 } }),
  ]);
  assert(mixedBatch.every((r) => r.status === 200 || r.status === 201), "Test 2/3 failed: concurrent edit/create failed");
  const allAfterMixed = await readSessions();
  assert(allAfterMixed.length === 11, `Test 3/5 failed: expected 11 sessions, got ${allAfterMixed.length}`);
  const editedOne = allAfterMixed.find((s) => s.id === targetId);
  assert(editedOne.title === "Edited A" && editedOne.seatLimit === 8 && Number(editedOne._v) === 3, `Test 2 failed: lost edit on ${JSON.stringify(editedOne)}`);

  // Test 6: Concurrent atomic seat reservations (3 students racing for 2 seats)
  const limitedId = mixedBatch[3].data.session.id;
  const limitedCode = mixedBatch[3].data.session.meetCode;
  const rsvRace = await Promise.all([
    api(`/api/sessions/${limitedId}/reserve`, { method: "POST", user: users.s1 }),
    api(`/api/sessions/${limitedId}/reserve`, { method: "POST", user: users.s2 }),
    api(`/api/sessions/${limitedId}/reserve`, { method: "POST", user: users.s3 }),
  ]);
  const rsvOk = rsvRace.filter((r) => r.status === 201).length;
  const rsvFull = rsvRace.filter((r) => r.status === 409 && r.data.error === "full").length;
  assert(rsvOk === 2 && rsvFull === 1, `Test 6 failed: expected 2 ok + 1 full, got ${rsvOk} ok / ${rsvFull} full`);

  // Test 7: Mentor ownership
  const m2EditM1 = await api(`/api/sessions/${targetId}`, { method: "PATCH", user: users.mentor2, body: { title: "Hijack" } });
  assert(m2EditM1.status === 403, `Test 7 failed: mentor2 edited mentor1 session (${m2EditM1.status})`);
  const m2CancelM1 = await api(`/api/sessions/${targetId}`, { method: "PATCH", user: users.mentor2, body: { status: "CANCELLED" } });
  assert(m2CancelM1.status === 403, `Test 7 failed: mentor2 cancelled mentor1 session (${m2CancelM1.status})`);
  const adminEditM1 = await api(`/api/sessions/${targetId}`, { method: "PATCH", user: users.admin, body: { description: "Admin note" } });
  assert(adminEditM1.status === 200, "Test 7 failed: admin could not edit mentor1 session");
  const m1EditLegacyUnowned = await api("/api/sessions/ses-legacy-1", { method: "PATCH", user: users.mentor1, body: { title: "Takeover" } });
  assert(m1EditLegacyUnowned.status === 403, "Test 7 failed: mentor edited unowned legacy session");
  const adminEditLegacy = await api("/api/sessions/ses-legacy-1", { method: "PATCH", user: users.admin, body: { title: "Admin Legacy Edit" } });
  assert(adminEditLegacy.status === 200, "Test 7 failed: admin could not edit legacy session");

  // Test 8: CSRF and Origin validation
  const evilCsrf = await api(`/api/sessions/${targetId}`, {
    method: "PATCH", user: users.mentor1, origin: "https://evil.example", body: { title: "CSRF" },
  });
  assert(evilCsrf.status === 403 && evilCsrf.data.error === "csrf_rejected", `Test 8 failed: evil origin (${evilCsrf.status})`);
  const missingCsrf = await api(`/api/sessions/${targetId}`, {
    method: "PATCH", user: users.mentor1, omitOrigin: true, body: { title: "NoOrigin" },
  });
  assert(missingCsrf.status === 403 && missingCsrf.data.error === "csrf_rejected", `Test 8 failed: missing origin/referer (${missingCsrf.status})`);
  const trustedOriginOk = await api(`/api/sessions/${targetId}`, {
    method: "PATCH", user: users.mentor1, origin: "https://trusted.nobodytrader.test", body: { title: "TrustedOrigin" },
  });
  assert(trustedOriginOk.status === 200, `Test 8 failed: trusted origin rejected (${trustedOriginOk.status})`);
  const refererOk = await api(`/api/sessions/${targetId}`, {
    method: "PATCH", user: users.mentor1, omitOrigin: true, referer: `${base}/#sessions`, body: { title: "RefererOK" },
  });
  assert(refererOk.status === 200, `Test 8 failed: valid referer fallback rejected (${refererOk.status})`);
  const bearerOk = await api(`/api/sessions/${targetId}`, {
    method: "PATCH", bearerUser: users.mentor1, omitOrigin: true, body: { title: "BearerOK" },
  });
  assert(bearerOk.status === 200, `Test 8 failed: bearer without origin rejected (${bearerOk.status})`);
  const getNoOrigin = await api("/api/sessions", { user: users.mentor1, omitOrigin: true });
  assert(getNoOrigin.status === 200, "Test 8 failed: GET affected by CSRF check");

  // Test 9 & 10: Duplicate peer IDs + multi-tab removal/ban
  const mJoin = await api("/api/meet-signaling?action=join", { method: "POST", user: users.mentor1, body: { code: limitedCode } });
  const tab1Join = await api("/api/meet-signaling?action=join", { method: "POST", user: users.s1, body: { code: limitedCode } });
  const tab2Join = await api("/api/meet-signaling?action=join", { method: "POST", user: users.s1, body: { code: limitedCode } });
  assert(tab1Join.status === 200 && tab2Join.status === 200 && tab1Join.data.peerId !== tab2Join.data.peerId, "Test 9 failed: join failed");
  const mPollEvict = await api(`/api/meet-signaling?action=poll&code=${limitedCode}&peerId=${mJoin.data.peerId}`, { user: users.mentor1 });
  assert(mPollEvict.data.messages.some((m) => m.type === "peer-left" && m.peerId === tab1Join.data.peerId), "Test 9 failed: peer-left not broadcast for evicted tab1");
  const presenceMap = JSON.parse(store.get(`nt:meet:presence:${limitedCode}`) || "{}");
  const s1Peers = Object.values(presenceMap).map((v) => JSON.parse(v)).filter((p) => p.userId === users.s1.id);
  assert(s1Peers.length === 1 && s1Peers[0].peerId === tab2Join.data.peerId, "Test 9 failed: duplicate peerId remained in presence");

  // Remove tab2 -> tab1 old peerId AND tab2 are both blocked from signal/poll
  const remS1 = await api("/api/meet-signaling?action=host-control", {
    method: "POST", user: users.mentor1, body: { code: limitedCode, peerId: mJoin.data.peerId, control: "remove", targetPeerId: tab2Join.data.peerId },
  });
  assert(remS1.status === 200, "Test 10 failed: remove failed");
  const sigTab1 = await api("/api/meet-signaling?action=signal", {
    method: "POST", user: users.s1, body: { code: limitedCode, peerId: tab1Join.data.peerId, to: mJoin.data.peerId, type: "offer", payload: {} },
  });
  const sigTab2 = await api("/api/meet-signaling?action=signal", {
    method: "POST", user: users.s1, body: { code: limitedCode, peerId: tab2Join.data.peerId, to: mJoin.data.peerId, type: "offer", payload: {} },
  });
  const pollTab1 = await api(`/api/meet-signaling?action=poll&code=${limitedCode}&peerId=${tab1Join.data.peerId}`, { user: users.s1 });
  assert(sigTab1.status === 403 && sigTab2.status === 403 && pollTab1.status === 403, "Test 10 failed: removed user other tab communicated");

  // Test 11, 12, 13: Chat, Signal, Poll rate limiting
  process.env.MEET_CHAT_RATE_LIMIT = "3";
  process.env.MEET_SIGNAL_RATE_LIMIT = "4";
  process.env.MEET_POLL_RATE_LIMIT = "4";
  for (let i = 0; i < 3; i++) {
    assert((await api("/api/meet-signaling?action=chat", { method: "POST", user: users.mentor1, body: { code: limitedCode, peerId: mJoin.data.peerId, text: `hi ${i}` } })).status === 200, "Chat before limit failed");
  }
  assert((await api("/api/meet-signaling?action=chat", { method: "POST", user: users.mentor1, body: { code: limitedCode, peerId: mJoin.data.peerId, text: "over" } })).status === 429, "Test 11 failed: chat 429 expected");
  for (let i = 0; i < 4; i++) {
    assert((await api("/api/meet-signaling?action=signal", { method: "POST", user: users.mentor1, body: { code: limitedCode, peerId: mJoin.data.peerId, to: "x", type: "ice", payload: {} } })).status === 200, "Signal before limit failed");
  }
  assert((await api("/api/meet-signaling?action=signal", { method: "POST", user: users.mentor1, body: { code: limitedCode, peerId: mJoin.data.peerId, to: "x", type: "ice", payload: {} } })).status === 429, "Test 12 failed: signal 429 expected");
  for (let i = 0; i < 3; i++) { // already polled once above
    assert((await api(`/api/meet-signaling?action=poll&code=${limitedCode}&peerId=${mJoin.data.peerId}`, { user: users.mentor1 })).status === 200, "Poll before limit failed");
  }
  assert((await api(`/api/meet-signaling?action=poll&code=${limitedCode}&peerId=${mJoin.data.peerId}`, { user: users.mentor1 })).status === 429, "Test 13 failed: poll 429 expected");

  // Test 14 & 15: Meeting index cleanup (ended, cancelled, expired removed; active kept)
  const activeMeet = await api("/api/meet-signaling?action=create-meeting", { method: "POST", user: users.mentor1, body: { title: "Active Room" } });
  const expMeet = await api("/api/meet-signaling?action=create-meeting", {
    method: "POST", user: users.mentor1, body: { title: "Expired Room", startTime: new Date(Date.now() - 120 * 60_000).toISOString(), durationMinutes: 30 },
  });
  await api("/api/meet-signaling?action=host-control", {
    method: "POST", user: users.mentor1, body: { code: limitedCode, peerId: mJoin.data.peerId, control: "end" },
  });
  const listRes = await api("/api/meet-signaling?action=list-meetings", { user: users.mentor1 });
  const idxAfter = sets.get("nt:meet:index");
  assert(idxAfter.has(activeMeet.data.meeting.code), "Test 14 failed: active meeting removed from index");
  assert(!idxAfter.has(limitedCode), "Test 14 failed: ended meeting remained in index");
  assert(!idxAfter.has(expMeet.data.meeting.code), "Test 14 failed: expired meeting remained in index");
  assert(listRes.data.meetings.some((m) => m.code === activeMeet.data.meeting.code), "Test 14/15 failed: active meeting missing from list");

  // Test 16: Redis lock unique UUID tokens, EX TTL, and expired owner cannot delete newer lock
  lockLog.length = 0;
  let innerChecked = false;
  await withKvLock("nt:ws:lock:test-expire", async () => {
    const tokenA = store.get("nt:ws:lock:test-expire");
    assert(typeof tokenA === "string" && tokenA.length >= 32, "Test 16 failed: lock token is not a UUID");
    // Simulate lock expiring and Owner B acquiring the same lock key with a different token
    store.set("nt:ws:lock:test-expire", "owner-b-token");
    innerChecked = true;
  });
  assert(innerChecked, "Test 16 failed: lock callback did not run");
  assert(store.get("nt:ws:lock:test-expire") === "owner-b-token", "Test 16 failed: expired Owner A deleted Owner B's active lock");
  store.delete("nt:ws:lock:test-expire");
  const acquiredLogs = lockLog.filter((x) => x.acquired);
  const tokens = new Set(acquiredLogs.map((x) => x.token));
  assert(tokens.size === acquiredLogs.length && acquiredLogs.every((x) => x.ttl === 5), "Test 16 failed: lock tokens not unique or TTL != 5");

  // Test 17: Join timeout rejects with HTTP 503 and does NOT continue unlocked or create peer
  const activeCode = activeMeet.data.meeting.code;
  const joinLockKey = `nt:meet:joinlock:${activeCode}:${users.s2.id}`;
  const s2SesRow = (await readSessions()).find((s) => s.meetCode === activeCode);
  store.set(`nt:ws:rsv:${s2SesRow.id}:${users.s2.id}`, JSON.stringify({ userId: users.s2.id, sessionId: s2SesRow.id }));
  store.set(joinLockKey, "stuck-other-request-token");
  const timeoutJoin = await api("/api/meet-signaling?action=join", {
    method: "POST", user: users.s2, body: { code: activeCode },
  });
  assert(timeoutJoin.status === 503 && timeoutJoin.data.error === "lock_timeout", `Test 17 failed: expected 503 lock_timeout, got ${timeoutJoin.status}`);
  const activePresence = JSON.parse(store.get(`nt:meet:presence:${activeCode}`) || "{}");
  assert(!Object.values(activePresence).some((v) => JSON.parse(v).userId === users.s2.id), "Test 17 failed: timed-out join created a peer unlocked");
  store.delete(joinLockKey);

  // Test 18: Concurrent create and cancel
  const cancelTarget = await api("/api/sessions", { method: "POST", user: users.mentor1, body: { title: "To Cancel Concurrently", seatLimit: 5 } });
  const beforeCount = (await readSessions()).length;
  const [cNew, cCancel] = await Promise.all([
    api("/api/sessions", { method: "POST", user: users.mentor1, body: { title: "Created During Cancel", seatLimit: 5 } }),
    api(`/api/sessions/${cancelTarget.data.session.id}`, { method: "PATCH", user: users.mentor1, body: { status: "CANCELLED" } }),
  ]);
  assert(cNew.status === 201 && cCancel.status === 200, "Test 18 failed: concurrent create/cancel HTTP status");
  const afterConcurrent = await readSessions();
  assert(afterConcurrent.length === beforeCount + 1, "Test 18 failed: session lost during concurrent create + cancel");
  assert(afterConcurrent.find((s) => s.id === cancelTarget.data.session.id)?.status === "CANCELLED", "Test 18 failed: cancel lost");

  // Test 19: Auth CSRF on logout and change-password
  const evilLogout = await api("/api/auth/logout", {
    method: "POST", user: users.s1, origin: "https://evil.example",
  });
  assert(evilLogout.status === 403 && evilLogout.data.error === "csrf_rejected", `Test 19 failed: evil origin logout got ${evilLogout.status}`);
  const missingLogout = await api("/api/auth/logout", {
    method: "POST", user: users.s1, omitOrigin: true,
  });
  assert(missingLogout.status === 403 && missingLogout.data.error === "csrf_rejected", "Test 19 failed: missing origin logout not rejected");
  const evilPwChange = await api("/api/auth/change-password", {
    method: "POST", user: users.s1, origin: "https://evil.example", body: { current_password: "x", new_password: "NewPassword123!" },
  });
  assert(evilPwChange.status === 403 && evilPwChange.data.error === "csrf_rejected", `Test 19 failed: evil origin change-password got ${evilPwChange.status}`);
  const sameOriginLogout = await api("/api/auth/logout", {
    method: "POST", user: users.s1, origin: base,
  });
  assert(sameOriginLogout.status === 200, `Test 19 failed: legitimate same-origin logout failed (${sameOriginLogout.status})`);
  const bearerLogout = await api("/api/auth/logout", {
    method: "POST", bearerUser: users.s2, omitOrigin: true,
  });
  assert(bearerLogout.status === 200, `Test 19 failed: Bearer logout failed (${bearerLogout.status})`);

  console.log("phase 6b security & concurrency tests passed (19/19 scenarios)");
} finally {
  server.closeAllConnections?.();
  server.close();
}
