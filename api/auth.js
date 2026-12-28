// Login/signup backend for Vercel serverless: /api/auth?action=signup|login|me|logout|change-password|status
// (vercel.json rewrites /api/auth/:action here, so the frontend uses the
// same /api/auth/* paths as the FastAPI backend.)
//
// Persistence: Upstash / Vercel KV REST (KV_REST_API_URL + KV_REST_API_TOKEN).
// Serverless filesystems are ephemeral, so without KV this endpoint honestly
// returns 503 not_configured instead of keeping fake in-memory users.
// Passwords: PBKDF2-HMAC-SHA256, same stored format as the FastAPI backend.
// Sessions: HMAC-signed expiring tokens (AUTH_SECRET) + server-side session
// records in KV so logout/password-change revoke. Delivered as an httpOnly
// cookie and returned as a bearer token for non-browser clients.
// Roles: member by default; admin only for ADMIN_EMAILS allowlist emails.

import { createHmac, pbkdf2Sync, randomBytes, randomInt, timingSafeEqual, randomUUID, createHash, createPublicKey, createVerify } from "node:crypto";
import bcrypt from "bcryptjs";
import { bodyErrorResponse, readBody, requireTrustedOrigin, roleForEmail, withKvLock } from "./_workspace.js";
import { supabaseAuthKv, withSupabaseAuthLock } from "./_auth_supa_store.js";

function useSupabaseBackend() {
  return String(process.env.DATA_BACKEND || "").trim().toLowerCase() === "supabase";
}

function withAuthLock(lockKey, fn) {
  return useSupabaseBackend() ? withSupabaseAuthLock(lockKey, fn) : withKvLock(lockKey, fn);
}

export const config = { api: { bodyParser: false } };

const COOKIE = "nt_session";
const GAUTH_TX_COOKIE = "nt_gauth_tx";
const TTL = 7 * 24 * 3600;
const ITERATIONS = 310000;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_AUTH_SCOPE = "openid email profile";
const CONSUME_LUA = `
local val = redis.call('GET', KEYS[1])
if not val then
  return nil
end
redis.call('DEL', KEYS[1])
return val
`;
let _jwksCache = { keys: [], expiresAt: 0 };

function googleAuthClientId() {
  return String(process.env.GOOGLE_AUTH_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || "").trim();
}
function googleAuthClientSecret() {
  return String(process.env.GOOGLE_AUTH_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || "").trim();
}
function googleAuthRedirectUri() {
  return String(process.env.GOOGLE_AUTH_REDIRECT_URI || "").trim();
}
function googleAuthConfigured() {
  return Boolean(googleAuthClientId() && googleAuthClientSecret() && googleAuthRedirectUri());
}

function missingEnv() {
  const missing = [];
  if (!process.env.AUTH_SECRET?.trim()) missing.push("AUTH_SECRET");
  if (useSupabaseBackend()) {
    if (!process.env.SUPABASE_URL?.trim()) missing.push("SUPABASE_URL");
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) missing.push("SUPABASE_SERVICE_ROLE_KEY");
    return missing;
  }
  if (!process.env.KV_REST_API_URL?.trim()) missing.push("KV_REST_API_URL");
  if (!process.env.KV_REST_API_TOKEN?.trim()) missing.push("KV_REST_API_TOKEN");
  return missing;
}

const KV_RETRY_DELAYS_MS = [200, 500];

async function kv(command) {
  if (useSupabaseBackend()) {
    // Explicit Supabase mode must never silently fall back to Redis.
    return supabaseAuthKv(command);
  }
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

const b64url = (buf) => Buffer.from(buf).toString("base64url");

function hashPassword(password) {
  return bcrypt.hashSync(password, 12);
}

function verifyPassword(password, stored) {
  try {
    const value = String(stored || "");
    if (value.startsWith("$2a$") || value.startsWith("$2b$") || value.startsWith("$2y$")) {
      return bcrypt.compareSync(password, value);
    }
    const [scheme, iterations, salt, digest] = value.split("$");
    if (scheme !== "pbkdf2_sha256") return false;
    const candidate = pbkdf2Sync(
      password, Buffer.from(salt, "base64url"), Number(iterations), 32, "sha256",
    );
    const expected = Buffer.from(digest, "base64url");
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

function passwordNeedsRehash(stored) {
  return !String(stored || "").startsWith("$2");
}

function hashResetToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

function emailConfigured() {
  return Boolean(
    process.env.RESEND_API_KEY?.trim()
    && process.env.EMAIL_FROM?.trim()
    && process.env.APP_BASE_URL?.trim(),
  );
}

function isResendTestingMode() {
  return String(process.env.EMAIL_FROM || "").trim().toLowerCase() === "onboarding@resend.dev";
}

function isAllowedTestRecipient(email) {
  if (!isResendTestingMode()) return true;
  const allowed = String(process.env.RESEND_TEST_TO || "").trim().toLowerCase();
  return Boolean(allowed) && String(email || "").trim().toLowerCase() === allowed;
}

function logEmailDelivery(action, outcome, status = 0) {
  try {
    const entry = { action, outcome };
    if (status) entry.status = status;
    console.info("[auth:email]", JSON.stringify(entry));
  } catch { /* ignore */ }
}

async function sendResendEmail(email, subject, content) {
  if (!emailConfigured()) return { ok: false, status: 0, reason: "not_configured" };
  if (!isAllowedTestRecipient(email)) return { ok: false, status: 403, reason: "restricted" };
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 8000);
  const payload = {
    from: process.env.EMAIL_FROM.trim(),
    to: [email],
    subject,
  };
  if (content && typeof content === "object" && content.template) {
    payload.template = content.template;
  } else if (content && typeof content === "object" && (content.html || content.text)) {
    if (content.html) payload.html = String(content.html);
    if (content.text) payload.text = String(content.text);
  } else {
    payload.text = String(content || "");
  }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    return { ok: Boolean(response?.ok), status: Number(response?.status || 0), reason: response?.ok ? "" : "rejected" };
  } catch {
    return { ok: false, status: 0, reason: "network_error" };
  } finally {
    clearTimeout(tid);
  }
}

async function sendResetEmail(email, token) {
  const base = process.env.APP_BASE_URL.trim().replace(/\/$/, "");
  const link = `${base}/#reset-password?email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}`;
  const templateId = String(process.env.RESEND_RESET_TEMPLATE_ID || "").trim();
  if (templateId) {
    return sendResendEmail(email, "Reset your NobodyTrader password", {
      template: {
        id: templateId,
        variables: { RESET_URL: link },
      },
    });
  }
  return sendResendEmail(
    email,
    "Reset your NobodyTrader password",
    `Use this link to choose a new password. It expires in 30 minutes.\n\n${link}\n`,
  );
}

async function sendVerificationEmail(email, token) {
  const base = process.env.APP_BASE_URL.trim().replace(/\/$/, "");
  const link = `${base}/#verify-email?email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}`;
  return sendResendEmail(
    email,
    "Verify your NobodyTrader email",
    `Use this link to verify your NobodyTrader email address. It expires in 30 minutes.\n\n${link}\n`,
  );
}

const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function totpCodeAt(secretBase32, counter) {
  const key = base32Decode(secretBase32);
  const buf = Buffer.alloc(8);
  let c = BigInt(counter);
  for (let i = 7; i >= 0; i--) {
    buf[i] = Number(c & 0xffn);
    c >>= 8n;
  }
  const hmac = createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[offset] & 0x7f) << 24) | ((hmac[offset + 1] & 0xff) << 16) | ((hmac[offset + 2] & 0xff) << 8) | (hmac[offset + 3] & 0xff);
  return String(bin % 1000000).padStart(6, "0");
}

