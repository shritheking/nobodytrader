// Phase 4 frontend meeting integration: seats, join gating, real signaling, XSS escaping.

import { readFileSync } from "node:fs";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const html = readFileSync(new URL("../../pipforge_trading_chart_v7.html", import.meta.url), "utf8");

assert(html.includes("const esc=s=>"), "shared esc helper is not top-level");
assert(!html.includes("function hydrateSessions(){const root=document.getElementById(\"app\");if(!root||location.hash.slice(1)!=\"sessions\"&&location.hash!=\"#sessions\")return;const esc="), "hydrateSessions still defines a private esc");

assert(html.includes("seats left"), "session cards do not render seats left");
assert(html.includes("Full (0 / ${limit})"), "full sessions do not render Full (0 / seatLimit)");
assert(html.includes("s.meetCode?`<button class=\"btn g\" data-join="), "Join Meeting is not gated on meetCode");
assert(html.includes(">Join Meeting</button>"), "Join Meeting label missing");
assert(!html.includes("guest@mrnobody.local"), "mock guest classroom identity remains");
assert(!html.includes("Good evening everyone"), "hardcoded classroom chat remains");
assert(!html.includes("[\"Arjun\",\"Good evening everyone\"]"), "hardcoded Arjun classroom remains");

for (const action of ["join", "poll", "chat", "leave"]) {
  assert(html.includes(`/api/meet-signaling?action=${action}`) || html.includes(`meetCall("${action}"`) || html.includes(`action=${encodeURIComponent(action)}`) || html.includes(`meet-signaling?action=\${encodeURIComponent(action)}`), `classroom does not call ${action}`);
}
assert(html.includes("credentials:\"include\""), "meeting calls do not include credentials");
assert(html.includes("S.peerId=d.peerId"), "classroom does not store the server-issued peerId");
assert(!html.includes("peerId:crypto") && !html.includes("peerId:Math.random"), "classroom invents a client peerId");
assert(html.includes("Please sign in to join this meeting."), "401 banner missing");
assert(html.includes("const rc=o.querySelector(\"#rc\"),draft=rc?rc.value:\"\""), "chat draft is not preserved across meeting redraws");
assert(html.includes("Reservation or mentor/admin access required."), "403 banner missing");
assert(html.includes("Could not connect to the meeting."), "connection failure banner missing");

assert(html.includes("${esc(nm)}") && html.includes("${esc(em)}") && html.includes("${esc(plan)}"), "profile does not escape name, email, and plan");
assert(html.includes("${esc(m[0])}") && html.includes("${esc(m[1])}"), "meeting chat does not escape names and messages");
assert(html.includes("const mh=m=>{const mb=MB.find(x=>x[0]==m[0]),nm=esc(m[0]||\"\")"), "community chat does not escape message authors");

const escStart = html.indexOf("const esc=s=>");
const escEnd = html.indexOf(";const showToast", escStart);
assert(escStart >= 0 && escEnd > escStart, "esc helper source missing");
const esc = new Function(`${html.slice(escStart, escEnd + 1)} return esc;`)();
const payload = `<img src=x onerror=alert(1)><script>alert(2)</script>"'`;
const escaped = esc(payload);
assert(!escaped.includes("<img") && !escaped.includes("<script>"), `XSS payload was not escaped: ${escaped}`);
assert(escaped.includes("&lt;img") && escaped.includes("&lt;script&gt;"), "escaped payload lost entities");

const profile = html.match(/profile:\(\)=>\{[\s\S]*?\n/);
assert(profile && profile[0].includes("esc(nm)") && profile[0].includes("esc(em)") && profile[0].includes("esc(plan)"), "V.profile does not escape user fields");
const rendered = `<h2>${esc(payload)}</h2><p>${esc(payload)}</p><span>${esc("Pro <b>Trader</b>")}</span>`;
assert(!rendered.includes("<img") && !rendered.includes("<script>") && !rendered.includes("<b>"), "profile render would execute HTML");

console.log("phase 4 frontend meeting tests passed");
