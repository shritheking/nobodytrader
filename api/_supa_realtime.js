// Server-side Supabase Realtime Private Broadcast adapter (Phase SR1).
// Optional transport behind REALTIME_PROVIDER=supabase. Ably remains default.
//
// SECURITY:
// - Server-only. Never imported by frontend code.
// - Mints short-lived HS256 JWTs scoped strictly to the user's permitted
//   NobodyTrader Community channels (nt_channels / nt_write_channels).
// - NEVER exposes SUPABASE_SERVICE_ROLE_KEY or SUPABASE_JWT_SECRET to browsers.
// - Fails closed (enabled: false) when required configuration is missing.

import { createHmac } from "node:crypto";

if (typeof window !== "undefined") {
  throw new Error("api/_supa_realtime.js is server-only and must never run in the browser.");
}

export const SUPA_CHANNEL_PREFIX = "nt:comm:";
export const SUPA_TYPING_PREFIX = "nt:comm:typing:";

export function realtimeProvider() {
  return String(process.env.REALTIME_PROVIDER || "").trim().toLowerCase() === "supabase"
    ? "supabase"
    : "ably";
}

function base64UrlEncode(input) {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function signHs256Jwt(payload, secret) {
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64UrlEncode(JSON.stringify(payload));
  const sig = createHmac("sha256", String(secret))
    .update(`${header}.${body}`, "utf8")
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${header}.${body}.${sig}`;
}

export function issueSupabaseRealtimeToken({
  user,
  role,
  channels,
  writableChannels,
  ttlSec = 3600,
}) {
  const supabaseUrl = String(process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const jwtSecret = String(process.env.SUPABASE_JWT_SECRET || "").trim();
  const anonKey = String(process.env.SUPABASE_ANON_KEY || "").trim();

  if (!supabaseUrl || !jwtSecret) {
    return { enabled: false, reason: "realtime_not_configured" };
  }
  if (!user?.id || !Array.isArray(channels) || channels.length === 0) {
    return { enabled: false, reason: "no_permitted_channels" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + Math.max(60, Math.min(3600, Number(ttlSec) || 3600));
  const allowedTopics = channels.map((id) => `${SUPA_CHANNEL_PREFIX}${id}`);
  const writableTopics = (Array.isArray(writableChannels) ? writableChannels : [])
    .filter((id) => channels.includes(id))
    .map((id) => `${SUPA_TYPING_PREFIX}${id}`);

  const claims = {
    sub: String(user.id),
    role: "authenticated",
    aud: "authenticated",
    iat: nowSec,
    exp: expSec,
    nt_role: String(role || "member"),
    nt_channels: allowedTopics,
    nt_write_channels: writableTopics,
  };

  const token = signHs256Jwt(claims, jwtSecret);
  const wsUrl = supabaseUrl.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");

  return {
    enabled: true,
    provider: "supabase",
    wsUrl: `${wsUrl}/realtime/v1/websocket`,
    anonKey, // public anon key only (never service-role key!)
    token,
    expires: expSec * 1000,
    channels: [...channels],
    typingChannels: (Array.isArray(writableChannels) ? writableChannels : []).filter((id) => channels.includes(id)),
    channelPrefix: SUPA_CHANNEL_PREFIX,
    typingPrefix: SUPA_TYPING_PREFIX,
  };
}

export async function publishSupabaseRealtimeEvent(ev) {
  const supabaseUrl = String(process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!supabaseUrl || !serviceKey || !ev || !ev.channel) return false;

  const isTyping = ev.type === "typing";
  const topic = isTyping
    ? `${SUPA_TYPING_PREFIX}${ev.channel}`
    : `${SUPA_CHANNEL_PREFIX}${ev.channel}`;
  const eventName = String(ev.type || "event");

  const body = JSON.stringify({
    messages: [
      {
        topic,
        event: eventName,
        private: true,
        payload: ev,
      },
    ],
  });

  const t0 = performance.now();
  try {
    const resp = await fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(2500),
    });
    if (resp.ok) {
      const ms = Math.round(performance.now() - t0);
      if (ms > 400) console.log("[comm:perf]", JSON.stringify({ stage: "supa_rt_publish", type: eventName, ms }));
      return true;
    }
    console.log("[comm:perf]", JSON.stringify({ stage: "supa_rt_publish_failed", type: eventName, status: resp.status }));
    return false;
  } catch {
    console.log("[comm:perf]", JSON.stringify({ stage: "supa_rt_publish_error", type: eventName }));
    return false;
  }
}
