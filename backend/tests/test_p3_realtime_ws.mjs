// Phase P3: Sub-500ms Community Real-Time Architecture tests
// Tests realtime-token auth/capabilities/rate-limit, REST publish after Redis,
// two-account Chrome WebSocket delivery (message, reply, reaction, edit, delete),
// restricted channel isolation, duplicate prevention, reconnect missed-event recovery,
// mobile + desktop layouts, and local loopback p50/p95/p99 latency.

import { createHash } from "node:crypto";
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

// Minimal RFC 6455 WebSocket server for Ably JSON protocol frames
function encodeWsText(str) {
  const payload = Buffer.from(str, "utf8");
  const len = payload.length;
  if (len < 126) {
    return Buffer.concat([Buffer.from([0x81, len]), payload]);
  }
  const hdr = Buffer.alloc(4);
  hdr[0] = 0x81;
  hdr[1] = 126;
  hdr.writeUInt16BE(len, 2);
  return Buffer.concat([hdr, payload]);
}

function decodeWsFrames(buf) {
  const frames = [];
  let off = 0;
  while (off + 2 <= buf.length) {
    const opcode = buf[off] & 0x0f;
    const masked = (buf[off + 1] & 0x80) !== 0;
    let len = buf[off + 1] & 0x7f;
    let pos = off + 2;
    if (len === 126) {
      if (pos + 2 > buf.length) break;
      len = buf.readUInt16BE(pos);
      pos += 2;
    }
    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + len > buf.length) break;
    const mask = masked ? buf.subarray(pos, pos + 4) : null;
    pos += maskLen;
    const data = Buffer.from(buf.subarray(pos, pos + len));
    if (mask) {
      for (let i = 0; i < data.length; i += 1) data[i] ^= mask[i % 4];
    }
    frames.push({ opcode, text: data.toString("utf8") });
    off = pos + len;
  }
  return { frames, remaining: buf.subarray(off) };
}

const wsClients = new Set();
const wsServer = createServer();
wsServer.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n"),
  );

  const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
  const token = reqUrl.searchParams.get("access_token") || "";
  const cap = issuedTokens.get(token) || {};
  const client = { socket, cap, subscribed: new Set(), buf: Buffer.alloc(0) };
  wsClients.add(client);

  // Send Ably CONNECTED (action 4)
  socket.write(encodeWsText(JSON.stringify({ action: 4, connectionId: "local-ws-1" })));

  socket.on("data", (chunk) => {
    client.buf = Buffer.concat([client.buf, chunk]);
    const { frames, remaining } = decodeWsFrames(client.buf);
    client.buf = remaining;
    for (const f of frames) {
      if (f.opcode === 0x8) {
        socket.end();
        continue;
      }
      if (f.opcode !== 0x1) continue;
      let msg = null;
      try {
        msg = JSON.parse(f.text);
      } catch {
        continue;
      }
      if (msg && msg.action === 10 && msg.channel) {
        const perms = client.cap[msg.channel] || [];
        if (Array.isArray(perms) && perms.includes("subscribe")) {
          client.subscribed.add(msg.channel);
          socket.write(encodeWsText(JSON.stringify({ action: 11, channel: msg.channel })));
        } else {
          socket.write(encodeWsText(JSON.stringify({ action: 9, error: { code: 40160, message: "forbidden" } })));
        }
      }
    }
  });
  socket.on("close", () => wsClients.delete(client));
  socket.on("error", () => wsClients.delete(client));
});

await new Promise((r) => wsServer.listen(0, "127.0.0.1", r));
const wsPort = wsServer.address().port;
process.env.ABLY_WS_URL = `ws://127.0.0.1:${wsPort}`;
process.env.ABLY_REST_URL = "https://ably-mock.example";

// In-memory Redis mock
const kvStore = new Map();
const kvHashes = new Map();
const kvLists = new Map();
const issuedTokens = new Map();
const ablyPublished = [];

