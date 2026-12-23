# MR NOBODY TRADER

React + TypeScript + Vite trading education platform: TradingView-based
charts with near-live quotes, tools/calculators, academy, community,
practice arena, AI analyst, real login/signup, and **Nobody Meet** —
Shri's own independent live classroom (WebRTC camera/mic/screen share,
chat, host controls). No external meeting account is required.

Market data is near-live and may be delayed by source/exchange. It is
for education and analysis only — not FYERS tick data and not order
execution.

## Local development

```bash
npm install
npm run dev            # Vite frontend on :5173, proxies /api and /ws to :8000

# Backend (separate terminal)
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
pytest tests/ -q
```

Without `AUTH_SECRET`, local development uses an ephemeral per-process
secret (sessions reset on restart). Production refuses to issue tokens
until `AUTH_SECRET` is set.

## Deploy on Vercel (recommended frontend + serverless API)

1. Import this repo in the existing Vercel project. `vercel.json` keeps
   the current Vite build, then copies `pipforge_trading_chart_v7.html`
   to `dist/index.html` so the deployed interface stays the live HTML
   UI. `api/*.js` remain the serverless functions.
2. Create a KV store (Vercel KV / Upstash) and connect it to the
   project so `KV_REST_API_URL` and `KV_REST_API_TOKEN` are set.
   Serverless signup/login and the Nobody Meet polling signaling
   fallback store data there; without KV they honestly return
   `503 not_configured` instead of faking persistence.
3. Set environment variables (names in `.env.example`):
   - `AUTH_SECRET` — long random secret (required).
   - `ADMIN_EMAILS` — comma-separated admin emails; those accounts get
     the admin role at signup/login. Everyone else is a member.
   - `KV_REST_API_URL`, `KV_REST_API_TOKEN` — from the KV store.
   - Optional password reset: `RESEND_API_KEY`, `EMAIL_FROM`, and
     `APP_BASE_URL`. Reset mail uses Resend's free REST API. If any of
     these is unset, `/api/auth/forgot-password` still returns a generic
     message and does not send mail or return the reset token.
   - Optional: `ADMIN_API_KEY` for session administration. Empty keys
     are rejected. Production keys must be at least 16 characters.
   - Optional: `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` for
     reliable WebRTC across strict NATs (public STUN is the default;
     TURN credentials are visible to clients, so prefer ephemeral ones).
   - Optional: `VITE_SIGNALING_URL` — `wss://` base of a FastAPI
     signaling host (see below). Build-time variable; redeploy after
     changing it.
4. Deploy, then sign up with an `ADMIN_EMAILS` address to get the
   admin account.

The live deployment at https://nobodytrader.vercel.app is this HTML UI.
Charts (`#chart`) and Sessions (`#sessions`) are the views wired to the
new backend. Other views are unchanged.

## Nobody Meet signaling options

WebRTC media is peer-to-peer; the server only relays signaling.

- **Preferred:** run the FastAPI backend on a host with WebSocket
  support (Render/Railway/Fly/a VPS), set `VITE_SIGNALING_URL` to its
  `wss://` base, and set `ALLOWED_ORIGINS` on FastAPI to your site
  origin. Signaling runs at `/ws/meet/{code}`.
- **Vercel-only fallback:** WebSockets cannot run on Vercel functions,
  so `api/meet-signaling.js` provides polling signaling backed by KV.
  It works without a second host but is higher-latency; configure KV
  (above) to enable it.

## FastAPI alternative hosting (full backend)

The FastAPI app in `backend/` provides the same `/api/auth/*` shape,
Nobody Meet scheduling + WebSocket signaling, live-chart endpoints and
FYERS market data. Host it anywhere Python runs:

```bash
cd backend
pip install -r requirements.txt
APP_ENV=production AUTH_SECRET=... ADMIN_EMAILS=you@example.com \
ALLOWED_ORIGINS=https://your-site.example \
uvicorn main:app --host 0.0.0.0 --port 8000
```

The live site is `pipforge_trading_chart_v7.html`. Its Charts view
(`#chart`) reads `/api/market/candles` and `/api/market/quotes`. Its
Sessions view (`#sessions`) reads `/api/sessions` and can reserve a seat
with `/api/sessions/{id}/reserve`. Password reset links open
`#reset-password`. Continue with Google stays a local demo and cannot
reserve a seat. Other views stay as they are.

Persistence warnings:

- FastAPI auth/meetings/workspace data use SQLite (`AUTH_DB_PATH`,
  `MEET_DB_PATH`, `WORKSPACE_DB_PATH`). Give the host a persistent
  disk/volume, or data is lost on restart. SQLite is **not** durable on
  Vercel — that is why serverless uses KV.
- FastAPI SQLite accounts and Vercel KV accounts are separate stores
  and do not sync automatically. Pick one auth backend per deployment,
  or migrate to a shared Postgres later.
- Set `ALLOWED_ORIGINS` to real origins in production; credentialed
  CORS cannot use `*`.

## Legacy Zoom code

Older optional Zoom API code remains in `backend/` and
`api/zoom-meetings.js` for reference. It is **not** the meeting system,
is not wired into the UI, and needs no Zoom account or credentials to
deploy Nobody Trader. See `backend/README.md`.
