// Regression tests for Priority 3: CORS allowlist, Zoom session revocation
// and tokenVersion checks, legacy header removal, and demo auth gating.

import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { resolve } from "node:path";
import vm from "node:vm";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const root = resolve(process.cwd());
const kvStore = new Map();
const realFetch = globalThis.fetch;

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("https://kv.example")) {
    const [op, key] = JSON.parse(options.body);
    if (op === "GET") {
      return { ok: true, status: 200, json: async () => ({ result: kvStore.has(key) ? kvStore.get(key) : null }) };
    }
    if (op === "SET") {
      kvStore.set(key, JSON.parse(options.body)[2]);
      return { ok: true, status: 200, json: async () => ({ result: "OK" }) };
    }
    return { ok: true, status: 200, json: async () => ({ result: null }) };
  }
  if (target === "https://zoom.us/oauth/token" || target.startsWith("https://zoom.us/oauth/token?")) {
    return { ok: true, status: 200, json: async () => ({ access_token: "zoom-mock-tok", expires_in: 3600 }) };
  }
  if (target.startsWith("https://api.zoom.us/v2/users/me/meetings")) {
    const future = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
    return {
      ok: true,
      status: 200,
      json: async () => ({
        meetings: [{
          id: 112233,
          topic: "Mock Session",
          start_time: future,
          duration: 60,
          timezone: "Asia/Kolkata",
          join_url: "https://zoom.us/j/112233",
        }],
      }),
    };
  }
  return realFetch(url, options);
};

function makeRes() {
  const headers = {};
  return {
    headers,
    statusCode: 200,
    payload: null,
    setHeader(k, v) { headers[k.toLowerCase()] = String(v); },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.payload = body; return this; },
    end() { return this; },
  };
}

function makeToken(user, { jti, tv, expOffset = 600 } = {}) {
  const payload = {
    sub: user.id,
    email: user.email,
    role: user.role,
    jti,
    tv,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + expOffset,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return `v1.${body}.${sig}`;
}

process.env.AUTH_SECRET = "priority3-test-secret";
process.env.KV_REST_API_URL = "https://kv.example";
process.env.KV_REST_API_TOKEN = "kv-mock-token";
process.env.ALLOWED_ORIGINS = "https://app.example.com, *";
process.env.ZOOM_ACCOUNT_ID = "acct";
process.env.ZOOM_CLIENT_ID = "cid";
process.env.ZOOM_CLIENT_SECRET = "csecret";

const user = {
  id: "usr-z1",
  email: "zoomuser@example.com",
  name: "Zoom User",
  role: "member",
  status: "active",
  tokenVersion: 2,
};

const { default: zoomHandler } = await import("../../api/zoom-meetings.js");
const { default: sessionsHandler } = await import("../../api/sessions.js");
const { default: fyersStatusHandler } = await import("../../api/fyers-status.js");
const { default: calendarHandler } = await import("../../api/calendar.js");
const { default: marketHandler } = await import("../../api/market.js");
const { default: tvCandlesHandler } = await import("../../api/tv-candles.js");
const { default: tvQuotesHandler } = await import("../../api/tv-quotes.js");

// --- 1. Zoom session revocation, tokenVersion, suspension, expiry, and fail-closed ---
async function zoomUpcoming(cookie) {
  const res = makeRes();
  await zoomHandler({
    method: "GET",
    query: { action: "upcoming" },
    headers: { ...(cookie ? { cookie } : {}) },
  }, res);
  assert(res.statusCode === 200, `zoom upcoming status=${res.statusCode}`);
  return res.payload.meetings[0];
}

// Valid active session with matching tokenVersion receives joinUrl.
kvStore.set(`nt:user:${user.email}`, JSON.stringify(user));
kvStore.set("nt:session:jti-ok", JSON.stringify({ userId: user.id, email: user.email, tv: 2 }));
const tokOk = makeToken(user, { jti: "jti-ok", tv: 2 });
assert((await zoomUpcoming(`nt_session=${encodeURIComponent(tokOk)}`)).joinUrl === "https://zoom.us/j/112233", "Valid session missing joinUrl");

// Revoked session (deleted nt:session:<jti>) is denied joinUrl.
kvStore.delete("nt:session:jti-ok");
assert(!("joinUrl" in (await zoomUpcoming(`nt_session=${encodeURIComponent(tokOk)}`))), "Revoked session still got joinUrl");

// tokenVersion mismatch (password reset / logout-all) is denied joinUrl.
kvStore.set("nt:session:jti-oldtv", JSON.stringify({ userId: user.id, email: user.email, tv: 1 }));
const tokOldTv = makeToken(user, { jti: "jti-oldtv", tv: 1 });
assert(!("joinUrl" in (await zoomUpcoming(`nt_session=${encodeURIComponent(tokOldTv)}`))), "Stale tokenVersion still got joinUrl");

// Suspended user is denied joinUrl.
kvStore.set(`nt:user:${user.email}`, JSON.stringify({ ...user, status: "suspended" }));
kvStore.set("nt:session:jti-susp", JSON.stringify({ userId: user.id, email: user.email, tv: 2 }));
const tokSusp = makeToken(user, { jti: "jti-susp", tv: 2 });
assert(!("joinUrl" in (await zoomUpcoming(`nt_session=${encodeURIComponent(tokSusp)}`))), "Suspended user still got joinUrl");

// Expired token is denied joinUrl.
kvStore.set(`nt:user:${user.email}`, JSON.stringify(user));
kvStore.set("nt:session:jti-exp", JSON.stringify({ userId: user.id, email: user.email, tv: 2 }));
const tokExp = makeToken(user, { jti: "jti-exp", tv: 2, expOffset: -30 });
assert(!("joinUrl" in (await zoomUpcoming(`nt_session=${encodeURIComponent(tokExp)}`))), "Expired token still got joinUrl");

// Missing KV config fails closed (no joinUrl even with valid HMAC signature).
delete process.env.KV_REST_API_URL;
kvStore.set("nt:session:jti-nokv", JSON.stringify({ userId: user.id, email: user.email, tv: 2 }));
const tokNoKv = makeToken(user, { jti: "jti-nokv", tv: 2 });
assert(!("joinUrl" in (await zoomUpcoming(`nt_session=${encodeURIComponent(tokNoKv)}`))), "Missing KV failed open");
process.env.KV_REST_API_URL = "https://kv.example";

// --- 2. CORS allowlist checks (never "*", exact match only) ---
const corsHandlers = [
  ["sessions", sessionsHandler, { method: "OPTIONS", query: { kind: "market" } }],
  ["zoom", zoomHandler, { method: "OPTIONS", query: { action: "status" } }],
  ["fyers-status", fyersStatusHandler, { method: "GET", query: {} }],
  ["calendar", calendarHandler, { method: "GET", query: {} }],
  ["market", marketHandler, { method: "GET", query: { kind: "candles", symbol: "INVALID_SYM" } }],
  ["tv-candles", tvCandlesHandler, { method: "GET", query: { symbol: "INVALID_SYM" } }],
  ["tv-quotes", tvQuotesHandler, { method: "GET", query: { tickers: "INVALID_SYM" } }],
];

// Avoid real network hit in calendarHandler during CORS check.
const prevFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (String(url).includes("faireconomy.media") || String(url).includes("tradingview.com")) {
    return { ok: true, status: 200, json: async () => [] };
  }
  return prevFetch(url, options);
};