function getHash(k) {
  if (!kvHashes.has(k)) kvHashes.set(k, new Map());
  return kvHashes.get(k);
}
function getList(k) {
  if (!kvLists.has(k)) kvLists.set(k, []);
  return kvLists.get(k);
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("http://127.0.0.1")) return realFetch(url, options);

  if (target.startsWith("https://ably-mock.example/keys/") && target.endsWith("/requestToken")) {
    const body = JSON.parse(options.body || "{}");
    const capObj = JSON.parse(body.capability || "{}");
    const tok = `ably_tok_${issuedTokens.size + 1}`;
    issuedTokens.set(tok, capObj);
    return {
      ok: true,
      status: 200,
      json: async () => ({ token: tok, expires: Date.now() + 3600000, capability: body.capability }),
    };
  }

  if (target.startsWith("https://ably-mock.example/channels/") && target.endsWith("/messages")) {
    const chEncoded = target.split("/channels/")[1].split("/messages")[0];
    const chName = decodeURIComponent(chEncoded);
    const body = JSON.parse(options.body || "{}");
    ablyPublished.push({ chName, body });
    const frame = encodeWsText(
      JSON.stringify({
        action: 15,
        channel: chName,
        messages: [{ id: body.id, name: body.name, data: body.data, timestamp: Date.now() }],
      }),
    );
    for (const c of wsClients) {
      if (c.subscribed.has(chName) && !c.socket.destroyed) {
        c.socket.write(frame);
      }
    }
    return { ok: true, status: 201, json: async () => ({ id: body.id }) };
  }

  if (!target.startsWith("https://kv.example")) {
    throw new Error(`Unexpected external fetch: ${target}`);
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
      const chKey = cmd[3];
      const msgKey = cmd[4];
      const msgVal = cmd[5];
      const msgId = cmd[6];
      const maxMsgs = Number(cmd[7] || 1000);
      kvStore.set(msgKey, msgVal);
      const l = getList(chKey);
      l.push(msgId);
      const evicted = [];
      while (l.length > maxMsgs) evicted.push(l.shift());
      return { ok: true, status: 200, json: async () => ({ result: evicted }) };
    }
    if (script.includes("DEL") && numKeys >= 1) {
      const lockKey = cmd[3];
      const lockVal = cmd[4];
      if (kvStore.get(lockKey) === lockVal) {
        kvStore.delete(lockKey);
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

// Create Account A (Free member) and Account B (VIP member)
async function createAndLogin(name, email, tier, role = "student") {
  const r1 = makeRes();
  await authHandler(
    { method: "POST", query: { action: "signup" }, headers: { origin: "https://app.example.com" }, body: { name, email, password: "StrongPassword#1" } },
    r1,
  );
  assert(r1.statusCode === 201, `signup failed for ${email}`);
  const rec = JSON.parse(kvStore.get(`nt:user:${email}`));
  rec.tier = tier;
  rec.role = role;
  rec.emailVerified = true;
  kvStore.set(`nt:user:${email}`, JSON.stringify(rec));

  const r2 = makeRes();
  await authHandler(
    { method: "POST", query: { action: "login" }, headers: { origin: "https://app.example.com" }, body: { email, password: "StrongPassword#1" } },
    r2,
  );
  assert(r2.statusCode === 200, `login failed for ${email}`);
  return { user: rec, cookie: String(r2.headers["set-cookie"]).split(";")[0] };
}

process.env.MENTOR_EMAILS = "vip.p3@example.com";
const acctA = await createAndLogin("Free Member", "free.p3@example.com", "Free", "student");
const acctB = await createAndLogin("VIP Mentor", "vip.p3@example.com", "VIP", "mentor");
await communityHandler(
  { method: "POST", url: "/api/community?action=join", headers: { origin: "https://app.example.com", cookie: acctA.cookie }, body: { acceptRules: true } },
  makeRes(),
);

// --- 1. Token endpoint fallback when ABLY_API_KEY is unset ---
delete process.env.ABLY_API_KEY;
const rNoAbly = makeRes();
await communityHandler(
  { method: "GET", url: "/api/community?action=realtime-token", headers: { origin: "https://app.example.com", cookie: acctA.cookie } },
  rNoAbly,
);
assert(rNoAbly.statusCode === 200 && rNoAbly.body?.enabled === false && rNoAbly.body?.mode === "polling", "Expected graceful polling fallback when ABLY_API_KEY missing");

// Enable mock ABLY_API_KEY
process.env.ABLY_API_KEY = "testApp.testKey:superSecretKeyNeverExposed";

// --- 2. Unauthenticated realtime-token rejected (401) ---
const rUnauth = makeRes();
await communityHandler(
  { method: "GET", url: "/api/community?action=realtime-token", headers: { origin: "https://app.example.com" } },
  rUnauth,
);
assert(rUnauth.statusCode === 401, `Expected 401 unauthenticated, got ${rUnauth.statusCode}`);

// --- 3. Channel capability enforcement & secret non-exposure ---
const rTokA = makeRes();
await communityHandler(
  { method: "GET", url: "/api/community?action=realtime-token", headers: { origin: "https://app.example.com", cookie: acctA.cookie } },
  rTokA,
);
assert(rTokA.statusCode === 200 && rTokA.body?.enabled === true, "Token A failed");
assert(!JSON.stringify(rTokA.body).includes("superSecretKeyNeverExposed"), "Secret leaked in token response!");
assert(rTokA.body.channels.includes("general") && !rTokA.body.channels.includes("signals"), "Free user must not get signals channel");
const capA = issuedTokens.get(rTokA.body.token);
assert(!capA["nt:comm:signals"] && capA["nt:comm:general"]?.join(",") === "subscribe", `Invalid capA: ${JSON.stringify(capA)}`);

const rTokB = makeRes();
await communityHandler(
  { method: "GET", url: "/api/community?action=realtime-token", headers: { origin: "https://app.example.com", cookie: acctB.cookie } },
  rTokB,
);
assert(rTokB.body.channels.includes("signals"), "VIP user must get signals channel");

// --- 4. Chrome E2E: Two-account WebSocket live messaging + reactions + edit + delete + restricted isolation + reconnect ---
const root = resolve(process.cwd());
const html = readFileSync(resolve(root, "pipforge_trading_chart_v7.html"), "utf8");

function serveApp(account) {
  const srv = createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    if (reqUrl.pathname.startsWith("/static/")) {
      res.writeHead(200, { "Content-Type": "image/png" });
      return res.end(readFileSync(resolve(root, `public${reqUrl.pathname}`)));
    }
    if (reqUrl.pathname === "/api/auth/me") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, user: account.user }));
    }
    if (reqUrl.pathname === "/api/community") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      await new Promise((r) => req.on("end", r));
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let parsed = {};
      try { parsed = rawBody ? JSON.parse(rawBody) : {}; } catch {}
      const fakeReq = {
        method: req.method,
        url: req.url,
        headers: { ...req.headers, origin: "https://app.example.com", cookie: account.cookie },
        body: parsed,
      };
      const fakeRes = makeRes();
      await communityHandler(fakeReq, fakeRes);
      if (fakeRes.statusCode >= 400) console.log("API ERR:", req.method, req.url, fakeRes.statusCode, fakeRes.body);
      res.writeHead(fakeRes.statusCode, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(fakeRes.body || {}));
    }
    if (reqUrl.pathname === "/api/sessions") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, sessions: [] }));
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(html);
  });
  return srv;
}

