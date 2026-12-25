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
assert(html.includes("if(rc)S.chatDraft=rc.value"), "chat draft is not preserved across meeting redraws");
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

assert(html.includes('S.role=d.role==="host"?"host":"participant"'), "classroom does not store the server-returned role");
assert(html.includes('S.role==="host"?`<div class="meet-host"'), "host controls are not gated on role === host");
assert(html.includes(">Mute All</button>") && html.includes(">End Meeting</button>") && html.includes(">Remove</button>"), "host control labels missing");
assert(html.includes('meetCall("host-control"'), "host controls are not wired to host-control");
assert(html.includes('control=a=="muteAll"?"mute-all":a=="endMeet"?"end":"remove"'), "host controls do not send mute-all, end, and remove");
assert(html.includes("payload.targetPeerId=extra||\"\""), "remove does not send targetPeerId");
assert(html.includes("peerId:S.peerId,control"), "host control does not send the server-issued peerId");
assert(html.includes('S.role==="host"&&p.peerId&&p.peerId!=S.peerId'), "remove is not limited to other participants for hosts");
assert(html.includes('if(S.role!=="host"||!S.peerId)return'), "host control handler is not limited to host role");
assert(html.includes("Only the host can do that."), "host control 403 feedback missing");
assert(html.includes('S.chatDraft=""'), "chat draft is not cleared on send");
assert(!html.includes('S.role=U.role') && !html.includes('role:"host"'), "classroom invents a client host role");

import { createServer } from "node:http";
import { createHmac } from "node:crypto";

const store = new Map();
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("http://127.0.0.1")) return realFetch(url, options);
  const command = JSON.parse(options.body);
  const [op, key, a, b] = command;
  let result = null;
  if (op === "GET") result = store.has(key) ? store.get(key) : null;
  if (op === "SET") { if (command.includes("NX") && store.has(key)) { result = null; } else { store.set(key, a); result = "OK"; } }
  if (op === "DEL") { store.delete(key); result = 1; }
  if (op === "EXPIRE") result = 1;
  if (op === "EVAL" && String(command[1]).includes("redis.call('GET'")) {
    result = store.get(command[3]) === command[4] ? (store.delete(command[3]), 1) : 0;
  }
  if (op === "INCR") { const n = Number(store.get(key) || 0) + 1; store.set(key, String(n)); result = n; }
  if (op === "HSET") {
    const hash = JSON.parse(store.get(key) || "{}");
    hash[a] = b;
    store.set(key, JSON.stringify(hash));
    result = 1;
  }
  if (op === "HGET") result = JSON.parse(store.get(key) || "{}")[a] || null;
  if (op === "HDEL") {
    const hash = JSON.parse(store.get(key) || "{}");
    delete hash[a];
    store.set(key, JSON.stringify(hash));
    result = 1;
  }
  if (op === "HGETALL") result = Object.entries(JSON.parse(store.get(key) || "{}")).flat();
  if (op === "LPUSH") {
    const list = JSON.parse(store.get(key) || "[]");
    list.unshift(a);
    store.set(key, JSON.stringify(list));
    result = list.length;
  }
  if (op === "RPOP") {
    const list = JSON.parse(store.get(key) || "[]");
    result = list.pop() || null;
    store.set(key, JSON.stringify(list));
  }
  return { ok: true, status: 200, json: async () => ({ result }) };
};

process.env.AUTH_SECRET = "phase4-host-secret";
process.env.KV_REST_API_URL = "https://kv.example";
process.env.KV_REST_API_TOKEN = "redis-secret-token";
process.env.MENTOR_EMAILS = "mentor@example.com";
process.env.ADMIN_EMAILS = "boss@example.com";

const code = "abc-defg-hij";
store.set(`nt:meet:${code}`, JSON.stringify({ id: "meet-1", code, title: "London", hostUserId: "", status: "scheduled" }));
store.set("nt:ws:sessions", JSON.stringify([{ id: "ses-mon", meetCode: code, status: "UPCOMING" }]));
store.set("nt:ws:rsv:ses-mon:usr-seat", JSON.stringify({ sessionId: "ses-mon", userId: "usr-seat" }));