for (const [name, handler, reqBase] of corsHandlers) {
  const evilRes = makeRes();
  await handler({ ...reqBase, headers: { origin: "https://evil.example.com" } }, evilRes);
  assert(evilRes.headers["access-control-allow-origin"] === undefined, `${name} allowed evil origin`);
  assert(evilRes.headers["vary"] === "Origin", `${name} missing Vary: Origin`);

  const goodRes = makeRes();
  await handler({ ...reqBase, headers: { origin: "https://app.example.com" } }, goodRes);
  assert(
    goodRes.headers["access-control-allow-origin"] === "https://app.example.com",
    `${name} did not reflect trusted origin (got ${goodRes.headers["access-control-allow-origin"]})`,
  );
  assert(goodRes.headers["access-control-allow-origin"] !== "*", `${name} emitted wildcard CORS`);
}
globalThis.fetch = prevFetch;

// --- 3. Static verification: no legacy x-admin-role or hardcoded demo passwords ---
const html = readFileSync(resolve(root, "pipforge_trading_chart_v7.html"), "utf8");
assert(!/x-admin-role/i.test(html), "pipforge_trading_chart_v7.html still sends x-admin-role");
assert(html.includes("/api/auth/google-start"), "Google Sign-In does not use /api/auth/google-start");
assert(!html.includes("Demo Trader"), "Legacy client-side Google demo user must not remain");

// Parse every inline <script> block in pipforge_trading_chart_v7.html.
const inlineScripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
assert(inlineScripts.length > 0, "Expected at least one inline <script> block in pipforge_trading_chart_v7.html");
for (let i = 0; i < inlineScripts.length; i += 1) {
  const code = inlineScripts[i][1];
  try {
    new vm.Script(code, { filename: `pipforge_trading_chart_v7.html#inline-script-${i}` });
  } catch (err) {
    throw new Error(`Syntax error in pipforge_trading_chart_v7.html inline script #${i}: ${err.message}`);
  }
}

const fyersTs = readFileSync(resolve(root, "src/services/fyers/fyersApi.ts"), "utf8");
assert(!/x-admin-role/i.test(fyersTs), "src/services/fyers/fyersApi.ts still sends x-admin-role");
assert(fyersTs.includes("credentials: 'include'"), "fyersApi.ts missing credentials: 'include'");

const mockData = readFileSync(resolve(root, "src/data/mockData.ts"), "utf8");
assert(!mockData.includes("Trader@2026") && !mockData.includes("Admin@2026"), "mockData.ts still contains hardcoded demo passwords");

const platformCtx = readFileSync(resolve(root, "src/context/PlatformContext.tsx"), "utf8");
assert(platformCtx.includes("if (!import.meta.env.DEV) return"), "PlatformContext loginAsDemoRole not gated to DEV");

console.log("priority 3 security tests passed");
