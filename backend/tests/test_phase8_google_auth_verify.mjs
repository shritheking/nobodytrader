import { createServer } from "node:http";
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

function loadPlaywright() {
  const customPath = String(process.env.PW_CORE_PATH || "").trim();
  if (customPath) return require(path.resolve(customPath));
  for (const pkg of ["playwright", "playwright-core"]) {
    try { return require(pkg); } catch {}
  }
  throw new Error("Playwright not found. Set PW_CORE_PATH or install playwright-core.");
}

async function launchBrowser() {
  const { chromium } = loadPlaywright();
  const chromePath = String(process.env.CHROME_PATH || "").trim();
  const launchOpts = { headless: true, args: ["--no-sandbox"] };
  if (chromePath && existsSync(chromePath)) launchOpts.executablePath = chromePath;
  return chromium.launch(launchOpts);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "phase8-test-kid";
jwk.alg = "RS256";
jwk.use = "sig";

function signJwt(payload, overrides = {}) {
  const hdr = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: overrides.kid ?? "phase8-test-kid" })).toString("base64url");
  const pay = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${hdr}.${pay}`);
  signer.end();
  const sig = overrides.badSig ? Buffer.from("bad-sig").toString("base64url") : signer.sign(privateKey).toString("base64url");
  return `${hdr}.${pay}.${sig}`;
}

const store = new Map();
const sentEmails = [];
let nextIdToken = "";
let lastTokenRequest = null;

globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  if (u === "https://www.googleapis.com/oauth2/v3/certs") {
    return { ok: true, status: 200, json: async () => ({ keys: [jwk] }) };
  }
  if (u === "https://oauth2.googleapis.com/token") {
    lastTokenRequest = new URLSearchParams(String(options.body || ""));
    return { ok: true, status: 200, json: async () => ({ access_token: "g-at", id_token: nextIdToken }) };
  }
  if (u === "https://api.resend.com/emails") {
    sentEmails.push(JSON.parse(options.body));
    return { ok: true, status: 200, json: async () => ({ id: "em_1" }) };
  }
  if (u.startsWith("https://kv.phase8.test")) {
    const cmd = JSON.parse(options.body);
    const [op, key, val] = cmd;
    let result = null;
    if (op === "GET") result = store.has(key) ? store.get(key) : null;
    else if (op === "SET") {
      if (cmd.includes("NX") && store.has(key)) result = null;
      else { store.set(key, val); result = "OK"; }
    } else if (op === "DEL") result = store.delete(key) ? 1 : 0;
    else if (op === "INCR") { const n = Number(store.get(key) || 0) + 1; store.set(key, String(n)); result = n; }
    else if (op === "EXPIRE") result = 1;
    else if (op === "EVAL") {
      const sc = String(cmd[1]);
      if (sc.includes("redis.call('GET', KEYS[1]) == ARGV[1]")) {
        result = store.get(cmd[3]) === cmd[4] ? (store.delete(cmd[3]), 1) : 0;
      } else if (sc.includes("local val = redis.call('GET', KEYS[1])")) {
        const k = cmd[3];
        result = store.has(k) ? store.get(k) : null;
        if (result !== null) store.delete(k);
      } else if (sc.includes("cjson.decode")) {
        const k = cmd[3];
        const raw = store.get(k);
        if (!raw) result = null;
        else {
          const data = JSON.parse(raw);
          if (data.tokenHash !== cmd[4] || Number(data.exp) <= Number(cmd[5])) result = null;
          else { store.delete(k); result = raw; }
        }
      }
    }
    return { ok: true, status: 200, json: async () => ({ result }) };
  }
  throw new Error(`Unexpected fetch: ${u}`);
};

process.env.AUTH_SECRET = "phase8-auth-secret";
process.env.KV_REST_API_URL = "https://kv.phase8.test";
process.env.KV_REST_API_TOKEN = "kv-token";
process.env.GOOGLE_AUTH_CLIENT_ID = "gauth-client-id";
process.env.GOOGLE_AUTH_CLIENT_SECRET = "gauth-client-secret";
process.env.GOOGLE_AUTH_REDIRECT_URI = "http://127.0.0.1/api/auth/google-callback";
process.env.RESEND_API_KEY = "re_phase8_secret";
process.env.EMAIL_FROM = "noreply@nobodytrader.test";
process.env.APP_BASE_URL = "http://127.0.0.1";
process.env.AUTH_RATE_LIMIT = "20";

const auth = (await import("../../api/auth.js")).default;
const htmlBody = readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");

async function callAuth(req) {
  let statusCode = 200;
  const headers = {};
  let body = null;
  const res = {
    req,
    status(c) { statusCode = c; return this; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    json(o) { body = o; return this; },
    end() { return this; },
  };
  await auth(req, res);
  const cookies = [].concat(headers["set-cookie"] || []).map((c) => c.split(";")[0]);
  return { status: statusCode, headers, body, cookies };
}

function cookieHeader(cookies) {
  return cookies.join("; ");
}

// 0. Canonical OAuth hostname enforcement (deployment URL -> canonical Preview URL)
{
  const prevRedir = process.env.GOOGLE_AUTH_REDIRECT_URI;
  process.env.GOOGLE_AUTH_REDIRECT_URI = "https://nobodytrader-git-security-cleanup-audit-next-gen19.vercel.app/api/auth/google-callback";
  const gsMismatch = await callAuth({
    method: "POST",
    query: { action: "google-start" },
    headers: {
      host: "nobodytrader-9qtv8o36b-next-gen19.vercel.app",
      "x-forwarded-host": "nobodytrader-9qtv8o36b-next-gen19.vercel.app",
      "x-forwarded-proto": "https",
      origin: "https://nobodytrader-9qtv8o36b-next-gen19.vercel.app",
    },
    body: { returnHash: "#signup" },
  });
  assert(gsMismatch.status === 200 && gsMismatch.body.canonicalUrl === "https://nobodytrader-git-security-cleanup-audit-next-gen19.vercel.app/#signup?gstart=1", "Must redirect to canonical OAuth origin before setting state/cookie");
  assert(gsMismatch.cookies.length === 0, "Must not set nt_gauth_tx on non-canonical host");

  const gsCanon = await callAuth({
    method: "POST",
    query: { action: "google-start" },
    headers: {
      host: "nobodytrader-git-security-cleanup-audit-next-gen19.vercel.app",
      "x-forwarded-host": "nobodytrader-git-security-cleanup-audit-next-gen19.vercel.app",
      "x-forwarded-proto": "https",
      origin: "https://nobodytrader-git-security-cleanup-audit-next-gen19.vercel.app",
    },
    body: { returnHash: "#signin" },
  });
  assert(gsCanon.status === 200 && gsCanon.body.authUrl && gsCanon.cookies.some((c) => c.startsWith("nt_gauth_tx=")), "Canonical host must issue authUrl and nt_gauth_tx");
  process.env.GOOGLE_AUTH_REDIRECT_URI = prevRedir;
}

// 1. New Google account registration (PKCE + state + ID token verification)
const gs = await callAuth({ method: "POST", query: { action: "google-start" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" } });
assert(gs.status === 200 && gs.body.ok, `google-start failed: ${gs.status}`);
const authUrl = new URL(gs.body.authUrl);
assert(authUrl.searchParams.get("scope") === "openid email profile", "Google Sign-In must request only openid email profile");
assert(authUrl.searchParams.get("code_challenge_method") === "S256", "PKCE S256 required");
const st1 = authUrl.searchParams.get("state");
const n1 = authUrl.searchParams.get("nonce");
const tx1 = gs.cookies.find((c) => c.startsWith("nt_gauth_tx="));
assert(tx1, "Missing nt_gauth_tx cookie");

const now = Math.floor(Date.now() / 1000);
nextIdToken = signJwt({ iss: "https://accounts.google.com", aud: "gauth-client-id", exp: now + 300, nonce: n1, sub: "gsub-new-1", email: "newg@example.com", email_verified: true, name: "New Google" });
const cb1 = await callAuth({ method: "GET", query: { action: "google-callback", format: "json", state: st1, code: "auth-code-1" }, headers: { host: "127.0.0.1", cookie: tx1 } });
assert(cb1.status === 201 && cb1.body.user.email === "newg@example.com" && cb1.body.user.emailVerified === true, "New Google user should register cleanly");
assert(lastTokenRequest.get("code_verifier"), "PKCE code_verifier must be sent to token endpoint");
const gSession = cb1.cookies.find((c) => c.startsWith("nt_session="));
assert(gSession, "Expected nt_session cookie after Google signup");

// Reusing state must fail
const cbReuse = await callAuth({ method: "GET", query: { action: "google-callback", format: "json", state: st1, code: "auth-code-1" }, headers: { host: "127.0.0.1", cookie: tx1 } });
assert(cbReuse.status === 400 && cbReuse.body.error === "invalid_state", "Reused state must be rejected");

// Missing transaction cookie must fail cleanly
const cbNoTx = await callAuth({ method: "GET", query: { action: "google-callback", format: "json", state: st1, code: "auth-code-1" }, headers: { host: "127.0.0.1" } });
assert(cbNoTx.status === 400 && cbNoTx.body.error === "invalid_state" && cbNoTx.body.message.includes("cookie"), "Missing tx cookie must be rejected");

// State mismatch must fail cleanly
const gsMis = await callAuth({ method: "POST", query: { action: "google-start" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" } });
const txMis = gsMis.cookies.find((c) => c.startsWith("nt_gauth_tx="));
const cbMis = await callAuth({ method: "GET", query: { action: "google-callback", format: "json", state: "wrong-state", code: "c" }, headers: { host: "127.0.0.1", cookie: txMis } });
assert(cbMis.status === 400 && cbMis.body.error === "invalid_state" && cbMis.body.message.includes("mismatch"), "State mismatch must be rejected");

// Expired Redis state must fail cleanly
const gsExp = await callAuth({ method: "POST", query: { action: "google-start" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" } });
const stExp = new URL(gsExp.body.authUrl).searchParams.get("state");
const txExp = gsExp.cookies.find((c) => c.startsWith("nt_gauth_tx="));
const savedSt = JSON.parse(store.get(`nt:auth:gstate:${stExp}`));
savedSt.exp = Math.floor(Date.now() / 1000) - 5;
store.set(`nt:auth:gstate:${stExp}`, JSON.stringify(savedSt));
const cbExp = await callAuth({ method: "GET", query: { action: "google-callback", format: "json", state: stExp, code: "c" }, headers: { host: "127.0.0.1", cookie: txExp } });
assert(cbExp.status === 400 && cbExp.body.error === "invalid_state" && cbExp.body.message.includes("expired"), "Expired state must be rejected");

// 2. Existing Google account login
const gs2 = await callAuth({ method: "POST", query: { action: "google-start" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" } });
const u2 = new URL(gs2.body.authUrl);
nextIdToken = signJwt({ iss: "accounts.google.com", aud: "gauth-client-id", exp: now + 300, nonce: u2.searchParams.get("nonce"), sub: "gsub-new-1", email: "newg@example.com", email_verified: true, name: "New Google" });
const cb2 = await callAuth({ method: "GET", query: { action: "google-callback", format: "json", state: u2.searchParams.get("state"), code: "code-2" }, headers: { host: "127.0.0.1", cookie: cookieHeader(gs2.cookies) } });
assert(cb2.status === 200 && cb2.body.user.email === "newg@example.com", "Existing Google account should sign in");

// Google-only user attempting password login gets helpful 401
const pwGoogle = await callAuth({ method: "POST", query: { action: "login" }, headers: { host: "127.0.0.1" }, body: { email: "newg@example.com", password: "password123" } });
assert(pwGoogle.status === 401 && pwGoogle.body.error === "google_account_only", "Google-only account must reject password login");

// 3. Invalid ID token checks (unverified email, bad signature, expired, wrong audience)
for (const [label, tok] of [
  ["unverified", (n) => signJwt({ iss: "https://accounts.google.com", aud: "gauth-client-id", exp: now + 300, nonce: n, sub: "gsub-x", email: "unv@example.com", email_verified: false })],
  ["badSig", (n) => signJwt({ iss: "https://accounts.google.com", aud: "gauth-client-id", exp: now + 300, nonce: n, sub: "gsub-x", email: "unv@example.com", email_verified: true }, { badSig: true })],
  ["expired", (n) => signJwt({ iss: "https://accounts.google.com", aud: "gauth-client-id", exp: now - 10, nonce: n, sub: "gsub-x", email: "unv@example.com", email_verified: true })],
  ["wrongAud", (n) => signJwt({ iss: "https://accounts.google.com", aud: "other-client", exp: now + 300, nonce: n, sub: "gsub-x", email: "unv@example.com", email_verified: true })],
]) {
  const gsBad = await callAuth({ method: "POST", query: { action: "google-start" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" } });
  const uBad = new URL(gsBad.body.authUrl);
  nextIdToken = tok(uBad.searchParams.get("nonce"));
  const cbBad = await callAuth({ method: "GET", query: { action: "google-callback", format: "json", state: uBad.searchParams.get("state"), code: "c" }, headers: { host: "127.0.0.1", cookie: cookieHeader(gsBad.cookies) } });
  assert(cbBad.status === 401 && cbBad.body.error === "invalid_id_token", `Expected 401 invalid_id_token for ${label}, got ${cbBad.status}`);
}

// 4. Existing email/password signup + safe Google account linking
const su = await callAuth({ method: "POST", query: { action: "signup" }, headers: { host: "127.0.0.1" }, body: { email: "pwuser@example.com", name: "PW User", password: "StrongPass123!" } });
assert(su.status === 201 && su.body.user.emailVerified === false, "Email signup starts unverified");

const gsLink = await callAuth({ method: "POST", query: { action: "google-start" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" } });
const uLink = new URL(gsLink.body.authUrl);
nextIdToken = signJwt({ iss: "https://accounts.google.com", aud: "gauth-client-id", exp: now + 300, nonce: uLink.searchParams.get("nonce"), sub: "gsub-pw-1", email: "pwuser@example.com", email_verified: true, name: "PW User" });
const cbLinkReq = await callAuth({ method: "GET", query: { action: "google-callback", format: "json", state: uLink.searchParams.get("state"), code: "c" }, headers: { host: "127.0.0.1", cookie: cookieHeader(gsLink.cookies) } });
assert(cbLinkReq.status === 409 && cbLinkReq.body.requiresLink === true && cbLinkReq.body.linkToken, "Existing email account must require password ownership proof before linking");

const badLink = await callAuth({ method: "POST", query: { action: "google-link" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, body: { linkToken: cbLinkReq.body.linkToken, password: "WrongPassword!" } });
assert(badLink.status === 401, "Wrong password must not link Google");

const goodLink = await callAuth({ method: "POST", query: { action: "google-link" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, body: { linkToken: cbLinkReq.body.linkToken, password: "StrongPass123!" } });
assert(goodLink.status === 200 && goodLink.body.user.emailVerified === true && goodLink.body.user.authProviders.includes("google"), "Correct password must link Google");

const reuseLink = await callAuth({ method: "POST", query: { action: "google-link" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, body: { linkToken: cbLinkReq.body.linkToken, password: "StrongPass123!" } });
assert(reuseLink.status === 400, "Link token must be single-use");

// 5. Resend verification email + expiry + reuse + rate limiting + no enumeration
const rvUnknown = await callAuth({ method: "POST", query: { action: "resend-verification" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, body: { email: "nobody@example.com" } });
assert(rvUnknown.status === 200 && rvUnknown.body.ok === true && sentEmails.length === 0, "Non-existent account must return generic 200 and send 0 emails");

// Verified account must NOT receive email
const rvVerified = await callAuth({ method: "POST", query: { action: "resend-verification" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, body: { email: "pwuser@example.com" } });
assert(rvVerified.status === 200 && rvVerified.body.message === rvUnknown.body.message && sentEmails.length === 0, "Verified account must not receive email or leak status");

// Unverified account receives verification email; second resend invalidates old token
const su2 = await callAuth({ method: "POST", query: { action: "signup" }, headers: { host: "127.0.0.1" }, body: { email: "unverified@example.com", name: "Unv", password: "StrongPass123!" } });
assert(su2.status === 201);
const rv1 = await callAuth({ method: "POST", query: { action: "resend-verification" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, body: { email: "unverified@example.com" } });
assert(rv1.status === 200 && sentEmails.length === 1);
const oldTok = new URL(sentEmails[0].text.match(/http:\/\/\S+/)[0].replace("/#", "/")).searchParams.get("token");

const rv2 = await callAuth({ method: "POST", query: { action: "resend-verification" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, body: { email: "unverified@example.com" } });
assert(rv2.status === 200 && sentEmails.length === 2);
const newTok = new URL(sentEmails[1].text.match(/http:\/\/\S+/)[0].replace("/#", "/")).searchParams.get("token");
assert(oldTok !== newTok, "Fresh token must be generated");

const veOld = await callAuth({ method: "POST", query: { action: "verify-email" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, body: { email: "unverified@example.com", token: oldTok } });
assert(veOld.status === 400, "Old token must be rejected once replaced");

const veNew = await callAuth({ method: "POST", query: { action: "verify-email" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, body: { email: "unverified@example.com", token: newTok } });
assert(veNew.status === 200 && veNew.body.verified === true, "Fresh token must verify account");

const veReuse = await callAuth({ method: "POST", query: { action: "verify-email" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, body: { email: "unverified@example.com", token: newTok } });
assert(veReuse.status === 400, "Reused verification token must be rejected");

// Rate limit on resend-verification (set limit=2 for fast check)
process.env.AUTH_RATE_LIMIT = "2";
await callAuth({ method: "POST", query: { action: "resend-verification" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1", "x-forwarded-for": "10.0.0.9" }, body: { email: "unverified@example.com" } });
await callAuth({ method: "POST", query: { action: "resend-verification" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1", "x-forwarded-for": "10.0.0.9" }, body: { email: "unverified@example.com" } });
const rvLimited = await callAuth({ method: "POST", query: { action: "resend-verification" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1", "x-forwarded-for": "10.0.0.9" }, body: { email: "unverified@example.com" } });
assert(rvLimited.status === 429 && rvLimited.body.error === "rate_limited", "Resend verification must enforce rate limit");

// 6. Mobile UI & loading state checks in Chrome
let server, browser;
try {
  server = createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    req.query = Object.fromEntries(u.searchParams.entries());
    const wrap = {
      req,
      status(c) { res.statusCode = c; return this; },
      getHeader(k) { return res.getHeader(k); },
      setHeader(k, v) { res.setHeader(k, v); },
      json(o) { if (!res.headersSent) res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); return this; },
      end() { res.end(); return this; },
    };
    if (u.pathname === "/" || u.pathname === "/pipforge_trading_chart_v7.html") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(htmlBody);
      return;
    }
    if (u.pathname.startsWith("/api/auth/")) {
      req.query.action = u.pathname.split("/").pop();
      return auth(req, wrap);
    }
    res.statusCode = 404; res.end("not found");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  process.env.ALLOWED_ORIGINS = baseUrl;

  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);

  await page.goto(`${baseUrl}/#signin`, { waitUntil: "domcontentloaded" });
  const hasGoogleLogin = await page.locator("#gg").textContent();
  assert(hasGoogleLogin.includes("Continue with Google"), "Login must show Continue with Google");
  assert(await page.locator("#rv").isVisible(), "Login must show Resend verification email");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert(!overflow, "Mobile 390x844 #signin must have no horizontal overflow");

  // Test Resend verification loading spinner + duplicate guard
  let rvUiCalls = 0, releaseRv;
  await page.route("**/api/auth/resend-verification", async (route) => {
    rvUiCalls += 1;
    await new Promise((r) => { releaseRv = r; });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, message: "Verification email sent if unverified." }) });
  });
  await page.fill("#ae", "student@example.com");
  await page.click("#rv");
  await page.evaluate(() => document.getElementById("rv")?.click());
  await page.waitForSelector('#rv[aria-busy="true"]');
  assert((await page.textContent("#rv")).includes("Sending verification email..."), "Expected Sending verification email...");
  assert(rvUiCalls === 1, `Duplicate resend click not prevented: ${rvUiCalls}`);
  releaseRv();
  await page.waitForFunction(() => document.querySelector("#aok")?.textContent?.includes("Verification email sent"));

  // Test Continue with Google loading spinner on #signup
  await page.goto(`${baseUrl}/#signup`, { waitUntil: "domcontentloaded" });
  assert((await page.textContent("#gg")).includes("Continue with Google"), "Signup must show Continue with Google");
  let gStartCalls = 0, releaseGs;
  await page.route("**/api/auth/google-start", async (route) => {
    gStartCalls += 1;
    await new Promise((r) => { releaseGs = r; });
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, message: "Google Sign-In unavailable" }) });
  });
  await page.click("#gg");
  await page.evaluate(() => document.getElementById("gg")?.click());
  await page.waitForSelector('#gg[aria-busy="true"]');
  assert((await page.textContent("#gg")).includes("Connecting to Google..."), "Expected Connecting to Google...");
  assert(gStartCalls === 1, `Duplicate Google click not prevented: ${gStartCalls}`);
  releaseGs();
  await page.waitForFunction(() => document.querySelector("#aerr")?.textContent?.includes("Google Sign-In unavailable"));

  // Test prominent Google OAuth error banner and account-linking banner
  await page.goto(`${baseUrl}/#signin?gerr=${encodeURIComponent("Google sign-in state mismatch.")}`, { waitUntil: "domcontentloaded" });
  assert((await page.locator("#gAuthAlert").textContent()).includes("Google sign-in state mismatch."), "Prominent Google error banner must render");

  await page.goto(`${baseUrl}/#signin?glink=tok123&email=${encodeURIComponent("pwuser@example.com")}`, { waitUntil: "domcontentloaded" });
  assert((await page.locator("#gAuthLinkBanner").textContent()).includes("pwuser@example.com"), "Prominent Google account-linking banner must render");

  // Test session cookie hydration on #profile via /api/auth/me
  process.env.AUTH_RATE_LIMIT = "20";
  await page.unroute("**/api/auth/google-start").catch(() => {});
  const gsHyd = await callAuth({ method: "POST", query: { action: "google-start" }, headers: { host: "127.0.0.1", origin: "http://127.0.0.1" } });
  const uHyd = new URL(gsHyd.body.authUrl);
  nextIdToken = signJwt({ iss: "https://accounts.google.com", aud: "gauth-client-id", exp: Math.floor(Date.now() / 1000) + 300, nonce: uHyd.searchParams.get("nonce"), sub: "gsub-new-1", email: "newg@example.com", email_verified: true, name: "New Google" });
  const cbHyd = await callAuth({ method: "GET", query: { action: "google-callback", format: "json", state: uHyd.searchParams.get("state"), code: "c-hyd" }, headers: { host: "127.0.0.1", cookie: cookieHeader(gsHyd.cookies) } });
  const sesCookieVal = cbHyd.cookies.find((c) => c.startsWith("nt_session=")).split("=")[1];
  await ctx.addCookies([{ name: "nt_session", value: decodeURIComponent(sesCookieVal), url: baseUrl }]);
  await page.goto("about:blank");
  await page.goto(`${baseUrl}/#profile`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.textContent.includes("newg@example.com"));

  // Test legal footer on #signin, #signup, #forgot-password (mobile 390x844 + desktop 1366x768) and all 5 legal routes
  await page.evaluate(() => localStorage.removeItem("mnt_u"));
  await ctx.clearCookies();
  await page.goto("about:blank");
  for (const vp of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) {
    await page.setViewportSize(vp);
    for (const h of ["#signin", "#signup", "#forgot-password"]) {
      await page.goto(`${baseUrl}/${h}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".auth-ft-links a");
      const linkCount = await page.locator(".auth-ft-links a").count();
      assert(linkCount === 5, `Expected 5 legal/support footer links on ${h}, got ${linkCount}`);
      const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert(!hasOverflow, `Horizontal overflow on ${h} at ${vp.width}x${vp.height}`);
    }
  }
  for (const [route, expectedText] of [
    ["#privacy", "Privacy Policy"],
    ["#terms", "Terms of Service"],
    ["#cookies", "Cookie Policy"],
    ["#risk", "Risk Disclosure"],
    ["#support", "Contact Support"],
  ]) {
    await page.goto(`${baseUrl}/${route}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction((t) => document.body.textContent.includes(t), expectedText);
    const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert(!hasOverflow, `Horizontal overflow on ${route}`);
    if (route === "#support" || route === "#privacy" || route === "#terms") {
      assert(await page.locator('a[href="mailto:mrnobodytrader40@gmail.com"]').count() >= 1, `Missing mailto support link on ${route}`);
    }
    const stillHasSupportPh = await page.evaluate(() => document.body.textContent.includes("[SUPPORT EMAIL ADDRESS]"));
    assert(!stillHasSupportPh, `[SUPPORT EMAIL ADDRESS] placeholder must not remain on ${route}`);
  }

  console.log("PHASE 8 GOOGLE AUTH & RESEND VERIFICATION TESTS PASSED (25/25 scenarios)");
} finally {
  if (browser) await browser.close();
  if (server) { server.closeAllConnections?.(); server.close(); }
}