function verifyTotpCode(secretBase32, code) {
  const clean = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean) || !secretBase32) return false;
  const step = Math.floor(Date.now() / 30000);
  const cleanBuf = Buffer.from(clean, "utf8");
  for (const delta of [-1, 0, 1]) {
    const expected = Buffer.from(totpCodeAt(secretBase32, step + delta), "utf8");
    if (timingSafeEqual(cleanBuf, expected)) return true;
  }
  return false;
}

function generateRecoveryCodes(count = 8) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const raw = randomBytes(4).toString("hex").toUpperCase();
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

function hashOtpCode(code) {
  return createHash("sha256").update(String(code || ""), "utf8").digest("hex");
}

async function sendOtpEmail(email, code) {
  const subject = "Your NobodyTrader verification code";
  const logoUrl = "https://mrnobodytrader.nextgenwebstudio.in/logo.jpg";
  const text = [
    `${code} is your NobodyTrader verification code.`,
    "",
    "Enter this 6-digit code on the NobodyTrader verification screen to confirm your email address.",
    "",
    "Important:",
    "- This code expires in 10 minutes.",
    "- This code can only be used once.",
    "- Never share this code with anyone.",
    "",
    "If you did not request this verification code, you can safely ignore this email.",
    "",
    "MrNobody Trader (NobodyTrader)",
    "Support: mrnobodytrader40@gmail.com",
  ].join("\n");
  const html = [
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">`,
    `<title>${subject}</title>`,
    `<style>`,
    `:root{color-scheme:light dark;supported-color-schemes:light dark}`,
    `@media (prefers-color-scheme:dark){`,
    `.nt-bg{background:#0b1120!important}`,
    `.nt-card{background:#111827!important;border-color:#1f2937!important}`,
    `.nt-hd{border-bottom-color:#1f2937!important}`,
    `.nt-brand{color:#60a5fa!important}`,
    `.nt-title{color:#f8fafc!important}`,
    `.nt-txt{color:#cbd5e1!important}`,
    `.nt-sub{color:#94a3b8!important}`,
    `.nt-code-box{background:#0f172a!important;border-color:#2563eb!important}`,
    `.nt-code{color:#93c5fd!important}`,
    `.nt-ft{background:#0f172a!important;border-top-color:#1f2937!important;color:#94a3b8!important}`,
    `.nt-link{color:#60a5fa!important}`,
    `}`,
    `</style></head>`,
    `<body class="nt-bg" style="margin:0;padding:0;background:#f4f7fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Inter,Helvetica,Arial,sans-serif;color:#0f172a">`,
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${code} is your NobodyTrader verification code. It expires in 10 minutes.</div>`,
    `<table role="presentation" class="nt-bg" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f4f7fb;padding:28px 14px">`,
    `<tr><td align="center">`,
    `<table role="presentation" class="nt-card" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:480px;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden">`,
    `<tr><td class="nt-hd" style="padding:20px 28px 16px;border-bottom:1px solid #f1f5f9">`,
    `<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>`,
    `<td style="padding-right:10px;vertical-align:middle"><img src="${logoUrl}" width="32" height="32" alt="Mr Nobody Trader logo" style="display:block;width:32px;height:32px;border-radius:8px;object-fit:cover;background:#ffffff;border:1px solid #e2e8f0"></td>`,
    `<td style="vertical-align:middle"><div class="nt-brand" style="font-size:13px;font-weight:800;letter-spacing:.06em;color:#2563eb;text-transform:uppercase">MR NOBODY TRADER</div></td>`,
    `</tr></table>`,
    `</td></tr>`,
    `<tr><td style="padding:24px 28px 20px">`,
    `<h1 class="nt-title" style="margin:0 0 8px;font-size:22px;line-height:1.25;color:#0f172a">Verify your email</h1>`,
    `<p class="nt-txt" style="margin:0 0 18px;font-size:14.5px;line-height:1.55;color:#475569">Use this 6-digit verification code to confirm your email address on NobodyTrader:</p>`,
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr><td align="center" class="nt-code-box" style="background:#eff6ff;border:1.5px solid #bfdbfe;border-radius:12px;padding:18px 14px">`,
    `<span class="nt-code" style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Courier New',monospace;font-size:32px;font-weight:800;letter-spacing:6px;color:#1d4ed8;user-select:all;-webkit-user-select:all">${code}</span>`,
    `</td></tr></table>`,
    `<p class="nt-txt" style="margin:18px 0 6px;font-size:13.5px;line-height:1.5;color:#334155"><strong>Expires in 10 minutes.</strong> This code is <strong>single-use</strong> and stops working after verification.</p>`,
    `<p class="nt-sub" style="margin:0;font-size:13px;line-height:1.5;color:#64748b">For your security, never share this code with anyone. If you did not create a NobodyTrader account, you can safely ignore this email.</p>`,
    `</td></tr>`,
    `<tr><td class="nt-ft" style="padding:14px 28px 22px;background:#f8fafc;border-top:1px solid #f1f5f9;font-size:12px;line-height:1.5;color:#64748b">`,
    `NobodyTrader &middot; MrNobody Trader &middot; Need help? <a class="nt-link" href="mailto:mrnobodytrader40@gmail.com" style="color:#2563eb;text-decoration:none">mrnobodytrader40@gmail.com</a>`,
    `</td></tr>`,
    `</table>`,
    `</td></tr></table></body></html>`,
  ].join("");
  return sendResendEmail(email, subject, { html, text });
}

async function getGoogleJwks() {
  if (_jwksCache.keys.length && Date.now() < _jwksCache.expiresAt) {
    return _jwksCache.keys;
  }
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(GOOGLE_JWKS_URL, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`JWKS HTTP ${r.status}`);
    const data = await r.json();
    if (!Array.isArray(data?.keys) || !data.keys.length) throw new Error("Invalid JWKS");
    _jwksCache = { keys: data.keys, expiresAt: Date.now() + 3600 * 1000 };
    return data.keys;
  } finally {
    clearTimeout(tid);
  }
}

