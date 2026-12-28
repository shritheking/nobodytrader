// Regression test for Google Meet OAuth redirect hash guard in hydrateSessions().
// Ensures #sessions, #sessions?gmeet=connected, and #sessions?gmeet=error all
// proceed to load Sessions data instead of stalling on the skeleton screen.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const html = fs.readFileSync(path.join(ROOT, "pipforge_trading_chart_v7.html"), "utf8");

// Extract hydrateSessions header before Promise.all
const m = html.match(/function hydrateSessions\(\)\{([\s\S]*?)Promise\.all\(/);
assert.ok(m, "Could not locate hydrateSessions() in pipforge_trading_chart_v7.html");

const guardSrc = m[1];
const runner = new Function(
  "location", "document", "showToast", "history", "U", "SESS_SKEL_HTML", "MC_SKEL_HTML",
  `${guardSrc} return "HYDRATED";`,
);

function runCase(hash) {
  const toasts = [];
  const replaced = [];
  const root = { querySelector: () => null };
  const doc = { getElementById: (id) => (id === "app" ? root : null) };
  const loc = { hash };
  const hist = { replaceState: (_s, _t, url) => replaced.push(url) };
  const out = runner(loc, doc, (msg) => toasts.push(msg), hist, null, "", "");
  return { out, toasts, replaced };
}

// 1. Plain #sessions hydrates without toast or replaceState
const c1 = runCase("#sessions");
assert.equal(c1.out, "HYDRATED");
assert.equal(c1.toasts.length, 0);
assert.equal(c1.replaced.length, 0);

// 2. #sessions?gmeet=connected hydrates, shows toast, and cleans hash
const c2 = runCase("#sessions?gmeet=connected");
assert.equal(c2.out, "HYDRATED");
assert.equal(c2.toasts.length, 1);
assert.ok(c2.toasts[0].toLowerCase().includes("connected"));
assert.deepEqual(c2.replaced, ["#sessions"]);

// 3. #sessions?gmeet=error hydrates, shows error toast, and cleans hash
const c3 = runCase("#sessions?gmeet=error");
assert.equal(c3.out, "HYDRATED");
assert.equal(c3.toasts.length, 1);
assert.ok(c3.toasts[0].toLowerCase().includes("failed"));
assert.deepEqual(c3.replaced, ["#sessions"]);

// 4. Non-sessions hash returns early without hydrating
const c4 = runCase("#home");
assert.equal(c4.out, undefined);

console.log("GMEET SESSION HASH GUARD TESTS PASSED (4/4)");