function putUser(user) { store.set(`nt:user:${user.email}`, JSON.stringify(user)); }
function cookieFor(user) {
  const jti = `jti-${user.id}`;
  store.set(`nt:session:${jti}`, JSON.stringify({ userId: user.id, email: user.email, exp: Math.floor(Date.now() / 1000) + 600, tv: 1 }));
  const payload = { sub: user.id, email: user.email, role: user.role, jti, tv: 1, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return `nt_session=${encodeURIComponent(`v1.${body}.${signature}`)}`;
}

const student = { id: "usr-seat", email: "seat@example.com", name: "Seat Holder", role: "member", status: "active", tokenVersion: 1 };
const mentor = { id: "usr-mentor", email: "mentor@example.com", name: "Mentor", role: "mentor", status: "active", tokenVersion: 1 };
const admin = { id: "usr-admin", email: "boss@example.com", name: "Boss", role: "admin", status: "active", tokenVersion: 1 };
putUser(student); putUser(mentor); putUser(admin);

const { default: meetHandler } = await import("../../api/meet-signaling.js");
const server = createServer((req, res) => {
  const fake = {
    status(code) { this.code = code; return this; },
    setHeader() {},
    json(body) { this.body = body; this.end(); },
    end() {
      res.statusCode = this.code || 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(this.body || {}));
    },
  };
  const url = new URL(req.url, "http://127.0.0.1");
  req.query = Object.fromEntries(url.searchParams.entries());
  meetHandler(req, fake);
});
await new Promise((resolve) => server.listen(0, resolve));
const base = `http://127.0.0.1:${server.address().port}`;
async function call(path, options = {}) {
  const response = await realFetch(base + path, {
    ...options,
    headers: { origin: base, ...(options.headers || {}) },
  });
  const text = await response.text();
  return { status: response.status, json: JSON.parse(text), text };
}

const hostJoin = await call("/api/meet-signaling?action=join", {
  method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(mentor) },
  body: JSON.stringify({ code }),
});
assert(hostJoin.status === 200 && hostJoin.json.role === "host", hostJoin.text);
const studentJoin = await call("/api/meet-signaling?action=join", {
  method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(student) },
  body: JSON.stringify({ code }),
});
assert(studentJoin.status === 200 && studentJoin.json.role === "participant", studentJoin.text);

const studentMute = await call("/api/meet-signaling?action=host-control", {
  method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(student) },
  body: JSON.stringify({ code, peerId: studentJoin.json.peerId, control: "mute-all" }),
});
assert(studentMute.status === 403, `student mute-all ${studentMute.status}`);
const studentEnd = await call("/api/meet-signaling?action=host-control", {
  method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(student) },
  body: JSON.stringify({ code, peerId: studentJoin.json.peerId, control: "end" }),
});
assert(studentEnd.status === 403, `student end ${studentEnd.status}`);
const studentRemove = await call("/api/meet-signaling?action=host-control", {
  method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(student) },
  body: JSON.stringify({ code, peerId: studentJoin.json.peerId, control: "remove", targetPeerId: hostJoin.json.peerId }),
});
assert(studentRemove.status === 403, `student remove ${studentRemove.status}`);

const hostMute = await call("/api/meet-signaling?action=host-control", {
  method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(mentor) },
  body: JSON.stringify({ code, peerId: hostJoin.json.peerId, control: "mute-all" }),
});
assert(hostMute.status === 200, hostMute.text);

const adminJoin = await call("/api/meet-signaling?action=join", {
  method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(admin) },
  body: JSON.stringify({ code }),
});
assert(adminJoin.status === 200 && adminJoin.json.role === "host", adminJoin.text);
const adminRemove = await call("/api/meet-signaling?action=host-control", {
  method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(admin) },
  body: JSON.stringify({ code, peerId: adminJoin.json.peerId, control: "remove", targetPeerId: studentJoin.json.peerId }),
});
assert(adminRemove.status === 200, adminRemove.text);
const hostEnd = await call("/api/meet-signaling?action=host-control", {
  method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(mentor) },
  body: JSON.stringify({ code, peerId: hostJoin.json.peerId, control: "end" }),
});
assert(hostEnd.status === 200, hostEnd.text);
assert(JSON.parse(store.get(`nt:meet:${code}`)).status === "ended", "host end did not end the meeting");

server.close();
console.log("phase 4 frontend meeting tests passed");