async function verifyGoogleIdToken(idToken, expectedNonce) {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) throw new Error("Malformed ID token");
  const [hdrB64, payB64, sigB64] = parts;
  const header = JSON.parse(Buffer.from(hdrB64, "base64url").toString("utf8"));
  const payload = JSON.parse(Buffer.from(payB64, "base64url").toString("utf8"));
  if (header?.alg !== "RS256" || !header?.kid) throw new Error("Unsupported ID token algorithm");

  const keys = await getGoogleJwks();
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    _jwksCache = { keys: [], expiresAt: 0 };
    const freshKeys = await getGoogleJwks();
    jwk = freshKeys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error("Unknown Google signing key");

  const pubKey = createPublicKey({ key: jwk, format: "jwk" });
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${hdrB64}.${payB64}`);
  verifier.end();
  if (!verifier.verify(pubKey, Buffer.from(sigB64, "base64url"))) {
    throw new Error("Invalid ID token signature");
  }

  const now = Math.floor(Date.now() / 1000);
  if (!["https://accounts.google.com", "accounts.google.com"].includes(payload?.iss)) {
    throw new Error("Invalid ID token issuer");
  }
  if (payload?.aud !== googleAuthClientId()) {
    throw new Error("Invalid ID token audience");
  }
  if (!Number.isFinite(Number(payload?.exp)) || Number(payload.exp) <= now) {
    throw new Error("Expired ID token");
  }
  if (expectedNonce && payload?.nonce !== expectedNonce) {
    throw new Error("Invalid ID token nonce");
  }
  const sub = String(payload?.sub || "").trim();
  const email = String(payload?.email || "").trim().toLowerCase();
  if (!sub || !EMAIL_RE.test(email)) throw new Error("Missing Google subject or email");
  if (payload?.email_verified !== true) throw new Error("Google email is not verified");
  return {
    sub,
    email,
    name: String(payload?.name || email.split("@")[0] || "Trader").trim().slice(0, 80),
  };
}

function cookieFromRequest(req, name) {
  const cookie = String(req.headers?.cookie || "");
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : "";
}

function appendSetCookie(res, cookieStr) {
  const prev = typeof res.getHeader === "function" ? res.getHeader("Set-Cookie") : undefined;
  if (!prev) {
    res.setHeader("Set-Cookie", cookieStr);
  } else if (Array.isArray(prev)) {
    res.setHeader("Set-Cookie", [...prev, cookieStr]);
  } else {
    res.setHeader("Set-Cookie", [prev, cookieStr]);
  }
}

function resetHashesMatch(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sign(payload) {
  const body = b64url(JSON.stringify(payload));
  const signature = createHmac("sha256", process.env.AUTH_SECRET)
    .update(`v1.${body}`).digest();
  return `v1.${body}.${b64url(signature)}`;
}

function parseToken(token) {
  try {
    const [version, body, signature] = String(token).split(".");
    if (version !== "v1" || !body || !signature) return null;
    const expected = b64url(
      createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest(),
    );
    if (expected.length !== signature.length
      || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return null;
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!payload.exp || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

const HANDLE_RE = /^[a-z0-9_]{3,24}$/;

function normalizeHandleCore(raw) {
  let core = String(raw || "")
    .trim()
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (core.length < 3) core = (core + "_trader").slice(0, 12);
  return core.slice(0, 24);
}

async function claimUniqueHandle(baseRaw, userId) {
  const base = normalizeHandleCore(baseRaw).slice(0, 18);
  for (let i = 0; i < 6; i += 1) {
    const candidate = i === 0 ? base : `${base}_${i === 1 ? Math.floor(10 + Math.random() * 89) : randomUUID().slice(0, 4)}`;
    const claimed = await kv(["SET", `nt:handle:${candidate}`, userId, "NX"]);
    if (claimed) return `@${candidate}`;
    const owner = await kv(["GET", `nt:handle:${candidate}`]);
    if (owner === userId) return `@${candidate}`;
  }
  const fallback = `trader_${randomUUID().replace(/-/g, "").slice(0, 8)}`;
  await kv(["SET", `nt:handle:${fallback}`, userId]);
  return `@${fallback}`;
}

function publicUser(user) {
  const initials = user.name.split(/\s+/).slice(0, 2).map((p) => p[0]).join("").toUpperCase() || "NT";
  return {
    id: user.id, name: user.name, handle: user.handle || "", email: user.email,
    role: user.role, tier: user.tier || "Free", status: user.status || "active",
    emailVerified: Boolean(user.emailVerified),
    totpEnabled: Boolean(user.totpEnabled),
    authProviders: Array.isArray(user.authProviders) ? user.authProviders : ["password"],
    online: true, joinedAt: (user.createdAt || "").slice(0, 10),
    avatarInitials: initials, avatarUrl: user.avatarUrl || "",
    bio: "", specialty: "", country: "India",
    preferredLanguage: "English", experience: "",
  };
}

function tokenFromRequest(req) {
  const auth = String(req.headers?.authorization || "");
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const cookie = String(req.headers?.cookie || "");
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : "";
}

async function rateLimit(req, action, email) {
  const ip = String(req.headers?.["x-forwarded-for"] || "unknown").split(",")[0].trim();
  const limit = Number(process.env.AUTH_RATE_LIMIT || 20);
  const key = `nt:rl:${action}:${ip}:${email}`;
  const ipKey = `nt:rl:${action}:ip:${ip}`;
  const [count, ipCount] = await Promise.all([kv(["INCR", key]), kv(["INCR", ipKey])]);
  const expiries = [];
  if (count === 1) expiries.push(kv(["EXPIRE", key, 900]));
  if (ipCount === 1) expiries.push(kv(["EXPIRE", ipKey, 900]));
  if (expiries.length) await Promise.all(expiries);
  const ipLimit = Number(process.env.AUTH_IP_RATE_LIMIT || Math.max(limit * 3, 60));
  return count <= limit && ipCount <= ipLimit;
}

function isHttpsRequest(req) {
  const proto = String(req?.headers?.["x-forwarded-proto"] || "").toLowerCase();
  if (proto) return proto.includes("https");
  const origin = String(req?.headers?.origin || "").toLowerCase();
  return origin.startsWith("https://");
}

function requestOrigin(req) {
  const host = String(req?.headers?.["x-forwarded-host"] || req?.headers?.host || "").trim().toLowerCase();
  if (!host) return "";
  return `${isHttpsRequest(req) ? "https" : "http"}://${host}`;
}

function logGoogleAuth(stage, code, meta = {}) {
  try {
    console.warn("[auth:google-callback]", JSON.stringify({ stage, code, ...meta }));
  } catch { /* ignore */ }
}

async function issueSession(res, user, status = 200, redirectTo = "", req = null) {
  const jti = randomUUID().replace(/-/g, "");
  const exp = Math.floor(Date.now() / 1000) + TTL;
  await kv(["SET", `nt:session:${jti}`,
    JSON.stringify({ userId: user.id, email: user.email, exp, tv: user.tokenVersion }),
    "EX", TTL]);
  const token = sign({
    sub: user.id, email: user.email, role: user.role, jti,
    tv: user.tokenVersion, iat: Math.floor(Date.now() / 1000), exp,
  });
  const secure = isHttpsRequest(req || res.req);
  appendSetCookie(
    res,
    `${COOKIE}=${encodeURIComponent(token)}; Max-Age=${TTL}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`,
  );
  if (redirectTo) {
    res.setHeader("Location", redirectTo);
    return res.status(302).end();
  }
  return res.status(status).json({ ok: true, user: publicUser(user), expires_at: exp });
}

function reqProto(res) {
  return res.req?.headers?.["x-forwarded-proto"] || "";
}

