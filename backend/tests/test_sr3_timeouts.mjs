import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const html = fs.readFileSync(path.resolve("pipforge_trading_chart_v7.html"), "utf8");
const api = fs.readFileSync(path.resolve("api/community.js"), "utf8");

let passed = 0;

// 1. Heartbeat uses 12,000ms timeout and keeps in-flight guard + payload intact
assert.ok(
  html.includes('async function sendCommHeartbeat(state="online",includeMembers=false){if(location.hash!=="#community"||!U||commState.hbInFlight)return;commState.hbInFlight=true;try{const res=await apiFetch("/api/community?action=heartbeat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({channel:ch,tabId:commTabId,state,includeMembers})},12000);'),
  "Heartbeat must use 12,000ms timeout with hbInFlight guard and unchanged payload",
);
assert.ok(
  !html.includes('action=heartbeat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({channel:ch,tabId:commTabId,state,includeMembers})},6000)'),
  "Old 6,000ms heartbeat timeout must be removed",
);
passed++;

// 2. Members uses 12,000ms timeout and remains a GET (so apiFetch retries up to 3 attempts)
assert.ok(
  html.includes('apiFetch("/api/community?action=members",{},12000)'),
  "Members must use 12,000ms timeout",
);
assert.ok(
  !html.includes('apiFetch("/api/community?action=members",{},8000)'),
  "Old 8,000ms members timeout must be removed",
);
assert.ok(
  html.includes('const isSafeRetry=method==="GET"&&!(opts&&opts.noRetry);') &&
    html.includes("const maxAttempts=isSafeRetry?3:1;"),
  "apiFetch GET retry behavior must remain intact for members",
);
passed++;

// 3. Schedules and presence TTLs remain unchanged
assert.ok(html.includes("},20000)}"), "Heartbeat interval must remain 20,000ms");
assert.ok(html.includes("const ms=commRt.connected?45000:2000;"), "Poll intervals must remain 45s connected / 2s disconnected");
assert.ok(api.includes("const PRESENCE_TTL_MS = 45_000;"), "PRESENCE_TTL_MS must remain 45,000");
assert.ok(api.includes("const PRESENCE_IDLE_TTL_MS = 120_000;"), "PRESENCE_IDLE_TTL_MS must remain 120,000");
passed++;

console.log(`PASS: test_sr3_timeouts (${passed}/3)`);