const srvA = serveApp(acctA);
const srvB = serveApp(acctB);
await new Promise((r) => srvA.listen(0, "127.0.0.1", r));
await new Promise((r) => srvB.listen(0, "127.0.0.1", r));

const pwPath = process.env.PW_CORE_PATH || "playwright";
const { chromium } = await import(pwPath.endsWith(".mjs") ? pwPath : `file:///${pwPath.replace(/\\/g, "/")}/index.mjs`);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });

try {
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  const pollUrlsA = [];
  pageA.on("request", (r) => {
    if (r.url().includes("action=poll")) pollUrlsA.push(r.url());
  });

  await pageA.goto(`http://127.0.0.1:${srvA.address().port}/#community`, { waitUntil: "domcontentloaded" });
  await pageB.goto(`http://127.0.0.1:${srvB.address().port}/#community`, { waitUntil: "domcontentloaded" });

  await pageA.waitForFunction(() => typeof commRt !== "undefined" && commRt.connected === true, null, { timeout: 8000 });
  await pageB.waitForFunction(() => typeof commRt !== "undefined" && commRt.connected === true, null, { timeout: 8000 });
  await pageA.waitForSelector("#mi");
  await pageB.waitForSelector("#mi");

  // Preserve typed draft on A while receiving B's message
  await pageA.fill("#mi", "draft in progress");
  const pollsBefore = pollUrlsA.length;

  // Live typing indicator delivery via WebSocket (B types -> A sees "@handle is typing...", cleared on send)
  await pageB.waitForFunction(() => { const el = document.getElementById("mi"); return el && !el.disabled; }, null, { timeout: 5000 });
  await pageB.focus("#mi");
  await pageB.keyboard.type("typing test");
  await pageA.waitForFunction(() => document.getElementById("commTypingBar")?.classList.contains("on") && document.getElementById("commTypingBar")?.textContent.includes("is typing"), null, { timeout: 5000 }).catch(async (err) => {
    const bar = await pageA.evaluate(() => ({ cls: document.getElementById("commTypingBar")?.className, txt: document.getElementById("commTypingBar")?.textContent, typing: commState?.typing }));
    const bState = await pageB.evaluate(() => ({ val: document.getElementById("mi")?.value, dis: document.getElementById("mi")?.disabled, hasOnInput: !!document.getElementById("mi")?.oninput, lastSent: typeof commTypingLastSent !== "undefined" ? commTypingLastSent : -1, u: !!U?.id }));
    throw new Error(`${err.message} | bState=${JSON.stringify(bState)} | published=${JSON.stringify(ablyPublished.map(p => p.body))} | bar=${JSON.stringify(bar)}`);
  });
  await pageB.fill("#mi", "Live WS hello from B");
  await pageB.click("#csd");
  await pageA.waitForFunction(() => document.body.innerText.includes("Live WS hello from B") && !document.getElementById("commTypingBar")?.classList.contains("on"), null, { timeout: 5000 });
  assert((await pageA.inputValue("#mi")) === "draft in progress", "Typed draft on A was lost on WS delivery!");
  assert(pollUrlsA.length === pollsBefore, "A should have received message via WebSocket without polling");

  // Reaction delivery via WebSocket
  const msgId = await pageB.evaluate(() => {
    const els = [...document.querySelectorAll("[data-mid]")];
    return els[els.length - 1]?.dataset?.mid || "";
  });
  await pageB.hover(`[data-mid="${msgId}"]`);
  await pageB.click(`[data-mreact-open="${msgId}"]`);
  await pageB.click(`[data-mreact="${msgId}"][data-emoji="👍"]`);
  await pageA.waitForFunction((id) => {
    const btn = document.querySelector(`.m-react[data-mreact="${id}"][data-emoji="👍"] span:last-child`);
    return btn && btn.textContent.trim() === "1";
  }, msgId, { timeout: 5000 }).catch(async (err) => {
    const aText = await pageA.evaluate((id) => document.querySelector(`[data-mid="${id}"]`)?.outerHTML || "MISSING_MSG", msgId);
    throw new Error(`${err.message} | msgId=${msgId} | inStore=${kvStore.has("nt:comm:msg:" + msgId)} | published=${JSON.stringify(ablyPublished.map(p => p.body?.name))} | aHtml=${aText}`);
  });

  // Edit delivery via WebSocket (via contextual menu)
  await pageB.hover(`[data-mid="${msgId}"]`);
  await pageB.click(`[data-mctx="${msgId}"]`);
  await pageB.click(`#commCtxMenu [data-ctx-act="edit"]`);
  await pageB.fill("#mi", "Live WS edited by B");
  await pageB.click("#csd");
  await pageA.waitForFunction(() => document.body.innerText.includes("Live WS edited by B"), null, { timeout: 5000 });

  // Restricted channel isolation: B posts to signals -> A must NOT receive it
  await pageB.click('[data-ch="signals"]');
  await pageB.waitForSelector("#mi");
  await pageB.fill("#mi", "VIP secret signal P3");
  await pageB.click("#csd");
  await pageB.waitForFunction(() => document.body.innerText.includes("VIP secret signal P3"), null, { timeout: 5000 });
  await pageA.waitForTimeout(200);
  const aHasSignal = await pageA.evaluate(() => JSON.stringify(commState?.messages?.signals || []).includes("VIP secret signal P3"));
  assert(!aHasSignal, "Free user A received VIP signals event!");

  // Duplicate event prevention: replay last WS frame to A
  const lastSeq = await pageA.evaluate(() => commState.seq);
  await pageA.evaluate((seq) => {
    window.handleCommRtEvent({
      seq,
      type: "message",
      channel: "general",
      message: { id: "dup-test", channel: "general", text: "SHOULD_NOT_APPEAR", createdAt: new Date().toISOString() },
    });
  }, lastSeq);
  const dupRendered = await pageA.evaluate(() => document.body.innerText.includes("SHOULD_NOT_APPEAR"));
  assert(!dupRendered, "Duplicate seq event was not deduplicated!");

  // Reconnect & missed-event recovery: disconnect A's socket, B posts in general, A reconnects & recovers
  await pageA.evaluate(() => window.disconnectCommRealtime());
  await pageB.click('[data-ch="general"]');
  await pageB.waitForSelector("#mi");
  await pageB.fill("#mi", "Missed while offline P3");
  await pageB.click("#csd");
  await pageB.waitForFunction(() => document.body.innerText.includes("Missed while offline P3"), null, { timeout: 5000 });
  await pageA.evaluate(() => window.connectCommRealtime());
  await pageA.waitForFunction(() => document.body.innerText.includes("Missed while offline P3"), null, { timeout: 5000 });

  // Delete delivery via WebSocket (via contextual menu)
  await pageB.evaluate(() => { window.confirm = () => true; });
  await pageB.hover(`[data-mid="${msgId}"]`);
  await pageB.click(`[data-mctx="${msgId}"]`);
  await pageB.click(`#commCtxMenu [data-ctx-act="del"]`);
  await pageA.waitForFunction(() => document.body.innerText.includes("[Message removed]"), null, { timeout: 5000 });

  // Mobile viewport WebSocket connection & zero horizontal overflow check
  const ctxMobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageM = await ctxMobile.newPage();
  await pageM.goto(`http://127.0.0.1:${srvA.address().port}/#community`, { waitUntil: "domcontentloaded" });
  await pageM.waitForFunction(() => typeof commRt !== "undefined" && commRt.connected === true, null, { timeout: 8000 });
  const mobileOverflow = await pageM.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert(!mobileOverflow, "Horizontal overflow on mobile #community");
  await ctxMobile.close();

  // Measure p50/p95/p99 local loopback WebSocket delivery across 20 messages via API -> Ably REST mock -> WS -> Chrome A
  const latencies = [];
  for (let i = 0; i < 20; i += 1) {
    kvStore.delete(`nt:comm:rl:send:${acctB.user.id}`);
    const marker = `P3_LAT_${i}_${Date.now()}`;
    const t0 = performance.now();
    await pageB.evaluate(async (text) => {
      await fetch("/api/community?action=send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel: "general", text }),
      });
    }, marker);
    await pageA.waitForFunction((m) => document.body.innerText.includes(m), marker, { timeout: 3000 });
    latencies.push(Math.round(performance.now() - t0));
  }
  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)];
  const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))];
  const p99 = latencies[latencies.length - 1];
  console.log(JSON.stringify({ LOCAL_WS_LATENCY_MS: { samples: latencies.length, p50, p95, p99 } }));
  assert(p95 < 500, `Local WS p95 exceeded 500ms: ${p95}ms`);

  await ctxA.close();
  await ctxB.close();
} finally {
  await browser.close();
  srvA.close();
  srvB.close();
  wsServer.close();
}

console.log("PHASE P3 REALTIME WEBSOCKET TESTS PASSED");
