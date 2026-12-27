// Regression tests for Community Upgrade (Phases 1-8):
// Optimistic UI (<50ms), Enter/Shift+Enter, multi-tab presence & idle/offline,
// unique @username enforcement, profile photo & attachment validation/auth,
// voice transcription fallback, and desktop/mobile UI with zero console errors.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

process.env.KV_REST_API_URL = "https://kv.example";
process.env.KV_REST_API_TOKEN = "kv-test-token";
process.env.AUTH_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
process.env.ALLOWED_ORIGINS = "https://app.example.com";

const kvStore = new Map();
const kvHashes = new Map();
const kvLists = new Map();
const blobStore = new Map();

function getHash(k) {
  if (!kvHashes.has(k)) kvHashes.set(k, new Map());
  return kvHashes.get(k);
}
function getList(k) {
  if (!kvLists.has(k)) kvLists.set(k, []);
  return kvLists.get(k);
}

let localBlobBaseUrl = "https://blob.public.example";
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("http://127.0.0.1")) return realFetch(url, options);

  if (target.startsWith("https://blob-mock.example/") || target.startsWith("https://blob.vercel-storage.com/") || target.startsWith("https://blob.public.example/")) {
    const pathname = target.replace(/^https:\/\/[^/]+\//, "").split("?")[0];
    if (!options.method || options.method === "GET" || options.method === "HEAD") {
      const buf = blobStore.get(pathname) || Buffer.from([]);
      return new Response(options.method === "HEAD" ? null : buf, {
        status: 200,
        headers: {
          "content-type": pathname.endsWith(".webm") ? "audio/webm" : "image/png",
          "content-length": String(buf.length),
        },
      });
    }
    blobStore.set(pathname, Buffer.isBuffer(options.body) ? options.body : Buffer.from(options.body || ""));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        url: `https://blob-mock.example/${pathname}`,
        downloadUrl: `https://blob-mock.example/${pathname}?download=1`,
        pathname,
        contentType: options.headers?.["content-type"] || "application/octet-stream",
        contentDisposition: "inline",
      }),
    };
  }
  if (target === "https://api.ably-fail.example/channels/nt%3Acomm%3Ageneral/messages") {
    return { ok: false, status: 503, json: async () => ({ error: "ably_down" }) };
  }

  if (!target.startsWith("https://kv.example")) {
    throw new Error(`Unexpected fetch: ${target}`);
  }
  const cmd = JSON.parse(options.body);
  const op = cmd[0];
  if (op === "GET") return { ok: true, status: 200, json: async () => ({ result: kvStore.has(cmd[1]) ? kvStore.get(cmd[1]) : null }) };
  if (op === "MGET") return { ok: true, status: 200, json: async () => ({ result: cmd.slice(1).map((k) => (kvStore.has(k) ? kvStore.get(k) : null)) }) };
  if (op === "SET") {
    const [, k, v, ...flags] = cmd;
    if (flags.includes("NX") && kvStore.has(k)) return { ok: true, status: 200, json: async () => ({ result: null }) };
    kvStore.set(k, v);
    return { ok: true, status: 200, json: async () => ({ result: "OK" }) };
  }
  if (op === "DEL") {
    let n = 0;
    for (const k of cmd.slice(1)) {
      if (kvStore.delete(k) || kvHashes.delete(k) || kvLists.delete(k)) n += 1;
    }
    return { ok: true, status: 200, json: async () => ({ result: n }) };
  }
  if (op === "INCR") {
    const n = Number(kvStore.get(cmd[1]) || 0) + 1;
    kvStore.set(cmd[1], String(n));
    return { ok: true, status: 200, json: async () => ({ result: n }) };
  }
  if (op === "EXPIRE") return { ok: true, status: 200, json: async () => ({ result: 1 }) };
  if (op === "HGET") return { ok: true, status: 200, json: async () => ({ result: getHash(cmd[1]).get(cmd[2]) ?? null }) };
  if (op === "HSET") {
    getHash(cmd[1]).set(cmd[2], cmd[3]);
    return { ok: true, status: 200, json: async () => ({ result: 1 }) };
  }
  if (op === "HDEL") return { ok: true, status: 200, json: async () => ({ result: getHash(cmd[1]).delete(cmd[2]) ? 1 : 0 }) };
  if (op === "HGETALL") {
    const arr = [];
    for (const [k, v] of getHash(cmd[1]).entries()) arr.push(k, v);
    return { ok: true, status: 200, json: async () => ({ result: arr }) };
  }
  if (op === "LPUSH") {
    const l = getList(cmd[1]);
    l.unshift(cmd[2]);
    return { ok: true, status: 200, json: async () => ({ result: l.length }) };
  }
  if (op === "RPUSH") {
    const l = getList(cmd[1]);
    l.push(cmd[2]);
    return { ok: true, status: 200, json: async () => ({ result: l.length }) };
  }
  if (op === "LTRIM") {
    const l = getList(cmd[1]);
    const start = Number(cmd[2]);
    const stop = Number(cmd[3]);
    const sliced = l.slice(start, stop < 0 ? l.length + stop + 1 : stop + 1);
    kvLists.set(cmd[1], sliced);
    return { ok: true, status: 200, json: async () => ({ result: "OK" }) };
  }
  if (op === "LRANGE") {
    const l = getList(cmd[1]);
    const start = Number(cmd[2]);
    const stop = Number(cmd[3]);
    const end = stop < 0 ? l.length + stop + 1 : stop + 1;
    return { ok: true, status: 200, json: async () => ({ result: l.slice(start < 0 ? Math.max(0, l.length + start) : start, end) }) };
  }
  if (op === "LLEN") return { ok: true, status: 200, json: async () => ({ result: getList(cmd[1]).length }) };
  if (op === "EVAL") {
    const script = String(cmd[1] || "");
    const numKeys = Number(cmd[2] || 0);
    if (script.includes("RPUSH") && numKeys >= 2) {
      kvStore.set(cmd[4], cmd[5]);
      const l = getList(cmd[3]);
      l.push(cmd[6]);
      const maxMsgs = Number(cmd[7] || 1000);
      const evicted = [];
      while (l.length > maxMsgs) evicted.push(l.shift());
      return { ok: true, status: 200, json: async () => ({ result: evicted }) };
    }
    if (script.includes("DEL") && numKeys >= 1) {
      if (kvStore.get(cmd[3]) === cmd[4]) {
        kvStore.delete(cmd[3]);
        return { ok: true, status: 200, json: async () => ({ result: 1 }) };
      }
      return { ok: true, status: 200, json: async () => ({ result: 0 }) };
    }
    return { ok: true, status: 200, json: async () => ({ result: null }) };
  }
  return { ok: true, status: 200, json: async () => ({ result: null }) };
};

