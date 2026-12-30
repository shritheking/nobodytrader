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

// 4. Single image (with fallback), 2/3/4/>4 image collages (+N overlay), and video attachment (play button, duration, no autoplay)
{
  const img = ctx.commAttHtml({ id: "m1", text: "Caption", attachment: { kind: "image", url: "https://example.com/x.jpg" } });
  assert.ok(img.includes("m-att-wrap") && img.includes("m-att-img") && img.includes('data-gidx="0"') && img.includes("Image unavailable"));

  const g2 = ctx.commAttHtml({ id: "m2", text: "", attachments: [{ kind: "image", url: "https://example.com/1.jpg" }, { kind: "image", url: "https://example.com/2.jpg" }] });
  assert.ok(g2.includes("m-att-grid m-att-n2"), "2 images must render inside .m-att-grid.m-att-n2");

  const g3 = ctx.commAttHtml({ id: "m3", text: "", attachments: [1, 2, 3].map((n) => ({ kind: "image", url: `https://example.com/${n}.jpg` })) });
  assert.ok(g3.includes("m-att-grid m-att-n3"), "3 images must render balanced collage .m-att-n3");

  const g4 = ctx.commAttHtml({ id: "m4", text: "", attachments: [1, 2, 3, 4].map((n) => ({ kind: "image", url: `https://example.com/${n}.jpg` })) });
  assert.ok(g4.includes("m-att-grid m-att-n4") && !g4.includes("m-att-more"), "4 images must render 2x2 grid without +N badge");

  const g6 = ctx.commAttHtml({ id: "m6", text: "", attachments: [1, 2, 3, 4, 5, 6].map((n) => ({ kind: "image", url: `https://example.com/${n}.jpg` })) });
  assert.ok(g6.includes("m-att-grid m-att-n4") && g6.includes('<span class="m-att-more">+2</span>'), "6 images must show 2x2 grid with +2 overlay");

  const vid = ctx.commAttHtml({ id: "mv", text: "", attachment: { kind: "video", url: "https://example.com/v.mp4", durationSec: 42 } });
  assert.ok(vid.includes("<video ") && vid.includes('preload="metadata"') && vid.includes("m-vid-play") && vid.includes("0:42") && !vid.includes("autoplay"));
  passed++;
}

// 5. Image renders above caption in mh(), responsive desktop 420px / mobile 280px/78vw caps, lightbox zoom & gallery nav, and _confirming signature preserved
assert.ok(html.includes("${hdr}${rq}${att}${m.text?"), "Media must render above caption inside same bubble");
assert.ok(html.includes(".m.m-has-media .m-body{flex:0 1 auto;width:fit-content;max-width:100%;padding:3px!important;"), "Media bubble must hug media tightly without oversized blue padding");
assert.ok(html.includes("@media(min-width:801px){.dms .m.me.m-has-media{max-width:min(326px,74%)!important}.dms .m:not(.me).m-has-media{max-width:min(370px,74%)!important}}"), "Desktop media bubbles must cap width identically for outgoing (326px) and incoming with avatar+gap+border (370px)");
assert.ok(html.includes("max-width:min(320px,100%)!important;min-height:0!important;max-height:320px!important;height:auto!important;object-fit:contain!important"), "Desktop image must scale proportionally up to 320x320 with object-fit:contain");
assert.ok(html.includes("max-width:min(260px,100%)!important;max-height:280px!important;object-fit:contain!important"), "Mobile image must cap at max 260x280 with object-fit:contain");
assert.ok(html.includes(".dms .m.me.m-has-media,.dms .m.me.m-has-media.m-img-only{max-width:min(260px,84%)!important}"), "Mobile outgoing media bubble must cap at 260px edge-to-edge");
assert.ok(html.includes(".dms .m:not(.me).m-has-media,.dms .m:not(.me).m-has-media.m-img-only{max-width:min(302px,86%)!important}"), "Mobile incoming media bubble must cap at 302px (260px image + 42px avatar/gap)");
assert.ok(!html.includes('id="commImgModalZoom"') && html.includes('id="commImgModalPrev"') && html.includes('id="commImgModalNext"') && html.includes('id="commImgModalCnt"') && html.includes('id="commImgModalClose"'), "Lightbox must omit zoom button and keep counter, close, and prev/next controls");
assert.ok(html.includes('ev.key==="Escape"') && html.includes('ev.key==="ArrowLeft"') && html.includes('ev.key==="ArrowRight"'), "Lightbox must support Escape and arrow keys");
assert.ok(html.includes("const msgs=(commState.messages[ch]||[]).slice().sort((a,b)=>new Date(a.createdAt||0)-new Date(b.createdAt||0))"), "Universal gallery must collect images across all senders in chronological order");
assert.ok(html.includes('id="commImgModalErr"') && html.includes("pinchDist") && html.includes("zoomAt") && html.includes("ondblclick") && html.includes("onwheel"), "Universal gallery must handle unavailable images, pinch-to-zoom, focal-point double-tap/double-click zoom, and wheel zoom");
assert.equal(html.includes('class="m-chk"'), false, "Message ticks must be removed from rendered DOM");
assert.ok(html.includes(".m.m-img-only:not(.m-failed) .m-meta{position:absolute;right:9px;bottom:8px;"), "Image-only message timestamp must float at bottom-right");
assert.ok(html.includes('hasMedia?" m-has-media":""'), "mh() must tag media messages with m-has-media");
assert.ok(html.includes("${m._optimistic?1:0}|${m._confirming?1:0}|${m._failed?1:0}|"), "_confirming signature preserved");
passed++;

