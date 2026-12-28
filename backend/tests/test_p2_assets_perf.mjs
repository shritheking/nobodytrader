// Phase P2: Frontend initial loading, static assets, caching headers, and desktop/mobile layout checks.

import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const root = process.cwd();
const htmlPath = resolve(root, "pipforge_trading_chart_v7.html");
const html = readFileSync(htmlPath, "utf8");
const vercelCfg = JSON.parse(readFileSync(resolve(root, "vercel.json"), "utf8"));

// 1. Extracted static logos exist and are valid PNGs
const darkLogoPath = resolve(root, "public/static/logo-dark.v1.png");
const lightLogoPath = resolve(root, "public/static/logo-light.v1.png");
assert(existsSync(darkLogoPath) && existsSync(lightLogoPath), "Missing extracted static logo PNGs");
const pngMagic = "89504e470d0a1a0a";
assert(readFileSync(darkLogoPath).subarray(0, 8).toString("hex") === pngMagic, "logo-dark.v1.png invalid PNG");
assert(readFileSync(lightLogoPath).subarray(0, 8).toString("hex") === pngMagic, "logo-light.v1.png invalid PNG");

// 2. No large inline base64 PNGs remain in HTML
assert(!/data:image\/png;base64,[A-Za-z0-9+/=]{1000,}/.test(html), "Large inline base64 PNG still present in HTML");
assert(html.includes('const LOGO="/static/logo-dark.v1.png"') && html.includes('const LOGO_LIGHT="/static/logo-light.v1.png"'), "HTML does not reference versioned static logos");

// 3. Non-blocking font loading + preconnects
assert(html.includes('rel="preconnect" href="https://fonts.googleapis.com"'), "Missing fonts.googleapis.com preconnect");
assert(html.includes('rel="preconnect" href="https://fonts.gstatic.com" crossorigin'), "Missing fonts.gstatic.com preconnect");
assert(html.includes('media="print" onload="this.media=\'all\'"'), "Google Fonts link is still render-blocking");

// 4. Immutable caching header in vercel.json + static exclusion from SPA rewrite
const staticHeaderRule = (vercelCfg.headers || []).find((h) => h.source === "/static/(.*)");
assert(staticHeaderRule, "Missing /static/(.*) cache header rule in vercel.json");
const ccHeader = (staticHeaderRule.headers || []).find((h) => h.key.toLowerCase() === "cache-control");
assert(ccHeader && ccHeader.value.includes("immutable") && ccHeader.value.includes("max-age=31536000"), "Static assets missing immutable max-age=31536000");
const catchAll = (vercelCfg.rewrites || []).find((r) => r.destination === "/index.html");
assert(catchAll && catchAll.source.includes("static/"), "SPA catch-all rewrite must exclude /static/");

// 5. Chrome verification: desktop + mobile, light/dark logos, initial API requests, no overflow or errors
const pwPath = process.env.PW_CORE_PATH || "playwright";
const { chromium } = await import(pwPath.endsWith(".mjs") ? pwPath : `file:///${pwPath.replace(/\\/g, "/")}/index.mjs`);

const server = createServer((req, res) => {
  const url = (req.url || "/").split("?")[0];
  if (url === "/static/logo-dark.v1.png" || url === "/static/logo-light.v1.png") {
    const file = readFileSync(resolve(root, `public${url}`));
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=31536000, immutable" });
    return res.end(file);
  }
  if (url === "/api/auth/me") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: false }));
  }
  if (url.startsWith("/api/")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, status: "disconnected", events: [], sessions: [] }));
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  return res.end(html);
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  headless: true,
});

try {
  // Desktop 1280x800
  const ctxDesktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctxDesktop.newPage();
  const apiCalls = [];
  const failedAssets = [];
  const consoleErrors = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/")) apiCalls.push(new URL(req.url()).pathname);
  });
  page.on("response", (res) => {
    if (res.url().includes("/static/") && res.status() >= 400) failedAssets.push(`${res.status()} ${res.url()}`);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await page.goto(`http://127.0.0.1:${port}/#home`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(300);

  assert(apiCalls.includes("/api/auth/me"), "Missing /api/auth/me on boot");
  assert(!apiCalls.includes("/api/fyers/status"), "Unnecessary /api/fyers/status on anonymous #home boot");
  assert(!apiCalls.includes("/api/calendar"), "Unnecessary /api/calendar on #home boot");
  assert(failedAssets.length === 0, `Failed static assets: ${failedAssets.join(", ")}`);
  assert(consoleErrors.length === 0, `Console errors on desktop #home: ${consoleErrors.join(" | ")}`);

  const desktopLogos = await page.evaluate(() =>
    [...document.querySelectorAll("img.hl, #heroLogo")].map((i) => ({ src: i.getAttribute("src"), ok: i.complete && i.naturalWidth > 0 })),
  );
  assert(desktopLogos.length >= 2 && desktopLogos.every((l) => l.ok), `Broken desktop light logos: ${JSON.stringify(desktopLogos)}`);

  const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert(!desktopOverflow, "Horizontal overflow detected on desktop #home");

  // Toggle to dark theme and verify dark logo loads
  await page.click("#thm");
  await page.waitForTimeout(200);
  const darkLogos = await page.evaluate(() =>
    [...document.querySelectorAll("img.hl, #heroLogo")].map((i) => ({ src: i.getAttribute("src"), ok: i.complete && i.naturalWidth > 0 })),
  );
  assert(darkLogos.every((l) => l.ok && String(l.src).includes("logo-dark.v1.png")), `Broken dark logos: ${JSON.stringify(darkLogos)}`);
  await ctxDesktop.close();

  // Mobile 390x844
  const ctxMobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mPage = await ctxMobile.newPage();
  const mErrors = [];
  mPage.on("console", (msg) => {
    if (msg.type() === "error") mErrors.push(msg.text());
  });
  await mPage.goto(`http://127.0.0.1:${port}/#home`, { waitUntil: "domcontentloaded" });
  await mPage.waitForTimeout(300);
  const mobileOverflow = await mPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert(!mobileOverflow, "Horizontal overflow detected on mobile #home");
  const mobileLogos = await mPage.evaluate(() =>
    [...document.querySelectorAll("img.hl, #heroLogo")].map((i) => i.complete && i.naturalWidth > 0),
  );
  assert(mobileLogos.length >= 2 && mobileLogos.every(Boolean), "Broken logos on mobile #home");
  assert(mErrors.length === 0, `Console errors on mobile #home: ${mErrors.join(" | ")}`);
  await ctxMobile.close();
} finally {
  await browser.close();
  server.close();
}

console.log("PHASE P2 ASSETS & PERFORMANCE TESTS PASSED");
