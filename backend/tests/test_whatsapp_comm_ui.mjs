import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const html = fs.readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const escLine = html.split(/\r?\n/).find((l) => l.startsWith("const esc="));
const safeUrlLine = html.split(/\r?\n/).find((l) => l.startsWith("const safeCommUrl=")).replace(/^const /, "var ");
const extractLine = html.split(/\r?\n/).find((l) => l.startsWith("const extractCommUrls=")).replace(/^const /, "var ");
const ytLine = html.split(/\r?\n/).find((l) => l.startsWith("const parseYtId=")).replace(/^const /, "var ");
const lpLine = html.split(/\r?\n/).find((l) => l.startsWith("const commLinkPreviewHtml=")).replace(/^const /, "var ");
const fmtLine = html.split(/\r?\n/).find((l) => l.startsWith("const fmtCommBody=")).replace(/^const /, "var ");

const ctx = vm.createContext({
  URL,
  esc: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"),
});
vm.runInContext(`${safeUrlLine}\n${extractLine}\n${ytLine}\n${lpLine}\n${fmtLine}`, ctx);

let passed = 0;

// 1. Plain text & XSS escaping
{
  const out = ctx.fmtCommBody('<script>alert(1)</script> @trader');
  assert.ok(!out.includes("<script>"), "Must escape script tags");
  assert.ok(out.includes('<span class="mn">@trader</span>'), "Must preserve @mention highlight");
  passed++;
}

// 2. Rejects unsafe protocols (javascript:, data:)
{
  assert.equal(ctx.safeCommUrl("javascript:alert(1)"), null);
  assert.equal(ctx.safeCommUrl("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(ctx.commLinkPreviewHtml("javascript:alert(1)"), "");
  passed++;
}

// 3. YouTube URL renders thumbnail + play overlay without autoplay
{
  const card = ctx.commLinkPreviewHtml("Check https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.ok(card.includes("comm-lp-yt"), "YouTube card class");
  assert.ok(card.includes("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"), "YouTube thumbnail");
  assert.ok(card.includes("comm-lp-play"), "Play button overlay");
  assert.equal(card.includes("autoplay"), false, "Must never autoplay");
  passed++;
}

// 4. Instagram Reel renders compact card with instagram.com
{
  const card = ctx.commLinkPreviewHtml("https://www.instagram.com/reel/C1234567890/");
  assert.ok(card.includes("comm-lp-ig"), "Instagram card class");
  assert.ok(card.includes("Instagram Reel"), "Instagram Reel label");
  assert.ok(card.includes("instagram.com"), "Instagram domain");
  passed++;
}

// 5. Website URL renders compact card with domain + favicon; duplicate URL rendered once
{
  const card = ctx.commLinkPreviewHtml("https://example.com/chart and https://example.com/chart");
  assert.ok(card.includes("comm-lp-web"));
  assert.ok(card.includes("example.com"));
  const count = (card.match(/class="comm-lp /g) || []).length;
  assert.equal(count, 1, "Duplicate URL in one message must render only once");
  passed++;
}

// 6. Image fallback, video attachment (no autoplay), CSS final-cascade order, and _confirming signature preserved
{
  assert.ok(html.includes('onerror="this.outerHTML=\'<div class=&quot;m-img-fallback&quot;>Image unavailable</div>\'"'));
  assert.ok(html.includes('<video class="m-att-vid" controls preload="metadata" playsinline'));
  assert.ok(html.includes("${m._optimistic?1:0}|${m._confirming?1:0}|${m._failed?1:0}|"), "_confirming signature must remain intact");
  const waIdx = html.indexOf("/* WhatsApp-style rich community message UI (final cascade override) */");
  const oldDesktopIdx = html.indexOf("@media(min-width:801px){.dms .m{max-width:min(74%,560px)!important}}");
  const oldImgIdx = html.indexOf(".m-att-img{max-width:100%!important;height:auto}");
  assert.ok(waIdx > oldDesktopIdx && waIdx > oldImgIdx, "WhatsApp CSS overrides must come AFTER earlier .dms .m and .m-att-img rules");
  assert.ok(html.includes("${lpHtml}${att}") && html.includes("const commAnnHtml="), "Announcements must also render link previews and wrapped image fallback");
  // Dark & Light WhatsApp Web theme tokens & doodle wallpaper
  assert.ok(html.includes("--wa-bg:#0b141a") && html.includes("--wa-out:#005c4b") && html.includes("--wa-in:#202c33"), "Dark WhatsApp Web tokens required");
  assert.ok(html.includes("--wa-bg:#efeae2") && html.includes("--wa-out:#d9fdd3") && html.includes("--wa-in:#ffffff"), "Light WhatsApp Web tokens required");
  assert.ok(html.includes("background-image:var(--wa-wall)!important;background-repeat:repeat!important;"), "Repeating doodle wallpaper must apply to .dms");
  assert.ok(html.includes(".dci #csd{background:var(--wa-accent)!important;"), "WhatsApp green send button required");
  passed++;
}

console.log(`PASS: test_whatsapp_comm_ui (${passed}/6)`);