// 6. Message ownership consistency (commMyId fallback to U.id/U.uid, outgoing vs incoming, signature re-render)
{
  const mhCtx = vm.createContext({
    URL,
    esc: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"),
    fmtDur: (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`,
    fmtCommTs: () => "12:34",
    voiceBarsHtml: () => "<span></span>",
    mbCol: () => "#2563eb",
    avHtml: () => '<div class="av"></div>',
    COMM_ICO: { play: "▶", reply: "r", react: "e", more: "m", check: "✓", checks: "✓✓" },
    COMM_REACT_EMOJIS: ["👍"],
    commState: { me: null, reactOpenId: "" },
    U: { id: "user-shri" },
  });
  vm.runInContext(
    [
      getVar("const safeCommUrl="),
      getVar("const extractCommUrls="),
      getVar("const parseYtId="),
      getVar("const commLinkPreviewHtml="),
      getVar("const commAttHtml="),
      getVar("const fmtCommBody="),
      getVar("const mh="),
    ].join("\n"),
    mhCtx,
  );

  const imgOut = {
    id: "img1",
    channel: "general",
    userId: "user-shri",
    authorName: "Shri Dharsan",
    text: "",
    createdAt: "2026-12-30T10:00:00Z",
    attachment: { kind: "image", url: "https://example.com/chart.png" },
  };
  const imgIn = {
    id: "img2",
    channel: "general",
    userId: "user-other",
    authorName: "Alex Trader",
    text: "Nice setup",
    createdAt: "2026-12-30T10:01:00Z",
    attachment: { kind: "image", url: "https://example.com/other.png" },
  };
  const imgOutCap = { ...imgOut, id: "img3", text: "EURUSD chart" };
  const txtOut = { id: "txt1", channel: "general", userId: "user-shri", authorName: "Shri Dharsan", text: "Hello", createdAt: "2026-12-30T10:02:00Z" };

  // Even when commState.me is still null, U.id fallback must identify outgoing messages immediately
  const outHtmlNullMe = mhCtx.mh(imgOut);
  assert.ok(outHtmlNullMe.includes('class="m me m-has-media m-img-only"'), "Outgoing image must get .me even before commState.me loads");
  assert.equal(outHtmlNullMe.includes('class="m-hd"'), false, "Outgoing image must not render incoming sender-name header");
  assert.equal(outHtmlNullMe.includes("✓"), false, "Outgoing image must not render delivery ticks");
  assert.ok(outHtmlNullMe.includes("12:34"), "Outgoing image must keep timestamp");

  // Once commState.me resolves, both outgoing and incoming match consistently
  mhCtx.commState.me = { id: "user-shri" };
  const outCapHtml = mhCtx.mh(imgOutCap);
  assert.ok(outCapHtml.includes('class="m me m-has-media"') && !outCapHtml.includes("m-img-only"), "Outgoing image with caption must keep .me and not be m-img-only");
  assert.ok(outCapHtml.includes("EURUSD chart") && outCapHtml.indexOf("m-att-img") < outCapHtml.indexOf("EURUSD chart"), "Caption must render below image inside same bubble");

  const inHtml = mhCtx.mh(imgIn);
  assert.ok(inHtml.includes('class="m m-has-media"') && !inHtml.includes('class="m me'), "Incoming image must remain left-aligned without .me");
  assert.ok(inHtml.includes('class="m-hd"') && inHtml.includes("Alex Trader"), "Incoming image must show sender name header");
  assert.equal(inHtml.includes("✓"), false, "Incoming image must not render ticks");
  assert.equal(outCapHtml.includes("✓"), false, "Outgoing image with caption must not render ticks");
  assert.ok(outCapHtml.includes("12:34"), "Outgoing image with caption must keep timestamp");

  const txtOutHtml = mhCtx.mh(txtOut);
  assert.ok(txtOutHtml.includes('class="m me"') && !txtOutHtml.includes("m-has-media") && !txtOutHtml.includes("✓") && txtOutHtml.includes("12:34"), "Text-only outgoing message keeps alignment & timestamp with no ticks");

  // patchCommMessages signature must include ownership bit, and channels/poll must re-patch when ownership id changes
  assert.ok(html.includes("|${isMeSig}|"), "patchCommMessages signature must include isMe bit");
  assert.ok(html.includes("if(prevMeId!==nextMeId)patchCommMessages(ch,false);patchCommChrome();"), "loadCommunityChannels must re-patch messages if ownership id changed");
  assert.ok(html.includes("const meChanged=prevMeId!==String("), "pollCommunity must detect ownership id changes");
  passed++;
}

console.log(`PASS: test_media_message_ui (${passed}/6)`);
