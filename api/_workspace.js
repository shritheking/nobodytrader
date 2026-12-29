// Shared KV helpers for charts + sessions serverless routes.
// Files starting with _ are not exposed as Vercel routes.

import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";

export const MAX_BODY_BYTES = 64 * 1024;

export class BodyError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const WATCHLIST_SEED = [
  { symbol: "NIFTY 50", fyersSymbol: "NSE:NIFTY50-INDEX", tvTicker: "NSE:NIFTY", name: "NSE NIFTY 50 Index", market: "Indices", basePrice: 24310.0, precision: 2, spread: "NSE Index", pipSize: 1.0, session: "NSE 09:15–15:30 IST" },
  { symbol: "BANKNIFTY", fyersSymbol: "NSE:NIFTYBANK-INDEX", tvTicker: "NSE:BANKNIFTY", name: "NSE Bank NIFTY Index", market: "Indices", basePrice: 52180.0, precision: 2, spread: "NSE Index", pipSize: 1.0, session: "NSE 09:15–15:30 IST" },
  { symbol: "FINNIFTY", fyersSymbol: "NSE:FINNIFTY-INDEX", tvTicker: "NSE:CNXFINANCE", name: "NSE FinNIFTY Index", market: "Indices", basePrice: 23640.0, precision: 2, spread: "NSE Index", pipSize: 1.0, session: "NSE 09:15–15:30 IST" },
  { symbol: "SENSEX", fyersSymbol: "BSE:SENSEX-INDEX", tvTicker: "BSE:SENSEX", name: "BSE SENSEX Index", market: "Indices", basePrice: 80120.0, precision: 2, spread: "BSE Index", pipSize: 1.0, session: "BSE 09:15–15:30 IST" },
  { symbol: "RELIANCE", fyersSymbol: "NSE:RELIANCE-EQ", tvTicker: "NSE:RELIANCE", name: "Reliance Industries Ltd", market: "NSE Stocks", basePrice: 1295.4, precision: 2, spread: "NSE EQ", pipSize: 0.05, session: "NSE 09:15–15:30 IST" },
  { symbol: "TCS", fyersSymbol: "NSE:TCS-EQ", tvTicker: "NSE:TCS", name: "Tata Consultancy Services", market: "NSE Stocks", basePrice: 4185.0, precision: 2, spread: "NSE EQ", pipSize: 0.05, session: "NSE 09:15–15:30 IST" },
  { symbol: "HDFCBANK", fyersSymbol: "NSE:HDFCBANK-EQ", tvTicker: "NSE:HDFCBANK", name: "HDFC Bank Ltd", market: "NSE Stocks", basePrice: 1742.5, precision: 2, spread: "NSE EQ", pipSize: 0.05, session: "NSE 09:15–15:30 IST" },
  { symbol: "USD/INR", fyersSymbol: "NSE:USDINR-CD", tvTicker: "FX_IDC:USDINR", name: "US Dollar / Indian Rupee", market: "Currency", basePrice: 84.425, precision: 4, spread: "NSE CDS", pipSize: 0.0025, session: "09:00–17:00 IST" },
  { symbol: "GOLD", fyersSymbol: "MCX:GOLD-FUT", tvTicker: "OANDA:XAUUSD", name: "MCX Gold Futures", market: "Commodities", basePrice: 76850.0, precision: 2, spread: "MCX", pipSize: 1.0, session: "09:00–23:30 IST" },
  { symbol: "CRUDEOIL", fyersSymbol: "MCX:CRUDEOIL-FUT", tvTicker: "MCX:CRUDEOIL1!", name: "MCX Crude Oil Futures", market: "Commodities", basePrice: 5890.0, precision: 2, spread: "MCX", pipSize: 1.0, session: "09:00–23:30 IST" },
  { symbol: "EUR/USD", fyersSymbol: null, tvTicker: "FX:EURUSD", name: "Euro / US Dollar", market: "Forex", basePrice: 1.0842, precision: 5, spread: "0.2 pips", pipSize: 0.0001, session: "London / NY" },
  { symbol: "GBP/USD", fyersSymbol: null, tvTicker: "FX:GBPUSD", name: "British Pound / US Dollar", market: "Forex", basePrice: 1.2665, precision: 5, spread: "0.4 pips", pipSize: 0.0001, session: "London / NY" },
  { symbol: "XAU/USD", fyersSymbol: null, tvTicker: "OANDA:XAUUSD", name: "Gold / US Dollar", market: "Forex", basePrice: 2654.2, precision: 2, spread: "1.8 pips", pipSize: 0.1, session: "NY / London" },
];

