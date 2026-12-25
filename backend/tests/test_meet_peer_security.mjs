// peerId spoofing and host-control takeover checks for Vercel Meet signaling.

import { createServer } from "node:http";
import { createHmac } from "node:crypto";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const store = new Map();
const lists = new Map();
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
    const list = lists.get(key) || [];
    list.unshift(a);
    lists.set(key, list);
    result = list.length;
  }
  if (op === "RPOP") {
    const list = lists.get(key) || [];
    result = list.pop() || null;
    lists.set(key, list);
  }
  return { ok: true, status: 200, json: async () => ({ result }) };
};

process.env.AUTH_SECRET = "auth-secret-value";
process.env.KV_REST_API_URL = "https://kv.example";
process.env.KV_REST_API_TOKEN = "redis-secret-token";
process.env.MENTOR_EMAILS = "mentor@example.com";

const code = "abc-defg-hij";
store.set("nt:meet:" + code, JSON.stringify({
  id: "meet-1", code, title: "London", hostUserId: "", status: "scheduled",
}));
store.set("nt:ws:sessions", JSON.stringify([{ id: "ses-mon", meetCode: code, status: "UPCOMING" }]));

function putUser(user) { store.set(`nt:user:${user.email}`, JSON.stringify(user)); }
function cookieFor(user) {
  const jti = `jti-${user.id}`;
  store.set(`nt:session:${jti}`, JSON.stringify({
    userId: user.id, email: user.email, exp: Math.floor(Date.now() / 1000) + 600, tv: 1,
  }));
  const payload = {
    sub: user.id, email: user.email, role: user.role, jti, tv: 1,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", process.env.AUTH_SECRET).update(`v1.${body}`).digest("base64url");
  return `nt_session=${encodeURIComponent(`v1.${body}.${signature}`)}`;
}

const student = { id: "usr-seat", email: "seat@example.com", name: "Seat Holder", role: "member", status: "active", tokenVersion: 1 };
const mentor = { id: "usr-mentor", email: "mentor@example.com", name: "Mentor", role: "mentor", status: "active", tokenVersion: 1 };
putUser(student);
putUser(mentor);
store.set("nt:ws:rsv:ses-mon:usr-seat", JSON.stringify({ sessionId: "ses-mon", userId: "usr-seat" }));

const { default: handler } = await import("../../api/meet-signaling.js");
const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", async () => {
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
    req.query = { action: url.searchParams.get("action"), code: url.searchParams.get("code"), peerId: url.searchParams.get("peerId") };
    req.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    await handler(req, fake);
  });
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
  method: "POST",
  headers: { "content-type": "application/json", cookie: cookieFor(mentor) },
  body: JSON.stringify({ code, peerId: "stolen-host", name: "Fake" }),
});
assert(hostJoin.status === 200, hostJoin.text);
assert(hostJoin.json.peerId !== "stolen-host", "client peerId was accepted");
assert(hostJoin.json.role === "host", "mentor role was not computed server-side");
assert(!hostJoin.text.includes("usr-mentor"), "host user id leaked");

const studentJoin = await call("/api/meet-signaling?action=join", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: cookieFor(student) },
  body: JSON.stringify({ code, peerId: hostJoin.json.peerId, name: "Mentor" }),
});
assert(studentJoin.status === 200, studentJoin.text);
assert(studentJoin.json.peerId !== hostJoin.json.peerId, "student overwrote host peer");
assert(studentJoin.json.role === "participant", "student became host");
const hostPeer = hostJoin.json.peerId;
const studentPeer = studentJoin.json.peerId;
const presence = JSON.parse(store.get(`nt:meet:presence:${code}`));
assert(presence[hostPeer], "host peer missing after student join");
assert(JSON.parse(presence[hostPeer]).userId === "usr-mentor", "host userId not stored");
assert(JSON.parse(presence[studentPeer]).name === "Seat Holder", "client name was trusted");

async function studentPost(action, body) {
  return call(`/api/meet-signaling?action=${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: cookieFor(student) },
    body: JSON.stringify({ code, ...body }),
  });
}

for (const control of ["end", "remove", "mute-request"]) {
  const denied = await studentPost("host-control", { peerId: hostPeer, control, to: studentPeer });
  assert(denied.status === 403, `${control} spoof ${denied.status}`);
}
assert(JSON.parse(store.get("nt:meet:" + code)).status !== "ended", "meeting ended by student");
assert(JSON.parse(store.get(`nt:meet:presence:${code}`))[hostPeer], "host removed by student");

const stolenPoll = await call(`/api/meet-signaling?action=poll&code=${code}&peerId=${hostPeer}`, {
  headers: { cookie: cookieFor(student) },
});
assert(stolenPoll.status === 403, `poll spoof ${stolenPoll.status}`);

const spoofSignal = await studentPost("signal", { peerId: hostPeer, from: hostPeer, to: studentPeer, type: "offer", payload: {} });
assert(spoofSignal.status === 403, `signal spoof ${spoofSignal.status}`);
const spoofChat = await studentPost("chat", { peerId: hostPeer, name: "Mentor", text: "nope" });
assert(spoofChat.status === 403, `chat spoof ${spoofChat.status}`);
const spoofPresence = await studentPost("presence", { peerId: hostPeer, mic: true });
assert(spoofPresence.status === 403, `presence spoof ${spoofPresence.status}`);
const spoofLeave = await studentPost("leave", { peerId: hostPeer });
assert(spoofLeave.status === 403, `leave spoof ${spoofLeave.status}`);
assert(JSON.parse(store.get(`nt:meet:presence:${code}`))[hostPeer], "host left by student");

const ownSignal = await studentPost("signal", { peerId: studentPeer, from: hostPeer, to: hostPeer, type: "offer", payload: { sdp: "x" } });
assert(ownSignal.status === 200, ownSignal.text);
const ownChat = await studentPost("chat", { peerId: studentPeer, name: "Mentor", text: "hello" });
assert(ownChat.status === 200, ownChat.text);
const hostPoll = await call(`/api/meet-signaling?action=poll&code=${code}&peerId=${hostPeer}`, {
  headers: { cookie: cookieFor(mentor) },
});
assert(hostPoll.status === 200, hostPoll.text);
const chat = hostPoll.json.messages.find((message) => message.type === "chat");
const offer = hostPoll.json.messages.find((message) => message.type === "offer");
assert(chat && chat.from === studentPeer && chat.name === "Seat Holder", JSON.stringify(hostPoll.json.messages));
assert(offer && offer.from === studentPeer, JSON.stringify(hostPoll.json.messages));
assert(hostPoll.json.participants.every((peer) => !peer.userId), "participant list leaked userId");

const hostPresence = await call("/api/meet-signaling?action=presence", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: cookieFor(mentor) },
  body: JSON.stringify({ code, peerId: hostPeer, mic: true }),
});
assert(hostPresence.status === 200, hostPresence.text);
const hostControl = await call("/api/meet-signaling?action=host-control", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: cookieFor(mentor) },
  body: JSON.stringify({ code, peerId: hostPeer, control: "mute-request", to: studentPeer }),
});
assert(hostControl.status === 200, hostControl.text);
const studentPoll = await call(`/api/meet-signaling?action=poll&code=${code}&peerId=${studentPeer}`, {
  headers: { cookie: cookieFor(student) },
});
assert(studentPoll.status === 200, studentPoll.text);
const leave = await studentPost("leave", { peerId: studentPeer });
assert(leave.status === 200, leave.text);

server.close();
console.log("meet peer security tests passed");