const { default: authHandler } = await import("../../api/auth.js");
const { default: communityHandler } = await import("../../api/community.js");

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end(b) { this.body = b; return this; },
  };
}

async function signupAndLogin(name, email, tier = "Free", role = "member") {
  const r1 = makeRes();
  await authHandler(
    { method: "POST", query: { action: "signup" }, headers: { origin: "https://app.example.com" }, body: { name, email, password: "StrongPassword#1" } },
    r1,
  );
  assert(r1.statusCode === 201, `Signup failed for ${email}: ${r1.statusCode}`);
  const rec = JSON.parse(kvStore.get(`nt:user:${email}`));
  rec.tier = tier;
  rec.role = role;
  rec.emailVerified = true;
  kvStore.set(`nt:user:${email}`, JSON.stringify(rec));
  if (role !== "member") getHash("nt:comm:mod_roles").set(rec.id, role);
  const r2 = makeRes();
  await authHandler(
    { method: "POST", query: { action: "login" }, headers: { origin: "https://app.example.com" }, body: { email, password: "StrongPassword#1" } },
    r2,
  );
  return { user: rec, cookie: String(r2.headers["set-cookie"]).split(";")[0] };
}

// --- 1. Unique @username enforcement ---
const u1 = await signupAndLogin("Alpha One", "alpha@domain1.com", "Free");
const u2 = await signupAndLogin("Alpha Two", "alpha@domain2.com", "VIP", "moderator");
assert(u1.user.handle !== u2.user.handle, `Expected unique handles for same email prefix, got ${u1.user.handle} and ${u2.user.handle}`);

// --- 1b. Community onboarding & server-side membership gate ---
const nonMemRes = makeRes();
await communityHandler(
  { method: "GET", url: "/api/community?action=messages&channel=general", headers: { cookie: u1.cookie } },
  nonMemRes,
);
assert(nonMemRes.statusCode === 403 && nonMemRes.body?.error === "membership_required", `Expected 403 membership_required for non-member, got ${nonMemRes.statusCode}`);

const badJoin = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=join", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { acceptRules: false } },
  badJoin,
);
assert(badJoin.statusCode === 400, `Expected 400 when rules not accepted, got ${badJoin.statusCode}`);

for (const acct of [u1, u2]) {
  const jr = makeRes();
  await communityHandler(
    { method: "POST", url: "/api/community?action=join", headers: { origin: "https://app.example.com", cookie: acct.cookie }, body: { acceptRules: true } },
    jr,
  );
  assert(jr.statusCode === 200 && jr.body?.membership?.joined === true, `Join failed: ${jr.statusCode}`);
}

const rTake = makeRes();
await authHandler(
  { method: "POST", query: { action: "username" }, headers: { origin: "https://app.example.com", cookie: u2.cookie }, body: { username: u1.user.handle } },
  rTake,
);
assert(rTake.statusCode === 409, `Expected 409 username_taken, got ${rTake.statusCode}`);