export const TRADES_SEED = [
  { id: "trd-1", challengeId: "chg-50k", pair: "EUR/USD", direction: "BUY", lotSize: 1.25, entryPrice: 1.082, stopLoss: 1.08, takeProfit: 1.087, riskPercent: 0.5, pnl: 625, rrRatio: 2.5, setupTag: "M15 Order Block + Liquidity Sweep", session: "London", date: "2026-11-24", notes: "Clean sweep of Asian Low followed by M5 BOS." },
  { id: "trd-2", challengeId: "chg-50k", pair: "GBP/USD", direction: "SELL", lotSize: 1.0, entryPrice: 1.268, stopLoss: 1.2705, takeProfit: 1.262, riskPercent: 0.5, pnl: -250, rrRatio: 2.4, setupTag: "NY FVG Mitigation", session: "New York", date: "2026-11-25", notes: "Stopped out on high-impact USD news spike." },
  { id: "trd-3", challengeId: "chg-50k", pair: "XAU/USD", direction: "BUY", lotSize: 0.5, entryPrice: 2642.0, stopLoss: 2637.0, takeProfit: 2655.0, riskPercent: 0.5, pnl: 650, rrRatio: 2.6, setupTag: "ICT Silver Bullet", session: "New York", date: "2026-11-26", notes: "Entered on 5m FVG retrace after SMT divergence." },
  { id: "trd-4", challengeId: "chg-50k", pair: "EUR/USD", direction: "SELL", lotSize: 1.5, entryPrice: 1.089, stopLoss: 1.0915, takeProfit: 1.083, riskPercent: 0.75, pnl: 900, rrRatio: 2.4, setupTag: "PDH Sweep + CHoCH", session: "London", date: "2026-11-27", notes: "High-conviction London Killzone continuation." },
  { id: "trd-5", challengeId: "chg-50k", pair: "USD/JPY", direction: "BUY", lotSize: 2.2, entryPrice: 151.4, stopLoss: 151.05, takeProfit: 152.1, riskPercent: 1.4, pnl: -700, rrRatio: 2.0, setupTag: "Impulse Chase (Rule Breach)", session: "Asia", date: "2026-11-28", notes: "Over-sized position outside killzone.", ruleViolation: "Risk exceeded 1.0% max per-trade limit (1.4%)" },
  { id: "trd-6", challengeId: "chg-50k", pair: "XAU/USD", direction: "BUY", lotSize: 0.6, entryPrice: 2658.0, stopLoss: 2652.0, takeProfit: 2673.0, riskPercent: 0.72, pnl: 900, rrRatio: 2.5, setupTag: "H1 Breaker + FVG", session: "New York", date: "2026-12-01", notes: "Followed checklist after reviewing Friday AI report." },
];

export const SESSIONS_SEED = [
  { id: "ses-mon", day: "Mon", title: "London Open Breakdown", timeLabel: "07:30 UTC", instructor: "Mr Nobody", instructorRole: "Lead Institutional Mentor", category: "London Killzone", status: "UPCOMING", scheduledAt: "Mon • 07:30 UTC", durationMinutes: 90, description: "London Open Breakdown", requiredTier: "Free", seatLimit: 20 },
  { id: "ses-wed", day: "Wed", title: "NY Session Review", timeLabel: "17:30 UTC", instructor: "Mr Nobody", instructorRole: "Lead Institutional Mentor", category: "NY Open", status: "UPCOMING", scheduledAt: "Wed • 17:30 UTC", durationMinutes: 90, description: "NY Session Review", requiredTier: "Free", seatLimit: 20 },
  { id: "ses-fri", day: "Fri", title: "NFP Strategy Room", timeLabel: "12:00 UTC", instructor: "Mr Nobody", instructorRole: "Lead Institutional Mentor", category: "Risk & Psychology", status: "UPCOMING", scheduledAt: "Fri • 12:00 UTC", durationMinutes: 90, description: "NFP Strategy Room", requiredTier: "Free", seatLimit: 20 },
  { id: "ses-sat", day: "Sat", title: "Weekly Outlook & Q&A", timeLabel: "09:00 UTC", instructor: "Mr Nobody", instructorRole: "Lead Institutional Mentor", category: "SMC Breakdown", status: "UPCOMING", scheduledAt: "Sat • 09:00 UTC", durationMinutes: 90, description: "Weekly Outlook & Q&A", requiredTier: "Free", seatLimit: 20 },
];

