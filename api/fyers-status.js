// Public FYERS status for the live HTML UI. Never returns secrets.
// Rewritten from /api/fyers/status so Hobby stays within the function limit.

import { allowedOriginFor } from "./_workspace.js";

export default async function handler(req, res) {
  res.setHeader("Vary", "Origin");
  const origin = allowedOriginFor(req);
  if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({
    provider: "FYERS API v3",
    configured: Boolean(process.env.FYERS_APP_ID),
    has_access_token: false,
    status: "disconnected",
    app_id_masked: "",
    app_secret_set: Boolean(process.env.FYERS_APP_SECRET),
    redirect_uri: process.env.FYERS_REDIRECT_URI || "",
    profile_name: null,
    last_verified_at: null,
    error_logs: [],
    ws_status: "disconnected",
    connected_clients: 0,
    active_subscriptions: [],
    last_tick_at: null,
    message: "FYERS live ticks need the FastAPI host. Charts fall back to delayed public candles.",
  });
}
