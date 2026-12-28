import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const kvStore = new Map();
const sentEmails = [];

const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const s = String(url);
  if (s.includes("mock-kv.local")) {
    const body = JSON.parse(init?.body || "[]");
    const cmd = String(body[0]).toUpperCase();
    const k = body[1];
    if (cmd === "GET") return new Response(JSON.stringify({ result: kvStore.get(k) ?? null }), { status: 200 });
    if (cmd === "SET") {
      if (body.includes("NX") && kvStore.has(k)) return new Response(JSON.stringify({ result: null }), { status: 200 });
      kvStore.set(k, String(body[2]));
      return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
    }
    if (cmd === "DEL") { kvStore.delete(k); return new Response(JSON.stringify({ result: 1 }), { status: 200 }); }
    if (cmd === "INCR") {
      const n = Number(kvStore.get(k) || 0) + 1;
      kvStore.set(k, String(n));
      return new Response(JSON.stringify({ result: n }), { status: 200 });
    }
    if (cmd === "EXPIRE") return new Response(JSON.stringify({ result: 1 }), { status: 200 });
    if (cmd === "EVAL") {
      // Simulate atomic OTP verify-and-consume script
      const key = body[3];
      const expectedHash = body[4];
      const nowSec = Number(body[5]);
      const raw = kvStore.get(key);
      if (!raw) return new Response(JSON.stringify({ result: null }), { status: 200 });
      const data = JSON.parse(raw);
      if (data.codeHash !== expectedHash || Number(data.exp) <= nowSec) {
        return new Response(JSON.stringify({ result: null }), { status: 200 });
      }
      kvStore.delete(key);
      return new Response(JSON.stringify({ result: raw }), { status: 200 });
    }
    return new Response(JSON.stringify({ result: null }), { status: 200 });
  }
  if (s === "https://api.resend.com/emails") {
    sentEmails.push(JSON.parse(init?.body || "{}"));
    return new Response(JSON.stringify({ id: "re_test_1" }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return origFetch(url, init);
};

process.env.KV_REST_API_URL = "https://mock-kv.local";
process.env.KV_REST_API_TOKEN = "mock-token";
process.env.AUTH_SECRET = "test-otp-totp-secret-0123456789abcdef";
process.env.RESEND_API_KEY = "re_mock_key";
process.env.EMAIL_FROM = "noreply@nobodytrader.com";
process.env.APP_BASE_URL = "http://127.0.0.1";
delete process.env.RESEND_TEST_TO;

const { default: authHandler } = await import("../../api/auth.js");

function b32Decode(str) {
  const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, val = 0; const out = [];
  for (const ch of str.toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    const i = alpha.indexOf(ch); if (i < 0) continue;
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function totpNow(secret) {
  const key = b32Decode(secret);
  const buf = Buffer.alloc(8);
  let c = BigInt(Math.floor(Date.now() / 30000));
  for (let i = 7; i >= 0; i--) { buf[i] = Number(c & 0xffn); c >>= 8n; }
  const h = createHmac("sha1", key).update(buf).digest();
  const o = h[h.length - 1] & 0x0f;
  const bin = ((h[o] & 0x7f) << 24) | ((h[o + 1] & 0xff) << 16) | ((h[o + 2] & 0xff) << 8) | (h[o + 3] & 0xff);
  return String(bin % 1000000).padStart(6, "0");
}

async function call(action, body = {}, cookie = "") {
  let status = 200, jsonBody = null;
  const headersOut = {};
  const req = {
    method: action === "me" ? "GET" : "POST",
    url: `/api/auth?action=${action}`,
    query: { action },
    headers: { host: "127.0.0.1", origin: "http://127.0.0.1", "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body,
  };
  const res = {
    setHeader(k, v) { headersOut[k.toLowerCase()] = v; },
    status(c) { status = c; return this; },
    json(o) { jsonBody = o; return this; },
    end(b) { jsonBody = b; return this; },
  };
  await authHandler(req, res);
  const sc = headersOut["set-cookie"];
  const rawCookie = Array.isArray(sc) ? sc[0] : sc || "";
  return { status, body: jsonBody, cookie: rawCookie ? rawCookie.split(";")[0] : "" };
}

try {
  // 1. Signup -> unverified account, NO nt_session cookie issued!
  const su = await call("signup", { email: "otp@example.com", name: "OTP User", password: "StrongPassword1!" });
  assert(su.status === 201 && su.body.user.emailVerified === false, `Signup must start unverified: ${su.status} ${JSON.stringify(su.body)}`);
  assert(su.body.verificationRequired === true, "Signup must return verificationRequired: true");
  assert(!su.cookie, "Signup MUST NOT issue nt_session cookie before email verification");

  // 1b. Unverified login rejected (403 email_not_verified)
  const unvLogin = await call("login", { email: "otp@example.com", password: "StrongPassword1!" });
  assert(unvLogin.status === 403 && unvLogin.body.error === "email_not_verified", `Unverified login must be rejected: ${unvLogin.status} ${JSON.stringify(unvLogin.body)}`);
  assert(!unvLogin.cookie, "Unverified login MUST NOT issue session cookie");

  // 1c. Protected /api/auth/me rejects without verified session
  const unvMe = await call("me", {});
  assert(unvMe.status === 401, "Unverified user must not access /api/auth/me");

  // 2. Enumeration-safe send-otp on missing email + atomic cooldown applies identically
  const missing = await call("send-otp", { email: "missing@example.com" });
  assert(missing.status === 200 && missing.body.delivery === "email", `Missing email must remain enumeration-safe: ${missing.status} ${JSON.stringify(missing.body)}`);
  const missingCd = await call("send-otp", { email: "missing@example.com" });
  assert(missingCd.status === 429 && missingCd.body.error === "cooldown", "Cooldown must apply uniformly to prevent account enumeration");

  // 3. Send real 6-digit OTP -> stored hashed, NOT plaintext; cooldown enforced
  const s1 = await call("send-otp", { email: "otp@example.com" });
  assert(s1.status === 200 && s1.body.delivery === "email", "send-otp failed");
  assert(sentEmails.length === 1, "Expected 1 email sent via Resend");
  const m = (sentEmails[0].text || "").match(/\b(\d{6})\b/);
  assert(m, "Branded OTP email must contain a 6-digit code");
  const code1 = m[1];
  const storedRaw = kvStore.get("nt:otp:otp@example.com") || "";
  assert(storedRaw && !storedRaw.includes(code1), "OTP must NEVER be stored in plaintext");

  const cd = await call("send-otp", { email: "otp@example.com" });
  assert(cd.status === 429 && cd.body.error === "cooldown", "Expected 60s resend cooldown");

  // 4. Invalid OTP rejected
  const bad = await call("verify-otp", { email: "otp@example.com", code: "000000" });
  assert(bad.status === 400 && bad.body.error === "invalid_otp", "Invalid OTP must be rejected");

  // 5. Valid OTP verifies once; reuse rejected
  const ok1 = await call("verify-otp", { email: "otp@example.com", code: code1 });
  assert(ok1.status === 200 && ok1.body.verified === true, "Valid OTP must verify account");
  const reuse = await call("verify-otp", { email: "otp@example.com", code: code1 });
  assert(reuse.status === 400 && reuse.body.error === "invalid_otp", "Reused OTP must be rejected");

  // 6. Expired OTP rejected
  kvStore.delete("nt:otp_cd:otp@example.com");
  kvStore.set("nt:otp:exp@example.com", JSON.stringify({ codeHash: "abc", exp: Math.floor(Date.now() / 1000) - 10 }));
  const expRes = await call("verify-otp", { email: "exp@example.com", code: "123456" });
  assert(expRes.status === 400, "Expired OTP must be rejected");

  // 6b. Verified user can now log in and receive nt_session cookie for TOTP setup
  const vLogin = await call("login", { email: "otp@example.com", password: "StrongPassword1!" });
  assert(vLogin.status === 200 && vLogin.cookie, "Verified account login must succeed and issue nt_session");
  const userCookie = vLogin.cookie;

  // 7. TOTP setup -> invalid code rejected -> valid code enables & returns 8 recovery codes once
  const setup = await call("totp-setup", {}, userCookie);
  assert(setup.status === 200 && setup.body.secret && setup.body.otpauthUrl.startsWith("otpauth://totp/"), "totp-setup failed");
  const secret = setup.body.secret;

  const enBad = await call("totp-enable", { code: "000000" }, userCookie);
  assert(enBad.status === 400 && enBad.body.error === "invalid_totp", "Invalid TOTP must fail enable");

  const enOk = await call("totp-enable", { code: totpNow(secret) }, userCookie);
  assert(enOk.status === 200 && enOk.body.totpEnabled === true && enOk.body.recoveryCodes.length === 8, "Expected 8 recovery codes on enable");
  const recCode = enOk.body.recoveryCodes[0];

  // /api/auth/me NEVER exposes totpSecret or recovery hashes
  const meRes = await call("me", {}, userCookie);
  assert(meRes.status === 200 && meRes.body.user.totpEnabled === true, "me must report totpEnabled: true");
  assert(!("totpSecret" in meRes.body.user) && !("totpRecoveryHashes" in meRes.body.user), "totpSecret/hashes must NEVER leak");

  // 8. Login with TOTP enabled
  const lgNoCode = await call("login", { email: "otp@example.com", password: "StrongPassword1!" });
  assert(lgNoCode.status === 403 && lgNoCode.body.totpRequired === true, "Login must require TOTP when enabled");

  const lgBadCode = await call("login", { email: "otp@example.com", password: "StrongPassword1!", totpCode: "000000" });
  assert(lgBadCode.status === 401 && lgBadCode.body.error === "invalid_totp", "Invalid TOTP on login must fail");

  const lgGood = await call("login", { email: "otp@example.com", password: "StrongPassword1!", totpCode: totpNow(secret) });
  assert(lgGood.status === 200 && lgGood.cookie, "Valid TOTP login must succeed");

  // 9. Recovery code single-use on login
  const lgRec1 = await call("login", { email: "otp@example.com", password: "StrongPassword1!", recoveryCode: recCode });
  assert(lgRec1.status === 200, "Valid recovery code must work once");
  const lgRec2 = await call("login", { email: "otp@example.com", password: "StrongPassword1!", recoveryCode: recCode });
  assert(lgRec2.status === 401, "Reused recovery code must be rejected");

  // 10. TOTP disable requires valid code
  const disBad = await call("totp-disable", { code: "000000" }, userCookie);
  assert(disBad.status === 401, "Invalid TOTP must fail disable");
  const disOk = await call("totp-disable", { code: totpNow(secret) }, userCookie);
  assert(disOk.status === 200 && disOk.body.totpEnabled === false, "Valid TOTP must disable 2FA");

  // 11. Brute-force lockout: 5 wrong OTP guesses lock & delete the active OTP
  kvStore.delete("nt:otp_cd:brute@example.com");
  await call("signup", { email: "brute@example.com", name: "Brute User", password: "StrongPassword1!" });
  await call("send-otp", { email: "brute@example.com" });
  for (let i = 1; i <= 4; i++) {
    const r = await call("verify-otp", { email: "brute@example.com", code: "999999" });
    assert(r.status === 400 && r.body.error === "invalid_otp", `Attempt ${i} should be 400 invalid_otp`);
  }
  const locked = await call("verify-otp", { email: "brute@example.com", code: "999999" });
  assert(locked.status === 429 && locked.body.error === "otp_locked", `5th wrong attempt must lock OTP: ${locked.status} ${JSON.stringify(locked.body)}`);
  assert(!kvStore.has("nt:otp:brute@example.com"), "Locked OTP must be deleted from Redis");

  console.log("OTP & TOTP TESTS PASSED (11/11 scenarios)");
} finally {
  globalThis.fetch = origFetch;
}