export const MARKET_SESSIONS_SEED = [
  { name: "Sydney", openHour: 21, closeHour: 6 },
  { name: "Tokyo", openHour: 0, closeHour: 9 },
  { name: "London", openHour: 7, closeHour: 16 },
  { name: "New York", openHour: 12, closeHour: 21 },
];

export function marketSessionsNow() {
  const hour = new Date().getUTCHours();
  return MARKET_SESSIONS_SEED.map((item) => {
    const open = item.openHour < item.closeHour
      ? hour >= item.openHour && hour < item.closeHour
      : hour >= item.openHour || hour < item.closeHour;
    return {
      name: item.name,
      openHour: item.openHour,
      closeHour: item.closeHour,
      hours: `${String(item.openHour).padStart(2, "0")}:00–${String(item.closeHour).padStart(2, "0")}:00 UTC`,
      open,
      status: open ? "Open" : "Closed",
    };
  });
}

export const USERS_SEED = [
  { id: "usr-admin-1", name: "Mr Nobody (Founder)", handle: "@mrnobody", email: "admin@mrnobodytrader.com", role: "admin", tier: "VIP", status: "active", online: true, joinedAt: "2024-01-10", avatarInitials: "MN", bio: "Founder of MR NOBODY TRADER. Institutional SMC/ICT & Risk Architecture.", specialty: "EUR/USD, XAU/USD & Liquidity Models", country: "India", preferredLanguage: "English / Tamil" },
  { id: "usr-member-1", name: "Karthik Selvam", handle: "@karthik_fx", email: "trader@mrnobodytrader.com", role: "member", tier: "Premium", status: "active", online: true, joinedAt: "2025-03-14", avatarInitials: "KS", bio: "London & NY Killzone trader focusing on M15 Order Blocks and strict 0.5% risk.", specialty: "GBP/USD, XAU/USD, NIFTY", country: "India (Chennai)", preferredLanguage: "Tamil" },
  { id: "usr-member-2", name: "Arjun Menon", handle: "@arjun_ict", email: "arjun.demo@mrnobodytrader.com", role: "member", tier: "VIP", status: "active", online: true, joinedAt: "2025-02-02", avatarInitials: "AM", bio: "ICT Silver Bullet & OTE practitioner.", specialty: "NAS100, EUR/USD", country: "UAE", preferredLanguage: "English / Tamil" },
  { id: "usr-member-3", name: "Priya Dharshini", handle: "@priya_smc", email: "priya.demo@mrnobodytrader.com", role: "member", tier: "Premium", status: "active", online: true, joinedAt: "2025-05-19", avatarInitials: "PD", bio: "Swing & intraday Forex trader. Building funded account discipline.", specialty: "USD/JPY, BANKNIFTY", country: "India (Coimbatore)", preferredLanguage: "Tamil" },
  { id: "usr-member-4", name: "Vikram Rao", handle: "@vikram_mcx", email: "vikram.demo@mrnobodytrader.com", role: "member", tier: "Free", status: "active", online: false, joinedAt: "2025-08-01", avatarInitials: "VR", bio: "Learning price action and risk management fundamentals.", specialty: "NIFTY, Crude Oil", country: "India (Bengaluru)", preferredLanguage: "English" },
];

export const CHAT_SEED = [
  { id: "sc-1", user: "Karthik Selvam", text: "Watching London open liquidity sweep at 1.0860." },
  { id: "sc-2", user: "Mr Nobody", text: "Stick to 0.5% risk ahead of high-impact USD news." },
];

export const SAMPLE_NOTE = "SAMPLE DATA — live market data unavailable. Education only, not order execution.";
export const DELAYED_NOTE = "Public-source market data; prices may be delayed by source/exchange. For education/analysis only, not order execution.";

export function kvConfigured() {
  return Boolean(process.env.KV_REST_API_URL?.trim() && process.env.KV_REST_API_TOKEN?.trim());
}

const KV_RETRY_DELAYS_MS = [200, 500];