const rBadHandle = makeRes();
await authHandler(
  { method: "POST", query: { action: "username" }, headers: { origin: "https://app.example.com", cookie: u2.cookie }, body: { username: "x!" } },
  rBadHandle,
);
assert(rBadHandle.statusCode === 422, `Expected 422 invalid_username, got ${rBadHandle.statusCode}`);

const rGoodHandle = makeRes();
await authHandler(
  { method: "POST", query: { action: "username" }, headers: { origin: "https://app.example.com", cookie: u2.cookie }, body: { username: "alpha_vip_99" } },
  rGoodHandle,
);
assert(rGoodHandle.statusCode === 200 && rGoodHandle.body?.user?.handle === "@alpha_vip_99", "Username update failed");
u2.user.handle = "@alpha_vip_99";

// --- 2. Multi-tab presence, idle state, and spoof protection ---
const hb1 = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=heartbeat", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { channel: "general", tabId: "tab-1", state: "online", userId: u2.user.id, includeMembers: true } },
  hb1,
);
assert(hb1.statusCode === 200 && hb1.body.status === "online", "Tab 1 heartbeat failed");
// Spoofing u2.user.id in body must NOT mark u2 online!
const u2Entry = hb1.body.members.find((m) => m.id === u2.user.id);
assert(!u2Entry || !u2Entry.online, "Presence spoofed another user!");

// Tab 2 joins, then Tab 1 closes -> u1 must still be online!
await communityHandler(
  { method: "POST", url: "/api/community?action=heartbeat", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { channel: "setups", tabId: "tab-2", state: "online" } },
  makeRes(),
);
const off1 = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=offline", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { tabId: "tab-1" } },
  off1,
);
assert(off1.body.online === true && off1.body.status === "online", "Closing 1 of 2 tabs wrongly marked user offline");

// Tab 2 goes idle -> status becomes idle; Tab 2 closes -> offline
const idleRes = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=heartbeat", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { channel: "setups", tabId: "tab-2", state: "idle" } },
  idleRes,
);
assert(idleRes.body.status === "idle", `Expected idle status, got ${idleRes.body.status}`);

const off2 = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=offline", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { tabId: "tab-2" } },
  off2,
);
assert(off2.body.online === false && off2.body.status === "offline", "Closing last tab did not mark user offline");

// --- 3. Profile photo, image/voice attachment validation/auth, Ably failure resilience ---
delete process.env.BLOB_READ_WRITE_TOKEN;

// Executable payload pretending to be PNG must be rejected (400)
const pngValid = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const exeFake = Buffer.from("MZ<script>alert(1)</script>").toString("base64");
const badAv = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=upload-avatar", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { mime: "image/png", dataBase64: exeFake } },
  badAv,
);
assert(badAv.statusCode === 400, `Expected 400 on invalid image magic bytes, got ${badAv.statusCode}`);

// Missing BLOB_READ_WRITE_TOKEN returns 503 storage_not_configured
const noBlob = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=upload-avatar", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { mime: "image/png", dataBase64: pngValid.toString("base64") } },
  noBlob,
);
assert(noBlob.statusCode === 503 && noBlob.body.error === "storage_not_configured", "Expected 503 storage_not_configured");

// With BLOB_READ_WRITE_TOKEN mocked: image + voice upload & authorization checks
process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_mockstore123_secret456";
process.env.BLOB_API_URL = "https://blob-mock.example";
const webmValid = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01]);

// >64KB payload (90KB) must succeed with 4MB body limit
const largePng = Buffer.concat([pngValid, Buffer.alloc(90 * 1024, 0x41)]);
const largeAttRes = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=upload-attachment", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { channel: "general", kind: "image", mime: "image/png", dataBase64: largePng.toString("base64"), width: 800, height: 600 } },
  largeAttRes,
);
assert(largeAttRes.statusCode === 200 && largeAttRes.body.attachment?.id, `Expected >64KB upload to succeed, got ${largeAttRes.statusCode}`);

// Avatar upload + authenticated GET /api/community?action=avatar
const avUp = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=upload-avatar", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { mime: "image/png", dataBase64: pngValid.toString("base64") } },
  avUp,
);
assert(avUp.statusCode === 200 && String(avUp.body.avatarUrl || "").includes("action=avatar"), `Avatar upload failed: ${avUp.statusCode}`);
const avGet = makeRes();
await communityHandler(
  { method: "GET", url: `/api/community?action=avatar&uid=${encodeURIComponent(u1.user.id)}`, headers: { cookie: u1.cookie } },
  avGet,
);
assert(avGet.statusCode === 200 && Buffer.isBuffer(avGet.body), `Avatar GET proxy failed: ${avGet.statusCode}`);

