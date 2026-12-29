// Regression test for Ably Protocol V1 -> official Ably JS SDK upgrade.
// Ensures no retired v=1.2 WebSocket remains, ably.min.js is self-hosted,
// authCallback uses /api/community?action=realtime-token (no raw API key),
// and single client + channel attach/detach/failed/reconnect states are wired.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const html = fs.readFileSync(path.join(ROOT, "pipforge_trading_chart_v7.html"), "utf8");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

// 1. Official ably SDK installed (exact pin) and self-hosted
assert.ok(pkg.dependencies?.ably, "ably SDK must be installed in package.json");
assert.ok(!pkg.dependencies.ably.startsWith("^") && !pkg.dependencies.ably.startsWith("~"), "ably version should be exact pinned");
const sdkPath = path.join(ROOT, "public/static/ably.min.js");
assert.ok(fs.existsSync(sdkPath) && fs.statSync(sdkPath).size > 50_000, "public/static/ably.min.js must exist");

// 2. Obsolete custom Protocol V1 WebSocket completely removed
assert.ok(!html.includes("v=1.2"), "Retired Ably Protocol V1 (v=1.2) must be removed");
assert.ok(!html.includes("?access_token="), "Obsolete raw WebSocket URL must be removed");
assert.ok(!html.includes("ABLY_API_KEY"), "Raw ABLY_API_KEY must never appear in frontend HTML");

// 3. Official Ably.Realtime SDK with authCallback & token renewal
assert.ok(html.includes("new Ably.Realtime("), "Must initialize official Ably.Realtime client");
assert.ok(html.includes("authCallback:"), "Must use authCallback for token auth & automatic renewal");
assert.ok(html.includes("/api/community?action=realtime-token"), "Must fetch token from server endpoint");

// 4. Connection & channel state handlers present
for (const state of ["connected", "disconnected", "suspended", "failed", "closed"]) {
  assert.ok(html.includes(`client.connection.on("${state}"`), `Missing connection state handler: ${state}`);
}
for (const ev of ["attached", "detached", "failed"]) {
  assert.ok(html.includes(`cObj.on("${ev}"`), `Missing channel state handler: ${ev}`);
}

// 5. Typing channel publishing uses SDK channel object & falls back to HTTP
assert.ok(html.includes('tCh.publish("typing"'), "Must publish typing via official SDK channel");
assert.ok(html.includes("/api/community?action=typing"), "Must keep HTTP typing fallback");

console.log(`ABLY SDK UPGRADE TESTS PASSED (ably@${pkg.dependencies.ably})`);
