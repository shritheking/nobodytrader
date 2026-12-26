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

import { createHmac, pbkdf2Sync, randomBytes, timingSafeEqual, randomUUID, createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { bodyErrorResponse, readBody, requireTrustedOrigin, roleForEmail } from "./_workspace.js";

export const config = { api: { bodyParser: false } };

const COOKIE = "nt_session";
const TTL = 7 * 24 * 3600;
const ITERATIONS = 310000;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function missingEnv() {
  const missing = [];
  if (!process.env.AUTH_SECRET?.trim()) missing.push("AUTH_SECRET");
  if (!process.env.KV_REST_API_URL?.trim()) missing.push("KV_REST_API_URL");
  if (!process.env.KV_REST_API_TOKEN?.trim()) missing.push("KV_REST_API_TOKEN");
  return missing;
}

async function kv(command) {
  const r = await fetch(process.env.KV_REST_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.error) throw new Error(`KV request failed (HTTP ${r.status})`);
  return data.result;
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

async function sendResetEmail(email, token) {
  if (!emailConfigured()) return false;
  const base = process.env.APP_BASE_URL.trim().replace(/\/$/, "");
  const link = `${base}/#reset-password?email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM.trim(),
        to: [email],
        subject: "Reset your NobodyTrader password",
        text: `Use this link to choose a new password. It expires in 30 minutes.\n\n${link}\n`,
      }),
    });
    return response.ok;
  } catch {
    return false;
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

function publicUser(user) {
  const initials = user.name.split(/\s+/).slice(0, 2).map((p) => p[0]).join("").toUpperCase() || "NT";
  return {
    id: user.id, name: user.name, handle: user.handle || "", email: user.email,
    role: user.role, tier: user.tier || "Free", status: user.status || "active",
    online: true, joinedAt: (user.createdAt || "").slice(0, 10),
    avatarInitials: initials, bio: "", specialty: "", country: "India",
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

async function issueSession(res, user, status = 200) {
  const jti = randomUUID().replace(/-/g, "");
  const exp = Math.floor(Date.now() / 1000) + TTL;
  await kv(["SET", `nt:session:${jti}`,
    JSON.stringify({ userId: user.id, email: user.email, exp, tv: user.tokenVersion }),
    "EX", TTL]);
  const token = sign({
    sub: user.id, email: user.email, role: user.role, jti,
    tv: user.tokenVersion, iat: Math.floor(Date.now() / 1000), exp,
  });
  const secure = String(reqProto(res)).includes("https");
  res.setHeader("Set-Cookie",
    `${COOKIE}=${encodeURIComponent(token)}; Max-Age=${TTL}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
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
  if (user.status === "suspended" || payload.tv !== user.tokenVersion) return null;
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
      ok: true, configured: missing.length === 0, provider: "vercel-kv",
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
      if (await kv(["GET", `nt:user:${email}`])) {
        return fail(res, 409, "email_exists", "An account with this email already exists. Please sign in.");
      }
      const user = {
        id: `usr-${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        email, name,
        handle: "@" + email.split("@")[0].replace(/[^a-z0-9_]+/g, "_"),
        role: roleForEmail(email), tier: "Free", status: "active",
        passwordHash: hashPassword(password), tokenVersion: 1,
        createdAt: new Date().toISOString(),
      };
      // NX guards the duplicate race between the check above and this write.
      const created = await kv(["SET", `nt:user:${email}`, JSON.stringify(user), "NX"]);
      if (!created) return fail(res, 409, "email_exists", "An account with this email already exists. Please sign in.");
      return issueSession(res, user, 201);
    }

    if (req.method === "POST" && action === "login") {
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      if (!(await rateLimit(req, "login", email))) return fail(res, 429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
      const raw = await kv(["GET", `nt:user:${email}`]);
      const user = raw ? JSON.parse(raw) : null;
      if (!user || !verifyPassword(String(body.password || ""), user.passwordHash)) {
        return fail(res, 401, "invalid_credentials", "Invalid email or password.");
      }
      if (user.status === "suspended") return fail(res, 403, "suspended", "This account is suspended.");
      user.role = roleForEmail(email);
      if (passwordNeedsRehash(user.passwordHash)) user.passwordHash = hashPassword(String(body.password || ""));
      await kv(["SET", `nt:user:${email}`, JSON.stringify(user)]);
      return issueSession(res, user);
    }

    if (req.method === "GET" && action === "me") {
      const user = await currentUser(req);
      if (!user) return fail(res, 401, "unauthorized", "Please sign in to continue.");
      return res.status(200).json({ ok: true, user: publicUser(user) });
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
      return issueSession(res, user);
    }

    if (req.method === "POST" && action === "forgot-password") {
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      if (!(await rateLimit(req, "reset", email))) return fail(res, 429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
      const raw = email ? await kv(["GET", `nt:user:${email}`]) : null;
      if (raw) {
        const token = randomBytes(32).toString("base64url");
        await kv(["SET", `nt:reset:${email}`, JSON.stringify({
          tokenHash: hashResetToken(token),
          exp: Math.floor(Date.now() / 1000) + 1800,
        }), "EX", 1800]);
        if (emailConfigured()) await sendResetEmail(email, token);
      }
      const configured = emailConfigured();
      return res.status(200).json({
        ok: true,
        delivery: configured ? "email" : "pending",
        message: configured
          ? "If that account exists, a reset link has been sent."
          : "If that account exists, a reset link will be sent when email delivery is configured.",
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
      return issueSession(res, user);
    }

    return fail(res, 405, "method_not_allowed", "Method/action not supported.");
  } catch (err) {
    if (bodyErrorResponse(res, err)) return;
    return res.status(502).json({
      ok: false, error: "auth_request_failed",
      message: "Auth backend could not complete this request. Please try again.",
    });
  }
}