export async function kv(command) {
  for (let attempt = 0; attempt <= KV_RETRY_DELAYS_MS.length; attempt += 1) {
    const r = await fetch(process.env.KV_REST_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
    });
    if (r.status === 429 && attempt < KV_RETRY_DELAYS_MS.length) {
      await new Promise((resolve) => setTimeout(resolve, KV_RETRY_DELAYS_MS[attempt]));
      continue;
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.error) throw new Error(`KV request failed (HTTP ${r.status})`);
    return data.result;
  }
}

export async function readBody(req, maxBytes = MAX_BODY_BYTES) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    const encoded = JSON.stringify(req.body);
    if (Buffer.byteLength(encoded) > maxBytes) {
      throw new BodyError(413, "payload_too_large", "Request body is too large.");
    }
    return req.body;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new BodyError(413, "payload_too_large", "Request body is too large.");
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new BodyError(400, "invalid_json", "Request body must be valid JSON.");
  }
}

export function bodyErrorResponse(res, err) {
  if (!err || (err.status !== 400 && err.status !== 413)) return false;
  res.status(err.status).json({ ok: false, error: err.code, message: err.message });
  return true;
}

function allowedOrigins() {
  return (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter((origin) => origin && origin !== "*");
}

export function allowedOriginFor(req) {
  const raw = String(req?.headers?.origin || "").trim().replace(/\/$/, "");
  if (!raw) return "";
  return allowedOrigins().includes(raw) ? raw : "";
}

function trustedHostOrigins(req) {
  const host = String(req?.headers?.host || "").trim().toLowerCase();
  const out = [];
  if (host) {
    out.push(`https://${host}`, `http://${host}`);
  }
  const appUrl = String(process.env.APP_BASE_URL || "").trim();
  if (appUrl) {
    try { out.push(new URL(appUrl).origin.toLowerCase()); } catch { /* ignore */ }
  }
  for (const o of allowedOrigins()) out.push(o.toLowerCase());
  return out;
}

export function requireTrustedOrigin(req, res) {
  const method = String(req?.method || "GET").toUpperCase();
  if (!["POST", "PATCH", "PUT", "DELETE"].includes(method)) return true;
  const cookieHeader = String(req?.headers?.cookie || "");
  const hasCookie = /(?:^|;\s*)nt_session=/.test(cookieHeader);
  const authHeader = String(req?.headers?.authorization || "").trim();
  const hasBearer = authHeader.toLowerCase().startsWith("bearer ");
  if (hasBearer && !hasCookie) return true;
  if (!hasCookie) return true;
  const rawOrigin = String(req?.headers?.origin || "").trim().replace(/\/$/, "");
  let candidate = "";
  if (rawOrigin) {
    candidate = rawOrigin;
  } else {
    const rawReferer = String(req?.headers?.referer || "").trim();
    if (rawReferer) {
      try { candidate = new URL(rawReferer).origin; } catch { candidate = ""; }
    }
  }
  if (!candidate || candidate === "null") {
    res.status(403).json({
      ok: false, error: "csrf_rejected",
      message: "Cross-site request rejected: missing or untrusted Origin.",
    });
    return false;
  }
  const trusted = trustedHostOrigins(req);
  if (!trusted.includes(candidate.toLowerCase())) {
    res.status(403).json({
      ok: false, error: "csrf_rejected",
      message: "Cross-site request rejected: untrusted Origin.",
    });
    return false;
  }
  return true;
}

export function cors(res, req, extraHeaders = []) {
  res.setHeader("Vary", "Origin");
  const origin = allowedOriginFor(req);
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  const headers = ["Content-Type", "Authorization", "x-admin-key", ...extraHeaders];
  res.setHeader("Access-Control-Allow-Headers", [...new Set(headers)].join(", "));
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
}

export function roleForEmail(email) {
  const normalized = String(email || "").toLowerCase();
  const admins = (process.env.ADMIN_EMAILS || "")
    .split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (admins.includes(normalized)) return "admin";
  const mentors = (process.env.MENTOR_EMAILS || "")
    .split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  return mentors.includes(normalized) ? "mentor" : "member";
}

let _wsSeedCache = { url: "", ts: 0 };
let _wsMigratedCache = { url: "", ts: 0 };
const WARM_CACHE_TTL_MS = 60_000;

export async function kvMget(keys) {
  if (!Array.isArray(keys) || !keys.length) return [];
  try {
    const res = await kv(["MGET", ...keys]);
    if (Array.isArray(res) && res.length === keys.length) return res;
  } catch { /* fallback if mock/proxy lacks MGET */ }
  return Promise.all(keys.map((k) => kv(["GET", k])));
}

export async function ensureSeeded() {
  if (!kvConfigured()) return false;
  const kvUrl = process.env.KV_REST_API_URL?.trim() || "";
  if (_wsSeedCache.url === kvUrl && Date.now() - _wsSeedCache.ts < WARM_CACHE_TTL_MS) {
    return true;
  }
  const [seeded, version] = await Promise.all([
    kv(["GET", "nt:ws:seeded"]),
    kv(["GET", "nt:ws:seed_version"]),
  ]);
  if (seeded && version === "html-v7") {
    _wsSeedCache = { url: kvUrl, ts: Date.now() };
    return true;
  }
  const sessions = SESSIONS_SEED.map((s) => ({ ...s }));
  await kv(["SET", "nt:ws:watchlist", JSON.stringify(WATCHLIST_SEED)]);
  await kv(["SET", "nt:ws:trades", JSON.stringify(TRADES_SEED)]);
  await kv(["SET", "nt:ws:positions", JSON.stringify([])]);
  await kv(["SET", "nt:ws:orders", JSON.stringify([])]);
  await kv(["SET", "nt:ws:sessions", JSON.stringify(sessions)]);
  const seedIds = [];
  for (const s of sessions) {
    seedIds.push(s.id);
    await writeJson(sessionKey(s.id), { ...s, _v: 1 });
  }
  await writeJson(SESSIONS_INDEX_KEY, seedIds);
  await kv(["SET", SESSIONS_MIGRATED_KEY, "1"]);
  await kv(["SET", "nt:ws:users", JSON.stringify(USERS_SEED)]);
  for (const session of sessions) {
    const messages = CHAT_SEED.map((m) => ({
      id: `${session.id}-${m.id}`,
      user: m.user,
      text: m.text,
      createdAt: new Date().toISOString(),
    }));
    await kv(["SET", `nt:ws:chat:${session.id}`, JSON.stringify(messages)]);
  }
  await kv(["SET", "nt:ws:seeded", new Date().toISOString()]);
  await kv(["SET", "nt:ws:seed_version", "html-v7"]);
  _wsSeedCache = { url: kvUrl, ts: Date.now() };
  return true;
}

export async function readJson(key, fallback) {
  const raw = await kv(["GET", key]);
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

export async function writeJson(key, value) {
  await kv(["SET", key, JSON.stringify(value)]);
}

const SESSIONS_INDEX_KEY = "nt:ws:sessions:index";
const SESSIONS_MIGRATED_KEY = "nt:ws:sessions:migrated";
const SESSIONS_LOCK_KEY = "nt:ws:lock:sessions";
export const sessionKey = (id) => `nt:ws:session:${id}`;
const sessionLockKey = (id) => `nt:ws:lock:session:${id}`;

const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
else
  return 0
end
`;

export async function withKvLock(lockKey, fn, opts = {}) {
  const attempts = Math.max(1, Number(opts.attempts || 40));
  const ttlSec = Math.max(1, Number(opts.ttlSec || 5));
  const token = randomUUID();
  let acquired = false;
  for (let i = 0; i < attempts; i += 1) {
    const res = await kv(["SET", lockKey, token, "NX", "EX", ttlSec]);
    if (res === "OK") {
      acquired = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 15 + (i % 5) * 5));
  }
  if (!acquired) {
    const err = new Error("lock_timeout");
    err.code = "lock_timeout";
    throw err;
  }
  try {
    return await fn();
  } finally {
    await kv(["EVAL", RELEASE_LOCK_LUA, 1, lockKey, token]).catch(() => {});
  }
}

export async function migrateSessionsIfNeeded() {
  if (!kvConfigured()) return;
  const kvUrl = process.env.KV_REST_API_URL?.trim() || "";
  if (_wsMigratedCache.url === kvUrl && Date.now() - _wsMigratedCache.ts < WARM_CACHE_TTL_MS) return;
  if ((await kv(["GET", SESSIONS_MIGRATED_KEY])) === "1") {
    _wsMigratedCache = { url: kvUrl, ts: Date.now() };
    return;
  }
  await withKvLock(SESSIONS_LOCK_KEY, async () => {
    if ((await kv(["GET", SESSIONS_MIGRATED_KEY])) === "1") return;
    const legacy = await readJson("nt:ws:sessions", null);
    const existingIds = await readJson(SESSIONS_INDEX_KEY, []);
    const mergedIds = Array.isArray(existingIds) ? [...existingIds] : [];
    if (Array.isArray(legacy) && legacy.length) {
      for (const item of legacy) {
        if (!item || !item.id) continue;
        if (!mergedIds.includes(item.id)) mergedIds.push(item.id);
        const existingRec = await kv(["GET", sessionKey(item.id)]);
        if (!existingRec) {
          await writeJson(sessionKey(item.id), { ...item, _v: Number(item._v || 1) });
        }
      }
      await writeJson(SESSIONS_INDEX_KEY, mergedIds);
    } else if (!Array.isArray(existingIds)) {
      await writeJson(SESSIONS_INDEX_KEY, []);
    }
    // Verify every index & record before marking migration complete
    const verifyIds = await readJson(SESSIONS_INDEX_KEY, []);
    for (const id of verifyIds) {
      const rec = await kv(["GET", sessionKey(id)]);
      if (!rec) throw new Error(`Migration verification missing session ${id}`);
    }
    if (Array.isArray(legacy)) {
      for (const item of legacy) {
        if (item?.id && !verifyIds.includes(item.id)) {
          throw new Error(`Migration verification missing index entry ${item.id}`);
        }
      }
    }
    await kv(["SET", SESSIONS_MIGRATED_KEY, "1"]);
    _wsMigratedCache = { url: kvUrl, ts: Date.now() };
  });
}

export async function readSessions() {
  await migrateSessionsIfNeeded();
  const ids = await readJson(SESSIONS_INDEX_KEY, []);
  if (!Array.isArray(ids) || !ids.length) return [];
  const rows = await Promise.all(ids.map((id) => readJson(sessionKey(id), null)));
  return rows.filter(Boolean);
}

export async function readSessionById(id) {
  if (!id) return null;
  await migrateSessionsIfNeeded();
  return await readJson(sessionKey(id), null);
}

export async function createSessionRecord(session) {
  await migrateSessionsIfNeeded();
  const record = { ...session, _v: 1 };
  await writeJson(sessionKey(record.id), record);
  await withKvLock(SESSIONS_LOCK_KEY, async () => {
    const ids = await readJson(SESSIONS_INDEX_KEY, []);
    const nextIds = Array.isArray(ids) ? ids.filter((x) => x !== record.id) : [];
    nextIds.unshift(record.id);
    await writeJson(SESSIONS_INDEX_KEY, nextIds);
  });
  return record;
}

export async function updateSessionRecord(id, mutator) {
  await migrateSessionsIfNeeded();
  return await withKvLock(sessionLockKey(id), async () => {
    const current = await readJson(sessionKey(id), null);
    if (!current) return null;
    const next = await mutator({ ...current });
    if (!next || next.__abort) return next;
    next._v = Number(current._v || 1) + 1;
    await writeJson(sessionKey(id), next);
    return next;
  });
}

export function authPayload(req) {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret) return null;
  const auth = String(req.headers?.authorization || "");
  let token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!token) {
    const match = String(req.headers?.cookie || "").match(/(?:^|;\s*)nt_session=([^;]+)/);
    token = match ? decodeURIComponent(match[1]) : "";
  }
  try {
    const [version, body, signature] = token.split(".");
    if (version !== "v1" || !body || !signature) return null;
    const expected = createHmac("sha256", secret).update(`v1.${body}`).digest("base64url");
    if (expected.length !== signature.length
      || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return null;
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return payload.exp > Math.floor(Date.now() / 1000) ? payload : null;
  } catch {
    return null;
  }
}

export async function currentUser(req) {
  const payload = authPayload(req);
  if (!payload?.jti || !payload?.email) return null;
  if (String(process.env.DATA_BACKEND || "").trim().toLowerCase() === "supabase") {
    const [{ getAuthContextAtomic }, { supabaseAuthKv }] = await Promise.all([
      import("./_supabase_repo.js"),
      import("./_auth_supa_store.js"),
    ]);
    // Single DB round trip (replaces ~4 separate session/user/meta calls).
    // Never caches auth validity across requests.
    const ctx = await getAuthContextAtomic(payload.jti, payload.email);
    if (!ctx || !ctx.user) return null;
    const user = ctx.user;
    if (user.status === "suspended" || user.emailVerified === false || payload.tv !== user.tokenVersion) return null;
    const wanted = roleForEmail(user.email);
    if (user.role !== wanted) {
      user.role = wanted;
      await supabaseAuthKv(["SET", `nt:user:${user.email}`, JSON.stringify(user)]);
    }
    return user;
  }
  if (!kvConfigured()) return null;
  const [sessionRaw, userRaw] = await Promise.all([
    kv(["GET", `nt:session:${payload.jti}`]),
    kv(["GET", `nt:user:${payload.email}`]),
  ]);
  if (!sessionRaw || !userRaw) return null;
  const user = JSON.parse(userRaw);
  if (user.status === "suspended" || user.emailVerified === false || payload.tv !== user.tokenVersion) return null;
  const wanted = roleForEmail(user.email);
  if (user.role !== wanted) {
    user.role = wanted;
    await kv(["SET", `nt:user:${user.email}`, JSON.stringify(user)]);
  }
  return user;
}

function productionEnv() {
  return process.env.APP_ENV === "production" || process.env.VERCEL_ENV === "production";
}

export function configuredAdminKey() {
  const key = String(process.env.ADMIN_API_KEY || "").trim();
  if (!key) return "";
  if (productionEnv() && key.length < 16) return "";
  return key;
}

export function adminKeysMatch(provided, expected) {
  const left = Buffer.from(String(provided || ""));
  const right = Buffer.from(String(expected || ""));
  if (!left.length || !right.length || left.length !== right.length) {
    if (right.length) timingSafeEqual(right, right);
    return false;
  }
  return timingSafeEqual(left, right);
}

function clientIp(req) {
  return String(req.headers?.["x-forwarded-for"] || "unknown").split(",")[0].trim() || "unknown";
}

function adminKeyBucket(req) {
  return `nt:rl:adminkey:${clientIp(req)}`;
}

function isSupabaseBackendFlag() {
  return String(process.env.DATA_BACKEND || "").trim().toLowerCase() === "supabase";
}

export async function adminKeyLocked(req) {
  const key = adminKeyBucket(req);
  if (isSupabaseBackendFlag()) {
    const { getWorkspaceKv } = await import("./_supabase_repo.js");
    const entry = await getWorkspaceKv(key);
    if (!entry) return false;
    if (typeof entry === "object" && entry !== null) {
      const exp = entry.exp;
      if (exp !== null && exp !== undefined && Number(exp) <= Date.now()) return false;
      return Number(entry.v ?? 0) >= 8;
    }
    return Number(entry) >= 8;
  }
  const count = Number(await kv(["GET", key]) || 0);
  return count >= 8;
}

export async function adminKeyLimited(req) {
  const key = adminKeyBucket(req);
  if (isSupabaseBackendFlag()) {
    const { kvIncrAtomic } = await import("./_supabase_repo.js");
    const count = await kvIncrAtomic(key, 900);
    return count > 8;
  }
  const count = await kv(["INCR", key]);
  if (count === 1) await kv(["EXPIRE", key, 900]);
  return count > 8;
}

export async function isAdmin(req) {
  const user = await currentUser(req);
  if (user?.role === "admin") return true;
  const provided = String(req.headers?.["x-admin-key"] || "").trim();
  if (!provided) return false;
  if (await adminKeyLocked(req)) {
    const error = new Error("rate_limited");
    error.code = "rate_limited";
    throw error;
  }
  const expected = configuredAdminKey();
  if (expected && adminKeysMatch(provided, expected)) return true;
  const limited = await adminKeyLimited(req);
  if (limited) {
    const error = new Error("rate_limited");
    error.code = "rate_limited";
    throw error;
  }
  return false;
}

export function seatLimitOf(session) {
  const fallback = Math.max(1, Number(process.env.SESSION_SEAT_LIMIT || 20) || 20);
  const limit = Number(session?.seatLimit || fallback);
  if (!Number.isFinite(limit) || limit <= 0) return Math.max(1, Math.min(500, fallback));
  return Math.max(1, Math.min(500, Math.floor(limit)));
}

export function notConfigured(res) {
  return res.status(503).json({
    ok: false,
    error: "not_configured",
    message: "Set KV_REST_API_URL and KV_REST_API_TOKEN for durable charts/sessions data on Vercel. SQLite is not durable on serverless.",
  });
}

export { randomUUID };