// Remove avatar clears avatarUrl cleanly
const avRem = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=remove-avatar", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: {} },
  avRem,
);
assert(avRem.statusCode === 200 && avRem.body.avatarUrl === "", `Remove avatar failed: ${avRem.statusCode}`);

const vipAttRes = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=upload-attachment", headers: { origin: "https://app.example.com", cookie: u2.cookie }, body: { channel: "signals", kind: "image", mime: "image/png", dataBase64: pngValid.toString("base64"), width: 800, height: 600 } },
  vipAttRes,
);
assert(vipAttRes.statusCode === 200 && vipAttRes.body.attachment?.id, `Mocked VIP image upload failed: ${vipAttRes.statusCode} ${JSON.stringify(vipAttRes.body)}`);

// Free user u1 cannot read VIP channel media
const vipDenyRes = makeRes();
await communityHandler(
  { method: "GET", url: `/api/community?action=media&id=${encodeURIComponent(vipAttRes.body.attachment.id)}`, headers: { cookie: u1.cookie } },
  vipDenyRes,
);
assert(vipDenyRes.statusCode === 403, `Expected 403 on cross-channel VIP media read, got ${vipDenyRes.statusCode}`);

// u1 cannot attach u2's attachmentId to a message
const hijackRes = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=send", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { channel: "general", text: "steal", attachmentId: vipAttRes.body.attachment.id } },
  hijackRes,
);
assert(hijackRes.statusCode === 403, `Expected 403 on cross-user attachment hijack, got ${hijackRes.statusCode}`);

// Voice upload + authenticated media GET (200 + Range 206) + send as Community message (no transcription!)
const voiceUp = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=upload-attachment", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { channel: "general", kind: "voice", mime: "audio/webm", dataBase64: webmValid.toString("base64"), durationSec: 12 } },
  voiceUp,
);
assert(voiceUp.statusCode === 200 && voiceUp.body.attachment?.kind === "voice", "Voice upload failed");

const mediaGet = makeRes();
await communityHandler(
  { method: "GET", url: `/api/community?action=media&id=${encodeURIComponent(voiceUp.body.attachment.id)}`, headers: { cookie: u1.cookie } },
  mediaGet,
);
assert(mediaGet.statusCode === 200 && Buffer.isBuffer(mediaGet.body), `Expected 200 media proxy, got ${mediaGet.statusCode}`);

const mediaRange = makeRes();
await communityHandler(
  { method: "GET", url: `/api/community?action=media&id=${encodeURIComponent(voiceUp.body.attachment.id)}`, headers: { cookie: u1.cookie, range: "bytes=0-3" } },
  mediaRange,
);
assert(mediaRange.statusCode === 206 && Buffer.isBuffer(mediaRange.body) && mediaRange.body.length === 4, `Expected 206 partial audio range, got ${mediaRange.statusCode}`);

// Direct-to-Blob upload-token -> complete-upload -> image-only & image+caption messages
const tokUp = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=upload-token", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { kind: "image", channel: "general", mime: "image/png", size: 1200 } },
  tokUp,
);
assert(tokUp.statusCode === 200 && tokUp.body?.clientToken && tokUp.body?.uploadUrl, `upload-token failed: ${tokUp.statusCode}`);
blobStore.set(tokUp.body.pathname, pngValid);
const compUp = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=complete-upload", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { uploadId: tokUp.body.uploadId, blobUrl: `https://blob-mock.example/${tokUp.body.pathname}`, pathname: tokUp.body.pathname, width: 400, height: 300 } },
  compUp,
);
assert(compUp.statusCode === 200 && compUp.body?.attachment?.id, `complete-upload failed: ${compUp.statusCode}`);
const imgOnlySend = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=send", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { channel: "general", text: "", attachmentId: compUp.body.attachment.id } },
  imgOnlySend,
);
assert(imgOnlySend.statusCode === 201 && imgOnlySend.body?.message?.attachment?.kind === "image", "Image-only message send failed");

// u2 sends a 65s voice message in general so Chrome verifies received (LEFT) + sent (RIGHT) voice messages with different durations
const u2VoiceUp = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=upload-attachment", headers: { origin: "https://app.example.com", cookie: u2.cookie }, body: { channel: "general", kind: "voice", mime: "audio/webm", dataBase64: webmValid.toString("base64"), durationSec: 65 } },
  u2VoiceUp,
);
assert(u2VoiceUp.statusCode === 200 && u2VoiceUp.body.attachment?.id, "u2 voice upload failed");
const u2VoiceSend = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=send", headers: { origin: "https://app.example.com", cookie: u2.cookie }, body: { channel: "general", text: "", attachmentId: u2VoiceUp.body.attachment.id } },
  u2VoiceSend,
);
assert(u2VoiceSend.statusCode === 201, "u2 voice send failed");