async function currentUser(req) {
  const payload = parseToken(tokenFromRequest(req));
  if (!payload) return null;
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

function fail(res, status, error, message) {
  return res.status(status).json({ ok: false, error, message });
}

export default async function handler(req, res) {
  const reqStart = performance.now();
  if (typeof res.setHeader === "function") {
    const stamp = () => res.setHeader("X-Server-Timing", `total;dur=${Math.max(0, Math.round(performance.now() - reqStart))}`);
    if (typeof res.json === "function") {
      const origJson = res.json.bind(res);
      res.json = (body) => { stamp(); return origJson(body); };
    }
    if (typeof res.end === "function") {
      const origEnd = res.end.bind(res);
      res.end = (...args) => { stamp(); return origEnd(...args); };
    }
  }
  const action = String(req.query?.action || "status").toLowerCase();
  const missing = missingEnv();

  if (action === "status") {
    return res.status(200).json({
      ok: true, configured: missing.length === 0, provider: useSupabaseBackend() ? "supabase" : "vercel-kv",
      missing,
      message: missing.length === 0
        ? "Auth backend is ready."
        : `Set ${missing.join(", ")} in the Vercel project environment to enable login/signup.`,
    });
  }
  if (missing.length) {
    return res.status(503).json({
      ok: false, error: "not_configured", missing,
      message: `Auth backend is not configured yet. Set ${missing.join(", ")} in the server environment.`,
    });
  }

  try {
    if (req.method === "POST" && action === "signup") {
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const name = String(body.name || "").trim();
      const password = String(body.password || "");
      if (!EMAIL_RE.test(email)) return fail(res, 422, "invalid_email", "Enter a valid email address.");
      if (name.length < 2 || name.length > 80) return fail(res, 422, "invalid_name", "Enter your name (2-80 characters).");
      if (password.length < 8 || password.length > 72) return fail(res, 422, "weak_password", "Password must be 8 to 72 characters.");
      if (!(await rateLimit(req, "signup", email))) return fail(res, 429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
      const userId = `usr-${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const uniqueHandle = await claimUniqueHandle(body.username || email.split("@")[0], userId);
      const user = {
        id: userId,
        email, name,
        handle: uniqueHandle,
        role: roleForEmail(email), tier: "Free", status: "active",
        emailVerified: false, authProviders: ["password"],
        passwordHash: hashPassword(password), tokenVersion: 1,
        createdAt: new Date().toISOString(),
      };
      // NX guards the duplicate race between the check above and this write.
      const created = await kv(["SET", `nt:user:${email}`, JSON.stringify(user), "NX"]);
      if (!created) {
        const cleanH = uniqueHandle.replace(/^@/, "");
        if ((await kv(["GET", `nt:handle:${cleanH}`])) === userId) await kv(["DEL", `nt:handle:${cleanH}`]);
        return fail(res, 409, "email_exists", "An account with this email already exists. Please sign in.");
      }
      return res.status(201).json({
        ok: true,
        verificationRequired: true,
        user: publicUser(user),
        message: "Account created. Verify your email with the 6-digit code before signing in.",
      });
    }

    if (req.method === "POST" && action === "login") {
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const [allowed, raw] = await Promise.all([
        rateLimit(req, "login", email),
        email ? kv(["GET", `nt:user:${email}`]) : Promise.resolve(null),
      ]);
      if (!allowed) return fail(res, 429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
      const user = raw ? JSON.parse(raw) : null;
      if (user && !user.passwordHash && user.googleSub) {
        return fail(res, 401, "google_account_only", "This account uses Google Sign-In. Click Continue with Google to sign in.");
      }
      if (!user || !verifyPassword(String(body.password || ""), user.passwordHash)) {
        return fail(res, 401, "invalid_credentials", "Invalid email or password.");
      }
      if (user.status === "suspended") return fail(res, 403, "suspended", "This account is suspended.");
      if (user.emailVerified === false) {
        return res.status(403).json({
          ok: false,
          error: "email_not_verified",
          verificationRequired: true,
          message: "Please verify your email address before signing in.",
        });
      }
      if (user.totpEnabled && user.totpSecret) {
        const totpCode = String(body.totpCode || "").trim();
        const recCode = String(body.recoveryCode || "").trim().toUpperCase();
        if (!totpCode && !recCode) {
          return res.status(403).json({ ok: false, error: "totp_required", totpRequired: true, message: "Enter your 6-digit Google Authenticator code." });
        }
        let ok2fa = false;
        if (totpCode && verifyTotpCode(user.totpSecret, totpCode)) {
          ok2fa = true;
        } else if (recCode) {
          const recHash = hashOtpCode(recCode);
          const hashes = Array.isArray(user.totpRecoveryHashes) ? user.totpRecoveryHashes : [];
          const idx = hashes.indexOf(recHash);
          if (idx >= 0) {
            hashes.splice(idx, 1);
            user.totpRecoveryHashes = hashes;
            await kv(["SET", `nt:user:${email}`, JSON.stringify(user)]);
            ok2fa = true;
          }
        }
        if (!ok2fa) return fail(res, 401, "invalid_totp", "Invalid authenticator or recovery code.");
      }
      const expectedRole = roleForEmail(email);
      const needsRehash = passwordNeedsRehash(user.passwordHash);
      if (user.role !== expectedRole || needsRehash) {
        user.role = expectedRole;
        if (needsRehash) user.passwordHash = hashPassword(String(body.password || ""));
        await kv(["SET", `nt:user:${email}`, JSON.stringify(user)]);
      }
      return issueSession(res, user, 200, "", req);
    }

    if (req.method === "GET" && action === "me") {
      const user = await currentUser(req);
      if (!user) return fail(res, 401, "unauthorized", "Please sign in to continue.");
      return res.status(200).json({ ok: true, user: publicUser(user) });
    }

    if (req.method === "POST" && action === "username") {
      const me = await currentUser(req);
      if (!me) return fail(res, 401, "unauthorized", "Sign in to update your username.");
      if (!(await rateLimit(req, "username", me.id))) {
        return fail(res, 429, "rate_limited", "Too many username updates. Please wait a minute.");
      }
      const body = await readBody(req);
      const rawCore = String(body.username || "").trim().replace(/^@+/, "").toLowerCase();
      if (!HANDLE_RE.test(rawCore)) {
        return fail(res, 422, "invalid_username", "Username must be 3-24 characters using lowercase letters, numbers, or underscores.");
      }
      const nextHandle = `@${rawCore}`;
      if (me.handle === nextHandle) {
        return res.status(200).json({ ok: true, user: publicUser(me) });
      }
      const claimed = await kv(["SET", `nt:handle:${rawCore}`, me.id, "NX"]);
      if (!claimed) {
        const existingOwner = await kv(["GET", `nt:handle:${rawCore}`]);
        if (existingOwner !== me.id) {
          return fail(res, 409, "username_taken", "That @username is already taken. Choose another one.");
        }
      }
      const prevCore = String(me.handle || "").replace(/^@+/, "").toLowerCase();
      me.handle = nextHandle;
      await kv(["SET", `nt:user:${me.email}`, JSON.stringify(me)]);
      if (prevCore && prevCore !== rawCore) {
        const prevOwner = await kv(["GET", `nt:handle:${prevCore}`]);
        if (prevOwner === me.id) await kv(["DEL", `nt:handle:${prevCore}`]);
      }
      return res.status(200).json({ ok: true, user: publicUser(me) });
    }

    if (req.method === "POST" && action === "logout") {
      if (!requireTrustedOrigin(req, res)) return;
      const payload = parseToken(tokenFromRequest(req));
      if (payload?.jti) await kv(["DEL", `nt:session:${payload.jti}`]);
      const secure = String(req.headers?.["x-forwarded-proto"] || "").includes("https");
      res.setHeader("Set-Cookie",
        `${COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
      return res.status(200).json({ ok: true, message: "Signed out." });
    }

    if (req.method === "POST" && action === "change-password") {
      if (!requireTrustedOrigin(req, res)) return;
      const user = await currentUser(req);
      if (!user) return fail(res, 401, "unauthorized", "Please sign in to continue.");
      const body = await readBody(req);
      if (!verifyPassword(String(body.current_password || ""), user.passwordHash)) {
        return fail(res, 401, "invalid_credentials", "Current password is incorrect.");
      }
      const next = String(body.new_password || "");
      if (next.length < 8 || next.length > 72) return fail(res, 422, "weak_password", "Password must be 8 to 72 characters.");
      user.passwordHash = hashPassword(next);
      user.tokenVersion += 1; // invalidates every previously issued token
      await kv(["SET", `nt:user:${user.email}`, JSON.stringify(user)]);
      return issueSession(res, user, 200, "", req);
    }

    if (req.method === "POST" && action === "forgot-password") {
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      if (!(await rateLimit(req, "reset", email))) return fail(res, 429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
      const configured = emailConfigured();
      if (!configured) {
        return res.status(200).json({
          ok: true,
          delivery: "pending",
          message: "If that account exists, a reset link will be sent when email delivery is configured.",
        });
      }
      if (!isAllowedTestRecipient(email)) {
        return res.status(200).json({
          ok: true,
          delivery: "restricted",
          message: "Email delivery is limited to the configured test recipient in testing mode.",
        });
      }
      const raw = email ? await kv(["GET", `nt:user:${email}`]) : null;
      if (!raw) {
        logEmailDelivery("forgot-password", "skipped_missing_account");
      } else {
        const user = JSON.parse(raw);
        if (user.status === "suspended") {
          logEmailDelivery("forgot-password", "skipped_suspended");
        } else {
          const token = randomBytes(32).toString("base64url");
          await kv(["SET", `nt:reset:${email}`, JSON.stringify({
            tokenHash: hashResetToken(token),
            exp: Math.floor(Date.now() / 1000) + 1800,
          }), "EX", 1800]);
          const sendRes = await sendResetEmail(email, token);
          if (!sendRes.ok) {
            logEmailDelivery(
              "forgot-password",
              sendRes.reason === "network_error" ? "resend_network_error" : "resend_rejected",
              sendRes.status,
            );
            await kv(["DEL", `nt:reset:${email}`]);
            return res.status(200).json({
              ok: true,
              delivery: "failed",
              message: "Could not deliver email right now. Please try again later.",
            });
          }
          logEmailDelivery("forgot-password", "resend_accepted", sendRes.status);
        }
      }
      return res.status(200).json({
        ok: true,
        delivery: "email",
        message: "If that account exists, a reset link has been sent.",
      });
    }

    if (req.method === "POST" && action === "reset-password") {
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const token = String(body.token || "");
      const next = String(body.new_password || "");
      if (!(await rateLimit(req, "reset-confirm", email))) return fail(res, 429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
      if (next.length < 8 || next.length > 72) return fail(res, 422, "weak_password", "Password must be 8 to 72 characters.");
      const userRaw = await kv(["GET", `nt:user:${email}`]);
      const user = userRaw ? JSON.parse(userRaw) : null;
      const resetRaw = await kv([
        "EVAL",
        "local raw = redis.call('GET', KEYS[1]); if not raw then return false end; local ok, data = pcall(cjson.decode, raw); if (not ok) or data.tokenHash ~= ARGV[1] or tonumber(data.exp) <= tonumber(ARGV[2]) then return false end; redis.call('DEL', KEYS[1]); return raw;",
        "1",
        `nt:reset:${email}`,
        hashResetToken(token),
        String(Math.floor(Date.now() / 1000)),
      ]);
      if (!resetRaw || !user) {
        return fail(res, 400, "invalid_reset", "This reset link is invalid or has expired.");
      }
      user.passwordHash = hashPassword(next);
      user.tokenVersion = Number(user.tokenVersion || 1) + 1;
      await kv(["SET", `nt:user:${email}`, JSON.stringify(user)]);
      return issueSession(res, user, 200, "", req);
    }

    if (req.method === "POST" && action === "resend-verification") {
      if (!requireTrustedOrigin(req, res)) return;
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return fail(res, 422, "invalid_email", "Enter a valid email address.");
      if (!(await rateLimit(req, "verify-resend", email))) {
        return fail(res, 429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
      }
      const configured = emailConfigured();
      if (!configured) {
        return res.status(200).json({
          ok: true,
          delivery: "pending",
          message: "If an unverified account exists for this email, a verification link will be sent when email delivery is configured.",
        });
      }
      if (!isAllowedTestRecipient(email)) {
        return res.status(200).json({
          ok: true,
          delivery: "restricted",
          message: "Email delivery is limited to the configured test recipient in testing mode.",
        });
      }
      const raw = await kv(["GET", `nt:user:${email}`]);
      if (!raw) {
        logEmailDelivery("resend-verification", "skipped_missing_account");
      } else {
        const user = JSON.parse(raw);
        if (user.status === "suspended") {
          logEmailDelivery("resend-verification", "skipped_suspended");
        } else if (user.emailVerified === true) {
          logEmailDelivery("resend-verification", "skipped_already_verified");
        } else {
          const token = randomBytes(32).toString("base64url");
          await kv(["SET", `nt:verify:${email}`, JSON.stringify({
            tokenHash: hashResetToken(token),
            exp: Math.floor(Date.now() / 1000) + 1800,
          }), "EX", 1800]);
          const sendRes = await sendVerificationEmail(email, token);
          if (!sendRes.ok) {
            logEmailDelivery(
              "resend-verification",
              sendRes.reason === "network_error" ? "resend_network_error" : "resend_rejected",
              sendRes.status,
            );
            await kv(["DEL", `nt:verify:${email}`]);
            return res.status(200).json({
              ok: true,
              delivery: "failed",
              message: "Could not deliver email right now. Please try again later.",
            });
          }
          logEmailDelivery("resend-verification", "resend_accepted", sendRes.status);
        }
      }
      return res.status(200).json({
        ok: true,
        delivery: "email",
        message: "If an unverified account exists for this email, a verification link has been sent.",
      });
    }

    if (req.method === "POST" && action === "verify-email") {
      if (!requireTrustedOrigin(req, res)) return;
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const token = String(body.token || "");
      if (!EMAIL_RE.test(email) || !token) {
        return fail(res, 400, "invalid_verification", "This verification link is invalid or has expired.");
      }
      if (!(await rateLimit(req, "verify-confirm", email))) {
        return fail(res, 429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
      }
      const verifyRaw = await kv([
        "EVAL",
        "local raw = redis.call('GET', KEYS[1]); if not raw then return false end; local ok, data = pcall(cjson.decode, raw); if (not ok) or data.tokenHash ~= ARGV[1] or tonumber(data.exp) <= tonumber(ARGV[2]) then return false end; redis.call('DEL', KEYS[1]); return raw;",
        "1",
        `nt:verify:${email}`,
        hashResetToken(token),
        String(Math.floor(Date.now() / 1000)),
      ]);
      const userRaw = verifyRaw ? await kv(["GET", `nt:user:${email}`]) : null;
      const user = userRaw ? JSON.parse(userRaw) : null;
      if (!verifyRaw || !user || user.status === "suspended") {
        return fail(res, 400, "invalid_verification", "This verification link is invalid or has expired.");
      }
      user.emailVerified = true;
      user.emailVerifiedAt = new Date().toISOString();
      await kv(["SET", `nt:user:${email}`, JSON.stringify(user)]);
      return res.status(200).json({ ok: true, verified: true, message: "Your email has been verified." });
    }

    if (req.method === "GET" && action === "google-status") {
      return res.status(200).json({ ok: true, configured: googleAuthConfigured() });
    }

    if (req.method === "POST" && action === "google-start") {
      if (!requireTrustedOrigin(req, res)) return;
      if (!googleAuthConfigured()) {
        return fail(res, 503, "google_auth_not_configured", "Google Sign-In is not configured on the server yet.");
      }
      const body = await readBody(req).catch(() => ({}));
      const safeHash = String(body?.returnHash || "") === "#signup" ? "#signup" : "#signin";
      let redirectOrigin = "";
      try { redirectOrigin = new URL(googleAuthRedirectUri()).origin; } catch { redirectOrigin = ""; }
      const currentOrigin = requestOrigin(req);
      if (redirectOrigin && currentOrigin && currentOrigin !== redirectOrigin) {
        logGoogleAuth("google-start", "canonical_redirect", { hostMismatch: true });
        return res.status(200).json({
          ok: true,
          redirectOrigin,
          canonicalUrl: `${redirectOrigin}/${safeHash}?gstart=1`,
        });
      }
      if (!(await rateLimit(req, "google-start", "ip"))) {
        return fail(res, 429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
      }
      const actor = await currentUser(req);
      const state = randomBytes(24).toString("base64url");
      const nonce = randomBytes(24).toString("base64url");
      const codeVerifier = randomBytes(32).toString("base64url");
      const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
      const exp = Math.floor(Date.now() / 1000) + 300;
      await kv([
        "SET",
        `nt:auth:gstate:${state}`,
        JSON.stringify({
          state,
          nonce,
          codeVerifier,
          linkUserEmail: actor ? actor.email : "",
          exp,
        }),
        "EX",
        300,
      ]);
      const txToken = sign({ state, exp });
      const secure = isHttpsRequest(req);
      appendSetCookie(
        res,
        `${GAUTH_TX_COOKIE}=${encodeURIComponent(txToken)}; Max-Age=300; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`,
      );
      const params = new URLSearchParams({
        client_id: googleAuthClientId(),
        redirect_uri: googleAuthRedirectUri(),
        response_type: "code",
        scope: GOOGLE_AUTH_SCOPE,
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        prompt: "select_account",
      });
      return res.status(200).json({ ok: true, authUrl: `${GOOGLE_AUTH_URL}?${params.toString()}` });
    }

    if (req.method === "GET" && action === "google-callback") {
      const jsonMode = String(req.query?.format || "").toLowerCase() === "json";
      const failCb = (status, code, msg) => {
        if (jsonMode) return fail(res, status, code, msg);
        res.setHeader("Location", `/#signin?gerr=${encodeURIComponent(msg)}&gcode=${encodeURIComponent(code)}`);
        return res.status(302).end();
      };
      if (!googleAuthConfigured()) {
        logGoogleAuth("config", "google_auth_not_configured");
        return failCb(503, "google_auth_not_configured", "Google Sign-In is not configured.");
      }
      if (req.query?.error) {
        logGoogleAuth("oauth_prompt", "oauth_denied");
        return failCb(400, "oauth_denied", "Google sign-in was cancelled or denied.");
      }
      const state = String(req.query?.state || "").trim();
      const code = String(req.query?.code || "").trim();
      const txRaw = cookieFromRequest(req, GAUTH_TX_COOKIE);
      const txPayload = parseToken(txRaw);
      const secure = isHttpsRequest(req);
      appendSetCookie(
        res,
        `${GAUTH_TX_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`,
      );
      if (!txRaw || !txPayload?.state) {
        logGoogleAuth("state", "missing_tx_cookie", { hasState: Boolean(state), hasTxCookie: Boolean(txRaw) });
        return failCb(400, "invalid_state", "Google sign-in session cookie was missing or expired. Please try again.");
      }
      if (!state || txPayload.state !== state || !code || code.length > 2048) {
        logGoogleAuth("state", "state_mismatch", { hasState: Boolean(state), hasCode: Boolean(code) });
        return failCb(400, "invalid_state", "Google sign-in state mismatch. Please try again.");
      }
      const stateRaw = await kv(["EVAL", CONSUME_LUA, "1", `nt:auth:gstate:${state}`]);
      if (!stateRaw) {
        logGoogleAuth("state", "kv_state_missing");
        return failCb(400, "invalid_state", "Google sign-in session expired or was already used.");
      }
      const stateData = JSON.parse(stateRaw);
      if (!stateData?.exp || stateData.exp <= Math.floor(Date.now() / 1000)) {
        logGoogleAuth("state", "kv_state_expired");
        return failCb(400, "invalid_state", "Google sign-in session expired. Please try again.");
      }

      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 8000);
      let tokenJson;
      try {
        const tr = await fetch(GOOGLE_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            code,
            client_id: googleAuthClientId(),
            client_secret: googleAuthClientSecret(),
            redirect_uri: googleAuthRedirectUri(),
            grant_type: "authorization_code",
            code_verifier: stateData.codeVerifier,
          }).toString(),
          signal: ctrl.signal,
        });
        tokenJson = await tr.json().catch(() => ({}));
        if (!tr.ok || !tokenJson?.id_token) {
          logGoogleAuth("token_exchange", "oauth_exchange_failed", { httpStatus: tr.status, hasIdToken: Boolean(tokenJson?.id_token) });
          return failCb(502, "oauth_exchange_failed", "Could not verify Google sign-in response.");
        }
      } catch (err) {
        logGoogleAuth("token_exchange", "oauth_exchange_error", { aborted: err?.name === "AbortError" });
        return failCb(502, "oauth_exchange_failed", "Could not reach Google token service.");
      } finally {
        clearTimeout(tid);
      }

      let gUser;
      try {
        gUser = await verifyGoogleIdToken(tokenJson.id_token, stateData.nonce);
      } catch (err) {
        logGoogleAuth("id_token", "invalid_id_token", { reason: String(err?.message || "unknown").slice(0, 64) });
        return failCb(401, "invalid_id_token", "Could not verify your Google identity token.");
      }

      const linkedEmail = await kv(["GET", `nt:auth:google:${gUser.sub}`]);
      if (linkedEmail) {
        const existingRaw = await kv(["GET", `nt:user:${linkedEmail}`]);
        if (!existingRaw) {
          logGoogleAuth("user_lookup", "account_missing");
          return failCb(404, "account_missing", "Linked account not found.");
        }
        const user = JSON.parse(existingRaw);
        if (user.status === "suspended") {
          logGoogleAuth("user_lookup", "suspended");
          return failCb(403, "suspended", "This account is suspended.");
        }
        user.role = roleForEmail(user.email);
        user.emailVerified = true;
        await kv(["SET", `nt:user:${user.email}`, JSON.stringify(user)]);
        try {
          return await issueSession(res, user, 200, jsonMode ? "" : "/#profile", req);
        } catch {
          logGoogleAuth("session", "session_failed");
          return failCb(502, "session_failed", "Could not create your login session.");
        }
      }

      const existingByEmailRaw = await kv(["GET", `nt:user:${gUser.email}`]);
      if (!existingByEmailRaw) {
        const gUserId = `usr-${randomUUID().replace(/-/g, "").slice(0, 16)}`;
        const gHandle = await claimUniqueHandle(gUser.email.split("@")[0], gUserId);
        const newUser = {
          id: gUserId,
          email: gUser.email,
          name: gUser.name,
          handle: gHandle,
          role: roleForEmail(gUser.email),
          tier: "Free",
          status: "active",
          emailVerified: true,
          googleSub: gUser.sub,
          authProviders: ["google"],
          passwordHash: "",
          tokenVersion: 1,
          createdAt: new Date().toISOString(),
        };
        const created = await kv(["SET", `nt:user:${gUser.email}`, JSON.stringify(newUser), "NX"]);
        if (!created) {
          logGoogleAuth("account_create", "link_required");
          return failCb(409, "link_required", "An account with this email already exists. Sign in to link Google.");
        }
        const subClaimed = await kv(["SET", `nt:auth:google:${gUser.sub}`, gUser.email, "NX"]);
        if (!subClaimed) {
          await kv(["DEL", `nt:user:${gUser.email}`]);
          logGoogleAuth("account_create", "google_already_linked");
          return failCb(409, "google_already_linked", "This Google account is already linked.");
        }
        try {
          return await issueSession(res, newUser, 201, jsonMode ? "" : "/#profile", req);
        } catch {
          logGoogleAuth("session", "session_failed");
          return failCb(502, "session_failed", "Could not create your login session.");
        }
      }

      const existingUser = JSON.parse(existingByEmailRaw);
      if (existingUser.status === "suspended") {
        logGoogleAuth("user_lookup", "suspended");
        return failCb(403, "suspended", "This account is suspended.");
      }
      if (existingUser.googleSub && existingUser.googleSub !== gUser.sub) {
        logGoogleAuth("account_link", "google_mismatch");
        return failCb(409, "google_mismatch", "This email is already linked to a different Google account.");
      }

      if (stateData.linkUserEmail && stateData.linkUserEmail === gUser.email) {
        await withAuthLock(`nt:lock:user:${gUser.email}`, async () => {
          const freshRaw = await kv(["GET", `nt:user:${gUser.email}`]);
          const fresh = freshRaw ? JSON.parse(freshRaw) : existingUser;
          if (fresh.googleSub && fresh.googleSub !== gUser.sub) throw new Error("google_mismatch");
          const subClaimed = await kv(["SET", `nt:auth:google:${gUser.sub}`, gUser.email, "NX"]);
          if (!subClaimed) throw new Error("google_already_linked");
          fresh.googleSub = gUser.sub;
          fresh.emailVerified = true;
          fresh.authProviders = [...new Set([...(fresh.authProviders || ["password"]), "google"])];
          await kv(["SET", `nt:user:${gUser.email}`, JSON.stringify(fresh)]);
        });
        const updated = JSON.parse(await kv(["GET", `nt:user:${gUser.email}`]));
        try {
          return await issueSession(res, updated, 200, jsonMode ? "" : "/#profile", req);
        } catch {
          logGoogleAuth("session", "session_failed");
          return failCb(502, "session_failed", "Could not create your login session.");
        }
      }

      logGoogleAuth("account_link", "link_required");
      const linkToken = randomBytes(24).toString("base64url");
      await kv([
        "SET",
        `nt:auth:glink:${linkToken}`,
        JSON.stringify({ email: gUser.email, sub: gUser.sub, exp: Math.floor(Date.now() / 1000) + 600 }),
        "EX",
        600,
      ]);
      if (jsonMode) {
        return res.status(409).json({
          ok: false,
          error: "link_required",
          requiresLink: true,
          linkToken,
          email: gUser.email,
          message: "An account with this email already exists. Enter your password to link Google Sign-In.",
        });
      }
      res.setHeader("Location", `/#signin?glink=${encodeURIComponent(linkToken)}&email=${encodeURIComponent(gUser.email)}`);
      return res.status(302).end();
    }

    if (req.method === "POST" && action === "google-link") {
      if (!requireTrustedOrigin(req, res)) return;
      const body = await readBody(req);
      const linkToken = String(body.linkToken || "").trim();
      const password = String(body.password || "");
      if (!linkToken || !password) return fail(res, 400, "invalid_link_request", "Missing link token or password.");
      const linkRaw = await kv(["GET", `nt:auth:glink:${linkToken}`]);
      if (!linkRaw) return fail(res, 400, "link_expired", "Google link request expired. Please try Continue with Google again.");
      const linkData = JSON.parse(linkRaw);
      if (!linkData?.exp || linkData.exp <= Math.floor(Date.now() / 1000)) {
        await kv(["DEL", `nt:auth:glink:${linkToken}`]);
        return fail(res, 400, "link_expired", "Google link request expired. Please try Continue with Google again.");
      }
      if (!(await rateLimit(req, "google-link", linkData.email))) {
        return fail(res, 429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
      }
      const userRaw = await kv(["GET", `nt:user:${linkData.email}`]);
      const user = userRaw ? JSON.parse(userRaw) : null;
      if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
        return fail(res, 401, "invalid_credentials", "Invalid password. Account linking was not approved.");
      }
      if (user.status === "suspended") return fail(res, 403, "suspended", "This account is suspended.");
      const consumed = await kv(["EVAL", CONSUME_LUA, "1", `nt:auth:glink:${linkToken}`]);
      if (!consumed) return fail(res, 400, "link_expired", "Google link request was already used.");

      const linkedUser = await withAuthLock(`nt:lock:user:${linkData.email}`, async () => {
        const fresh = JSON.parse(await kv(["GET", `nt:user:${linkData.email}`]));
        if (fresh.googleSub && fresh.googleSub !== linkData.sub) {
          throw new Error("google_mismatch");
        }
        const claimed = await kv(["SET", `nt:auth:google:${linkData.sub}`, linkData.email, "NX"]);
        if (!claimed && (await kv(["GET", `nt:auth:google:${linkData.sub}`])) !== linkData.email) {
          throw new Error("google_already_linked");
        }
        fresh.googleSub = linkData.sub;
        fresh.emailVerified = true;
        fresh.role = roleForEmail(fresh.email);
        fresh.authProviders = [...new Set([...(fresh.authProviders || ["password"]), "google"])];
        await kv(["SET", `nt:user:${fresh.email}`, JSON.stringify(fresh)]);
        return fresh;
      });
      return issueSession(res, linkedUser, 200, "", req);
    }

    if (req.method === "POST" && action === "send-otp") {
      if (!requireTrustedOrigin(req, res)) return;
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return fail(res, 422, "invalid_email", "Enter a valid email address.");
      if (!(await rateLimit(req, "otp-send", email))) {
        return fail(res, 429, "rate_limited", "Too many verification code requests. Please wait.");
      }
      // Atomic cooldown claim BEFORE account lookup prevents both concurrent double-sends and account enumeration.
      const cdClaimed = await kv(["SET", `nt:otp_cd:${email}`, "1", "NX", "EX", 60]);
      if (!cdClaimed) {
        return fail(res, 429, "cooldown", "Please wait 60 seconds before requesting another code.");
      }
      if (!emailConfigured()) {
        await kv(["DEL", `nt:otp_cd:${email}`]);
        return res.status(200).json({ ok: true, delivery: "pending", message: "If an unverified account exists, a verification code will be sent when email is configured." });
      }
      if (!isAllowedTestRecipient(email)) {
        await kv(["DEL", `nt:otp_cd:${email}`]);
        return res.status(200).json({ ok: true, delivery: "restricted", message: "Email delivery is restricted in testing mode." });
      }
      const raw = await kv(["GET", `nt:user:${email}`]);
      if (!raw) {
        logEmailDelivery("send-otp", "skipped_missing_account");
      } else {
        const user = JSON.parse(raw);
        if (user.status === "suspended") {
          logEmailDelivery("send-otp", "skipped_suspended");
        } else if (user.emailVerified === true) {
          logEmailDelivery("send-otp", "skipped_already_verified");
        } else {
          const code = String(randomInt(100000, 1000000));
          await Promise.all([
            kv(["SET", `nt:otp:${email}`, JSON.stringify({ codeHash: hashOtpCode(code), exp: Math.floor(Date.now() / 1000) + 600 }), "EX", 600]),
            kv(["DEL", `nt:otp_tries:${email}`]),
          ]);
          const sendRes = await sendOtpEmail(email, code);
          if (!sendRes.ok) {
            logEmailDelivery("send-otp", sendRes.reason === "network_error" ? "resend_network_error" : "resend_rejected", sendRes.status);
            await Promise.all([kv(["DEL", `nt:otp:${email}`]), kv(["DEL", `nt:otp_cd:${email}`])]);
            return res.status(200).json({ ok: true, delivery: "failed", message: "Could not deliver verification code right now." });
          }
          logEmailDelivery("send-otp", "resend_accepted", sendRes.status);
        }
      }
      return res.status(200).json({ ok: true, delivery: "email", message: "If an unverified account exists for this email, a 6-digit verification code has been sent." });
    }

    if (req.method === "POST" && action === "verify-otp") {
      if (!requireTrustedOrigin(req, res)) return;
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const code = String(body.code || "").replace(/\s+/g, "");
      if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(code)) {
        return fail(res, 400, "invalid_otp", "Enter a valid email and 6-digit verification code.");
      }
      if (!(await rateLimit(req, "otp-verify", email))) {
        return fail(res, 429, "rate_limited", "Too many verification attempts. Please wait.");
      }
      const otpRaw = await kv([
        "EVAL",
        "local raw = redis.call('GET', KEYS[1]); if not raw then return false end; local ok, data = pcall(cjson.decode, raw); if (not ok) or data.codeHash ~= ARGV[1] or tonumber(data.exp) <= tonumber(ARGV[2]) then return false end; redis.call('DEL', KEYS[1]); return raw;",
        "1",
        `nt:otp:${email}`,
        hashOtpCode(code),
        String(Math.floor(Date.now() / 1000)),
      ]);
      if (!otpRaw) {
        const tries = Number(await kv(["INCR", `nt:otp_tries:${email}`]));
        if (tries === 1) await kv(["EXPIRE", `nt:otp_tries:${email}`, 600]);
        if (tries >= 5) {
          await Promise.all([kv(["DEL", `nt:otp:${email}`]), kv(["DEL", `nt:otp_tries:${email}`])]);
          return fail(res, 429, "otp_locked", "Too many incorrect attempts. Please request a new verification code.");
        }
        return fail(res, 400, "invalid_otp", "This verification code is invalid or has expired.");
      }
      await kv(["DEL", `nt:otp_tries:${email}`]);
      const userRaw = await kv(["GET", `nt:user:${email}`]);
      const user = userRaw ? JSON.parse(userRaw) : null;
      if (!user || user.status === "suspended") {
        return fail(res, 400, "invalid_otp", "This verification code is invalid or has expired.");
      }
      if (user.emailVerified === true) {
        return res.status(200).json({ ok: true, verified: true, message: "Your email is already verified." });
      }
      user.emailVerified = true;
      user.emailVerifiedAt = new Date().toISOString();
      await kv(["SET", `nt:user:${email}`, JSON.stringify(user)]);
      return res.status(200).json({ ok: true, verified: true, message: "Your email has been verified." });
    }

    if (req.method === "POST" && action === "totp-setup") {
      if (!requireTrustedOrigin(req, res)) return;
      const me = await currentUser(req);
      if (!me) return fail(res, 401, "unauthorized", "Please sign in first.");
      if (!(await rateLimit(req, "totp-setup", me.id))) return fail(res, 429, "rate_limited", "Too many attempts.");
      const secret = base32Encode(randomBytes(20));
      await kv(["SET", `nt:totp_pending:${me.id}`, secret, "EX", 600]);
      const label = encodeURIComponent(`Mr Nobody Trader:${me.email}`);
      const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent("Mr Nobody Trader")}&digits=6&period=30`;
      return res.status(200).json({ ok: true, secret, otpauthUrl });
    }

    if (req.method === "POST" && action === "totp-enable") {
      if (!requireTrustedOrigin(req, res)) return;
      const me = await currentUser(req);
      if (!me) return fail(res, 401, "unauthorized", "Please sign in first.");
      if (!(await rateLimit(req, "totp-enable", me.id))) return fail(res, 429, "rate_limited", "Too many attempts.");
      const body = await readBody(req);
      const pending = await kv(["GET", `nt:totp_pending:${me.id}`]);
      if (!pending || !verifyTotpCode(pending, body.code)) {
        return fail(res, 400, "invalid_totp", "Invalid 6-digit authenticator code.");
      }
      const recoveryCodes = generateRecoveryCodes(8);
      me.totpEnabled = true;
      me.totpSecret = pending;
      me.totpRecoveryHashes = recoveryCodes.map((c) => hashOtpCode(c));
      await Promise.all([
        kv(["SET", `nt:user:${me.email}`, JSON.stringify(me)]),
        kv(["DEL", `nt:totp_pending:${me.id}`]),
      ]);
      return res.status(200).json({ ok: true, totpEnabled: true, recoveryCodes });
    }

    if (req.method === "POST" && action === "totp-disable") {
      if (!requireTrustedOrigin(req, res)) return;
      const me = await currentUser(req);
      if (!me) return fail(res, 401, "unauthorized", "Please sign in first.");
      if (!(await rateLimit(req, "totp-disable", me.id))) return fail(res, 429, "rate_limited", "Too many attempts.");
      const body = await readBody(req);
      if (!me.totpEnabled || !me.totpSecret) return res.status(200).json({ ok: true, totpEnabled: false });
      const totpOk = verifyTotpCode(me.totpSecret, body.code);
      const recHash = body.recoveryCode ? hashOtpCode(String(body.recoveryCode).trim().toUpperCase()) : "";
      const recOk = Boolean(recHash && Array.isArray(me.totpRecoveryHashes) && me.totpRecoveryHashes.includes(recHash));
      if (!totpOk && !recOk) {
        return fail(res, 401, "invalid_totp", "Enter a valid authenticator or recovery code to disable 2FA.");
      }
      me.totpEnabled = false;
      delete me.totpSecret;
      delete me.totpRecoveryHashes;
      await kv(["SET", `nt:user:${me.email}`, JSON.stringify(me)]);
      return res.status(200).json({ ok: true, totpEnabled: false });
    }

    return fail(res, 405, "method_not_allowed", "Method/action not supported.");
  } catch (err) {
    if (bodyErrorResponse(res, err)) return;
    console.error("[auth:kv_error]", String(err?.message || "unknown_error").slice(0, 80));
    return res.status(502).json({
      ok: false, error: "auth_request_failed",
      message: "Auth backend could not complete this request. Please try again.",
    });
  }
}
