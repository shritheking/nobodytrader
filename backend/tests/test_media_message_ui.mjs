import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const html = fs.readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const getVar = (prefix) => html.split(/\r?\n/).find((l) => l.startsWith(prefix)).replace(/^const /, "var ");

const ctx = vm.createContext({
  URL,
  esc: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"),
  fmtDur: (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`,
  voiceBarsHtml: () => "<span></span>",
  COMM_ICO: { play: "▶" },
});
vm.runInContext(
  [
    getVar("const safeCommUrl="),
    getVar("const extractCommUrls="),
    getVar("const parseYtId="),
    getVar("const commLinkPreviewHtml="),
    getVar("const commAttHtml="),
    getVar("const fmtCommBody="),
  ].join("\n"),
  ctx,
);

let passed = 0;

// 1. Mobile (500) & Desktop (760) doodle wallpapers remain intact
assert.ok(html.includes('.dms{background-image:url("data:image/svg+xml,'), "Mobile wallpaper preserved");
assert.ok(html.includes('@media(min-width:801px){.dms{background-image:url("data:image/svg+xml,'), "Desktop wallpaper preserved");
passed++;

// 2. Original white incoming & blue outgoing bubble colors preserved (no WhatsApp theme redesign)
assert.ok(html.includes(".m.me .m-body{background:linear-gradient(135deg,#1d4ed8,#2563eb);"), "Blue outgoing bubble preserved");
assert.equal(html.includes("--wa-out:#005c4b"), false, "No green WhatsApp theme override");
passed++;

// 3. YouTube, Instagram Reel, website preview & duplicate URL dedupe + XSS safety
{
  const yt = ctx.commLinkPreviewHtml("https://youtu.be/dQw4w9WgXcQ");
  assert.ok(yt.includes("comm-lp-yt") && yt.includes("hqdefault.jpg") && yt.includes("comm-lp-play") && !yt.includes("autoplay"));
  const ig = ctx.commLinkPreviewHtml("https://instagram.com/reel/AbCdEf/");
  assert.ok(ig.includes("comm-lp-ig") && ig.includes("Instagram Reel"));
  const web = ctx.commLinkPreviewHtml("https://example.com/a https://example.com/a");
  assert.equal((web.match(/class="comm-lp /g) || []).length, 1);
  assert.equal(ctx.commLinkPreviewHtml("javascript:alert(1)"), "");
  passed++;
}

// 4. Single image (with fallback), multi-image grid, and video attachment (no autoplay)
{
  const img = ctx.commAttHtml({ id: "m1", text: "Caption", attachment: { kind: "image", url: "https://example.com/x.jpg" } });
  assert.ok(img.includes("m-att-wrap") && img.includes("m-att-img") && img.includes("Image unavailable"));

  const grid = ctx.commAttHtml({
    id: "m2",
    text: "",
    attachments: [
      { kind: "image", url: "https://example.com/1.jpg" },
      { kind: "image", url: "https://example.com/2.jpg" },
    ],
  });
  assert.ok(grid.includes("m-att-grid"), "Multiple images must render inside .m-att-grid");

  const vid = ctx.commAttHtml({ id: "m3", text: "", attachment: { kind: "video", url: "https://example.com/v.mp4", durationSec: 42 } });
  assert.ok(vid.includes("<video ") && vid.includes("preload=\"metadata\"") && vid.includes("0:42") && !vid.includes("autoplay"));
  passed++;
}

// 5. Image renders above caption in mh(), tight bubble wrapping (m-has-media), overlay timestamp, and _confirming signature preserved
assert.ok(html.includes("${hdr}${rq}${att}${m.text?"), "Media must render above caption inside same bubble");
assert.ok(html.includes(".m.m-has-media .m-body{flex:0 1 auto;width:fit-content;max-width:100%;padding:3px!important;"), "Media bubble must hug media tightly without oversized blue padding");
assert.ok(html.includes(".m.m-img-only:not(.m-failed) .m-meta{position:absolute;right:9px;bottom:8px;"), "Image-only message timestamp must float at bottom-right");
assert.ok(html.includes('hasMedia?" m-has-media":""'), "mh() must tag media messages with m-has-media");
assert.ok(html.includes("${m._optimistic?1:0}|${m._confirming?1:0}|${m._failed?1:0}|"), "_confirming signature preserved");
passed++;

console.log(`PASS: test_media_message_ui (${passed}/5)`);