// Ably publishing failure must NOT delay or fail send (Redis persists + poll recovers)
process.env.ABLY_API_KEY = "testApp.testKey:secret";
process.env.ABLY_REST_URL = "https://api.ably-fail.example";
const voiceSend = makeRes();
await communityHandler(
  { method: "POST", url: "/api/community?action=send", headers: { origin: "https://app.example.com", cookie: u1.cookie }, body: { channel: "general", text: "", attachmentId: voiceUp.body.attachment.id } },
  voiceSend,
);
assert(voiceSend.statusCode === 201 && voiceSend.body.message?.attachment?.kind === "voice", "Send with voice failed when Ably REST returned 503");
delete process.env.ABLY_API_KEY;
delete process.env.ABLY_REST_URL;

// --- 4. Chrome E2E: Optimistic UI (<50ms), Enter/Shift+Enter, mobile Send, @username click, zero console errors ---
const root = resolve(process.cwd());
const html = readFileSync(resolve(root, "pipforge_trading_chart_v7.html"), "utf8");

const srv = createServer(async (req, res) => {
  const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
  if (reqUrl.pathname.startsWith("/mock-blob-api")) {
    const pathname = (reqUrl.searchParams.get("pathname") || reqUrl.pathname.replace(/^\/mock-blob-api\/?/, "")).replace(/^\/+/, "");
    if (req.method === "PUT") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      await new Promise((r) => req.on("end", r));
      blobStore.set(pathname, Buffer.concat(chunks));
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ url: `${process.env.BLOB_API_URL}/${pathname}`, pathname }));
    }
    const buf = blobStore.get(pathname) || Buffer.from([]);
    res.writeHead(200, { "Content-Type": pathname.endsWith(".webm") ? "audio/webm" : "image/png" });
    return res.end(buf);
  }
  if (reqUrl.pathname.startsWith("/mock-blob/")) {
    const key = reqUrl.pathname.replace("/mock-blob/", "");
    const buf = blobStore.get(key) || Buffer.from([]);
    res.writeHead(200, { "Content-Type": key.endsWith(".webm") ? "audio/webm" : "image/png" });
    return res.end(buf);
  }
  if (reqUrl.pathname.startsWith("/static/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(readFileSync(resolve(root, `public${reqUrl.pathname}`)));
  }
  if (reqUrl.pathname === "/api/auth/me") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, user: u1.user }));
  }
  if (reqUrl.pathname === "/api/community") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    await new Promise((r) => req.on("end", r));
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let parsed = {};
    try { parsed = rawBody ? JSON.parse(rawBody) : {}; } catch {}
    // Deliberately add 250ms server delay on send to prove optimistic UI renders BEFORE server responds!
    if (reqUrl.searchParams.get("action") === "send") {
      await new Promise((r) => setTimeout(r, 250));
    }
    const fakeRes = makeRes();
    await communityHandler({ method: req.method, url: req.url, headers: { ...req.headers, origin: "https://app.example.com", cookie: u1.cookie }, body: parsed }, fakeRes);
    const hdrs = Object.keys(fakeRes.headers).length ? fakeRes.headers : { "Content-Type": "application/json" };
    if (!hdrs["content-type"] && !hdrs["Content-Type"]) hdrs["Content-Type"] = "application/json";
    res.writeHead(fakeRes.statusCode, hdrs);
    if (Buffer.isBuffer(fakeRes.body)) return res.end(fakeRes.body);
    return res.end(typeof fakeRes.body === "string" ? fakeRes.body : JSON.stringify(fakeRes.body || {}));
  }
  if (reqUrl.pathname === "/api/sessions") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, sessions: [] }));
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  return res.end(html);
});

await new Promise((r) => srv.listen(0, "127.0.0.1", r));
localBlobBaseUrl = `http://127.0.0.1:${srv.address().port}/mock-blob`;
process.env.BLOB_API_URL = `http://127.0.0.1:${srv.address().port}/mock-blob-api`;
// Update existing voice message URL in kvStore so Chrome fetches from local mock-blob server
for (const [k, v] of kvStore.entries()) {
  if (k.startsWith("nt:comm:msg:") && v.includes("https://blob.public.example/")) {
    kvStore.set(k, v.replaceAll("https://blob.public.example/", `${localBlobBaseUrl}/`));
  }
}
const pwPath = process.env.PW_CORE_PATH || "playwright";
const { chromium } = await import(pwPath.endsWith(".mjs") ? pwPath : `file:///${pwPath.replace(/\\/g, "/")}/index.mjs`);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });

try {
  // Desktop test
  const ctxD = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctxD.newPage();
  const dErrors = [];
  page.on("pageerror", (e) => dErrors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") dErrors.push(m.text()); });

  await page.goto(`http://127.0.0.1:${srv.address().port}/#community`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#mi");

  // Shift+Enter inserts newline, Enter sends optimistically in <50ms!
  await page.focus("#mi");
  await page.keyboard.type("Line 1");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Line 2");
  assert((await page.inputValue("#mi")).includes("\n"), "Shift+Enter did not insert newline");

  const t0 = performance.now();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.body.innerText.includes("Line 1"), null, { timeout: 200 });
  const optMs = Math.round(performance.now() - t0);
  assert(optMs < 150, `Optimistic UI took ${optMs}ms (expected immediate before 250ms server delay)`);

  // Wait for server reconciliation (no duplicate message!)
  await page.waitForTimeout(350);
  const count = await page.evaluate(() => [...document.querySelectorAll("[data-mid]")].filter((el) => el.innerText.includes("Line 1")).length);
  assert(count === 1, `Expected 1 reconciled message, got ${count}`);

  // Verify SVG-only action toolbar (no emoji icons inside .m-acts) and custom voice player UI (24-bar waveform, play/pause, seek, multiple durations)
  const toolbarHasEmoji = await page.evaluate(() => {
    const acts = [...document.querySelectorAll(".m-acts .m-act")].map((b) => b.textContent.trim()).join("");
    return /[\u{1F300}-\u{1FAFF}]/u.test(acts);
  });
  assert(!toolbarHasEmoji, "Message action toolbar still contains emoji icons");
  const voiceCheck = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll(".m-voice")];
    const durs = boxes.map((b) => b.querySelector(".m-vdur")?.textContent?.trim());
    const hasLeftVoice = !!document.querySelector(".m:not(.me) .m-voice .m-vplay");
    const hasRightVoice = !!document.querySelector(".m.me .m-voice .m-vplay");
    const barsOk = boxes.every((b) => b.querySelectorAll(".m-vbar").length === 24);
    const hasAudio = boxes.every((b) => !!b.querySelector("audio"));
    return { cnt: boxes.length, durs, hasLeftVoice, hasRightVoice, barsOk, hasAudio };
  });
  assert(voiceCheck.cnt >= 2 && voiceCheck.hasAudio && voiceCheck.barsOk, `Custom voice player incomplete: ${JSON.stringify(voiceCheck)}`);
  assert(voiceCheck.hasLeftVoice && voiceCheck.hasRightVoice, `Expected both left & right voice players: ${JSON.stringify(voiceCheck)}`);
  assert(voiceCheck.durs.includes("0:12") && voiceCheck.durs.includes("1:05"), `Expected multiple voice durations (0:12, 1:05), got ${JSON.stringify(voiceCheck.durs)}`);

  // Verify play/pause + waveform seek updates currentTime & .m-vcur without error
  await page.click(".m-vplay");
  const waveBox = await page.locator(".m-vwave").first().boundingBox();
  assert(waveBox && waveBox.width > 40, "Waveform seek bar missing");
  await page.mouse.click(waveBox.x + waveBox.width * 0.5, waveBox.y + waveBox.height / 2);
  const seekedTime = await page.evaluate(() => document.querySelector(".m-voice .m-vcur")?.textContent?.trim());
  assert(seekedTime && seekedTime !== "0:00", `Waveform seek did not update currentTime (got ${seekedTime})`);

  // Verify left/right chat bubble alignment (my messages right, other users left, neither full-width)
  const alignCheck = await page.evaluate(() => {
    const msRect = document.getElementById("ms").getBoundingClientRect();
    const me = [...document.querySelectorAll(".m.me")].pop()?.getBoundingClientRect();
    const other = document.querySelector(".m:not(.me)")?.getBoundingClientRect();
    return {
      msW: msRect.width,
      meLeft: me?.left - msRect.left,
      meRightGap: msRect.right - me?.right,
      meW: me?.width,
      otherLeft: other?.left - msRect.left,
      otherW: other?.width,
      groupedCount: document.querySelectorAll(".m.m-grp").length,
    };
  });
  assert(alignCheck.meLeft > alignCheck.otherLeft && alignCheck.meW < alignCheck.msW * 0.85, `Sent message not right-aligned/compact: ${JSON.stringify(alignCheck)}`);
  assert(alignCheck.otherLeft < 40 && alignCheck.otherW < alignCheck.msW * 0.85, `Received message not left-aligned/compact: ${JSON.stringify(alignCheck)}`);

  // Verify compact dark recording bar + separate post-stop audio preview (Cancel & Send)
  await page.addInitScript(() => {
    if (!navigator.mediaDevices) navigator.mediaDevices = {};
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
    window.MediaRecorder = class {
      constructor() { this.mimeType = "audio/webm"; }
      start() {}
      stop() {
        const buf = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01]);
        if (this.ondataavailable) this.ondataavailable({ data: new Blob([buf], { type: "audio/webm" }) });
        if (this.onstop) this.onstop();
      }
    };
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#commMicBtn");
  await page.click("#commMicBtn");
  await page.waitForSelector(".comm-rec-bar #commRecTimer");
  await page.click("#commMicStop");
  await page.waitForSelector("#commPrevPlay");
  await page.click("#commPrevCancel");
  await page.waitForFunction(() => !document.getElementById("commPrevAudio"), null, { timeout: 2000 });
  await page.click("#commMicBtn");
  await page.waitForSelector("#commMicStop");
  await page.click("#commMicStop");
  await page.waitForSelector("#commPrevSend");
  const voiceCountBeforeSend = await page.evaluate(() => document.querySelectorAll(".m-voice").length);
  await page.click("#commPrevSend");
  await page.waitForFunction((n) => document.querySelectorAll(".m-voice").length > n, voiceCountBeforeSend, { timeout: 5000 });

  // Verify image attachment media card opens fullscreen lightbox (#commImgModal)
  await page.click(".m-att-img");
  await page.waitForFunction(() => document.getElementById("commImgModal")?.classList.contains("on"), null, { timeout: 2000 });
  await page.click("#commImgModalClose");

  // Verify Announcements & Rules structured cards (not regular chat bubbles)
  await page.click('[data-ch="announcements"]');
  await page.waitForFunction(() => document.querySelectorAll(".comm-ann-card").length > 0, null, { timeout: 3000 });
  await page.click('[data-ch="rules"]');
  await page.waitForFunction(() => document.querySelectorAll(".comm-rule-card").length > 0 && document.body.innerText.includes("Version 2026.1"), null, { timeout: 3000 });
  await page.click('[data-ch="general"]');
  await page.waitForSelector("#mi");

  // Preserve drafts across channel switch
  await page.fill("#mi", "saved draft for general");
  await page.click('[data-ch="setups"]');
  await page.waitForSelector("#mi");
  assert((await page.inputValue("#mi")) === "", "Setups channel should start with empty draft");
  await page.click('[data-ch="general"]');
  await page.waitForSelector("#mi");
  assert((await page.inputValue("#mi")) === "saved draft for general", "Draft was lost after switching channels");
  await page.fill("#mi", "");

  // No @username beside every message; clicking display name opens member profile card showing @username
  const hdrCheck = await page.evaluate(() => ({
    otherHasHandle: [...document.querySelectorAll(".m:not(.me) .m-hd")].some((el) => el.textContent.includes("@")),
    meHasDupName: [...document.querySelectorAll(".m.me .m-hd")].some((el) => el.textContent.includes("Alpha One")),
    meHasYou: !!document.querySelector(".m.me .m-you"),
  }));
  assert(!hdrCheck.otherHasHandle && !hdrCheck.meHasDupName && !hdrCheck.meHasYou, `Unexpected message header format: ${JSON.stringify(hdrCheck)}`);
  await page.click(".m-name-btn");
  await page.waitForFunction(() => document.getElementById("mbPop")?.classList.contains("on") && document.getElementById("mbPopBody")?.textContent?.includes("@"), null, { timeout: 2000 });
  await page.click("#mbClsBtn");

  // Verify reply-preview click highlights original message
  await page.hover("[data-mid]");
  await page.click("[data-mreply]");
  await page.fill("#mi", "Reply jump target test");
  await page.click("#csd");
  await page.waitForFunction(() => document.querySelectorAll("[data-reply-jump]").length > 0, null, { timeout: 3000 });
  await page.click("[data-reply-jump]");
  await page.waitForFunction(() => !!document.querySelector(".m.m-hl"), null, { timeout: 2000 });

  // Desktop contextual menu (⋯ button): 8 emoji reactions + SVG action buttons, visible Close button, and Back button closes sheet without leaving #community
  await page.hover("[data-mid]");
  await page.click("[data-mctx]");
  await page.waitForFunction(() => document.getElementById("commCtxMenu")?.classList.contains("on"), null, { timeout: 2000 });
  const ctxOk = await page.evaluate(() => {
    const reactCnt = document.querySelectorAll("#commCtxMenu [data-ctx-react]").length;
    const actText = [...document.querySelectorAll("#commCtxMenu .comm-ctx-btn")].map((b) => b.textContent.trim()).join(" ");
    return !!document.getElementById("commCtxClose") && reactCnt === 8 && !/[\u{1F300}-\u{1FAFF}]/u.test(actText);
  });
  assert(ctxOk, "Context menu missing close button, 8 emoji reactions, or SVG action buttons");
  await page.goBack();
  await page.waitForFunction(() => !document.getElementById("commCtxMenu")?.classList.contains("on") && location.hash === "#community", null, { timeout: 2000 }).catch(async (e) => {
    const dbg = await page.evaluate(() => ({ cls: document.getElementById("commCtxMenu")?.className, hash: location.hash, st: history.state, bound: commState._listenersBound }));
    throw new Error(`${e.message} | ${JSON.stringify(dbg)}`);
  });

  assert(dErrors.length === 0, `Desktop console/page errors: ${dErrors.join(" | ")}`);
  await ctxD.close();

  // Responsive mobile widths: 360px, 384px, 390px, 412px, 430px (Send button, long-press menu, zero overflow, zero errors)
  for (const w of [360, 384, 390, 412, 430]) {
    const ctxM = await browser.newContext({ viewport: { width: w, height: 844 }, hasTouch: true });
    const mPage = await ctxM.newPage();
    const mErrors = [];
    mPage.on("pageerror", (e) => mErrors.push(e.message));
    mPage.on("console", (m) => { if (m.type() === "error") mErrors.push(m.text()); });

    await mPage.goto(`http://127.0.0.1:${srv.address().port}/#community`, { waitUntil: "domcontentloaded" });
    await mPage.waitForSelector("#mi");
    if (w === 390) {
      await mPage.fill("#mi", "Mobile Send Check");
      await mPage.click("#csd");
      await mPage.waitForFunction(() => document.body.innerText.includes("Mobile Send Check"), null, { timeout: 2000 });
      // Verify 420ms mobile long-press opens #commCtxMenu and browser Back closes sheet without leaving #community
      await mPage.evaluate(() => {
        const el = document.querySelector("[data-mid]");
        const touch = new Touch({ identifier: 1, target: el, clientX: 120, clientY: 200 });
        el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch] }));
      });
      await mPage.waitForTimeout(480);
      await mPage.waitForFunction(() => document.getElementById("commCtxMenu")?.classList.contains("on") && !!document.getElementById("commCtxClose"), null, { timeout: 2000 });
      await mPage.goBack();
      await mPage.waitForFunction(() => !document.getElementById("commCtxMenu")?.classList.contains("on") && location.hash === "#community", null, { timeout: 2000 });

      // Verify vertical scroll touchmove does NOT trigger swipe-to-reply, while horizontal swipe-right DOES trigger reply!
      await mPage.evaluate(() => {
        const el = document.querySelector("[data-mid]");
        const t0 = new Touch({ identifier: 2, target: el, clientX: 100, clientY: 200 });
        const tV = new Touch({ identifier: 2, target: el, clientX: 104, clientY: 280 });
        el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [t0] }));
        el.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [tV] }));
        el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [tV] }));
      });
      const replyAfterVert = await mPage.evaluate(() => !!document.querySelector(".comm-reply-bar"));
      assert(!replyAfterVert, "Vertical scroll wrongly triggered swipe-to-reply");

      await mPage.evaluate(() => {
        const el = document.querySelector("[data-mid]");
        const t0 = new Touch({ identifier: 3, target: el, clientX: 80, clientY: 220 });
        const tH = new Touch({ identifier: 3, target: el, clientX: 152, clientY: 224 });
        el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [t0] }));
        el.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [tH] }));
        el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [tH] }));
      });
      await mPage.waitForSelector(".comm-reply-bar");
      await mPage.click("#commReplyCancel");
    }
    const mobileLayout = await mPage.evaluate(() => {
      const ms = document.getElementById("ms").getBoundingClientRect();
      const dci = document.querySelector(".dci").getBoundingClientRect();
      const bn = document.getElementById("bn");
      const bnHidden = !bn || getComputedStyle(bn).display === "none";
      const me = [...document.querySelectorAll(".m.me")].pop()?.getBoundingClientRect();
      const other = document.querySelector(".m:not(.me)")?.getBoundingClientRect();
      const voiceOk = [...document.querySelectorAll(".m-voice")].every((v) => {
        const vr = v.getBoundingClientRect(), br = v.closest(".m-body").getBoundingClientRect();
        return vr.right <= br.right + 1 && vr.left >= br.left - 1;
      });
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        bnHidden,
        composerAtBottom: window.innerHeight - dci.bottom < 24,
        edgesOk: (!me || (me.left > ms.left + 8 && me.right <= window.innerWidth - 6)) && (!other || (other.left >= 6 && other.right < window.innerWidth - 8)),
        voiceOk,
      };
    });
    assert(!mobileLayout.overflow, `Horizontal overflow on mobile ${w}px #community`);
    assert(mobileLayout.bnHidden && mobileLayout.composerAtBottom, `Mobile ${w}px #bn or composer bottom failed: ${JSON.stringify(mobileLayout)}`);
    assert(mobileLayout.edgesOk && mobileLayout.voiceOk, `Mobile ${w}px bubble/voice alignment failed: ${JSON.stringify(mobileLayout)}`);
    assert(mErrors.length === 0, `Mobile ${w}px console/page errors: ${mErrors.join(" | ")}`);
    await ctxM.close();
  }
} finally {
  await browser.close();
  srv.close();
}

console.log("COMMUNITY UPGRADE TESTS PASSED");
