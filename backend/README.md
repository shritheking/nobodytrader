# MR NOBODY TRADER — Backend

FastAPI backend for the Nobody Trader web app: real auth, **Nobody Meet**
(Shri's own independent WebRTC live classroom — no external meeting
account), live-chart data and FYERS market data. The frontend chart page
uses the official TradingView widget with this backend's candle chart as
fallback; prices are near-live and may be delayed by source/exchange.

Run locally:

```bash
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
pytest tests/ -q
```

Configuration is via server environment variables (see `../.env.example`
for names only). Never commit real secrets.

## Live chart backend

`services/live_chart_service.py` powers the existing endpoints with the
same response shapes as before (additive metadata only):

- `GET /api/tv-candles?symbol=NIFTY&tf=H1` →
  `{"ok", "source", "candles": [{"t","o","h","l","c","v"}], "symbol",
  "timeframe", "timezone", "fetched_at", "stale", "delayed", ...}`
- `GET /api/tv-quotes?tickers=NSE:NIFTY,FX:EURUSD` →
  `{"ok", "source", "quotes": {...}, "fetched_at", "stale", ...}`

Correctness behaviour:

- Exact timeframe aggregation: M1, M3, M5, M15, M30, M45, H1, H2, H4, H8,
  H12, D1, W1, MN1 are built by resampling finer source candles into exact
  buckets (e.g. M3 from 1m, H4 from 60m) — no approximated intervals.
- OHLC validation: null/non-positive/inconsistent rows are dropped;
  duplicates are removed (last wins) and candles are time-sorted.
- Bucket alignment: Indian symbols anchor intraday buckets at 09:15
  Asia/Kolkata and daily buckets at IST midnight; other symbols use UTC
  boundaries.
- Cache with stale fallback: if a refresh fails, the last good response is
  served with `"stale": true` and `"source": "yahoo-cache"`.
- Public-source prices may be delayed by source/exchange; metadata says so.
  Education/analysis only, not order execution.

The FYERS endpoints (`/api/market/*`, `/api/fyers/*`, `/ws/market-data`)
are unchanged; their candle normalizer now also drops invalid OHLC rows.

## Charts page and live sessions page

These endpoints back `/charts` and `/sessions` (`/app/sessions`). Other
pages keep their in-memory demo data.

SQLite file: `WORKSPACE_DB_PATH` (default `backend/workspace.db`). Give
the FastAPI host a persistent disk. SQLite is not durable on Vercel;
the matching `api/charts/*` and `api/sessions*` functions use KV.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/charts/watchlist` | public | Watchlist specs + prices (FYERS, delayed public quotes, or labeled sample) |
| GET | `/api/charts/candles?symbol=&timeframe=` | public | FYERS candles, else delayed public candles, else labeled sample miss |
| GET | `/api/charts/trades` | public | Persisted simulated trade history |
| POST | `/api/charts/trades` | public | Persist a simulated journal trade (not live orders) |
| GET | `/api/charts/positions` | public | Simulated positions (no live execution) |
| GET | `/api/charts/orders` | public | Simulated pending orders (no live execution) |
| GET | `/api/sessions` | public | Classroom schedule |
| POST | `/api/sessions` | admin | Create a session |
| PATCH | `/api/sessions/{id}` | admin | Update DEMO_STREAM / UPCOMING / COMPLETED |
| GET | `/api/sessions/roster` | public | Classroom participant roster |
| GET/POST | `/api/sessions/{id}/chat` | public | Persisted classroom chat |
| GET | `/api/sessions/{id}/participants` | public | Roster + live Nobody Meet peers |
| WS | `/ws/meet/{code}` | cookie/guest | Existing Nobody Meet signaling for the classroom |

If live FYERS data is unavailable the charts responses set `"sample"` or
`"delayed"` and a note; they do not claim the feed is live.

## Auth backend (login / signup)

`services/auth_service.py` + `api/routes/auth.py`. Users and sessions in
SQLite (`AUTH_DB_PATH`, default `backend/auth.db`, git-ignored).
Passwords are PBKDF2-HMAC-SHA256 with per-user salt; session tokens are
HMAC-SHA256 signed (`v1.<payload>.<signature>`, 7-day expiry) with
server-side session records so logout and password change revoke them.
Set `AUTH_SECRET` in production — token issuing is refused without it
(local dev falls back to an ephemeral secret). Sessions are delivered
as an httpOnly `nt_session` cookie (plus a bearer token in JSON for
non-browser clients); the frontend never stores the token.

Roles: `member` by default; `admin` only for emails in the
`ADMIN_EMAILS` allowlist, re-checked at signup, login and `/me`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/auth/status` | public | Configured? (no secrets) |
| POST | `/api/auth/signup` | public | Create account (409 on duplicate email) |
| POST | `/api/auth/login` | public | Sign in (generic errors, rate-limited) |
| GET | `/api/auth/me` | session | Current user |
| POST | `/api/auth/logout` | session | Revoke session |
| POST | `/api/auth/change-password` | session | Change password, revoke other sessions |

The Vercel serverless equivalent is `api/auth.js` with the same API
shape, backed by Upstash/Vercel KV (`KV_REST_API_URL` /
`KV_REST_API_TOKEN`); without KV it returns `503 not_configured`.
SQLite and KV account stores do not sync — pick one per deployment.
SQLite needs a persistent disk on the FastAPI host.

## Nobody Meet backend (live classroom)

`services/meet_service.py` + `api/routes/meet.py`. Scheduled sessions
persist in SQLite (`MEET_DB_PATH`, default `backend/meet.db`) with
meeting codes like `abc-defg-hij` and join paths `/sessions?meet=<code>`.
Media is peer-to-peer WebRTC; this server relays signaling only.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/meet/ice-config` | public | STUN (+ TURN when configured) |
| POST | `/api/meet/meetings` | signed-in / admin key | Schedule a session |
| GET | `/api/meet/meetings` | public | Upcoming sessions + live counts |
| GET | `/api/meet/meetings/{code}` | public | One session |
| DELETE | `/api/meet/meetings/{code}` | host / admin | Cancel session |
| WS | `/ws/meet/{code}?name=` | cookie or token | Signaling room |

Signaling supports join/leave presence, offer/answer/ICE relay, chat,
mic/camera/hand/screen-share presence, and host-only mute-request,
remove and end-for-all. The meeting creator (or an admin) is host;
guests join as participants with a code/link. ICE defaults to public
STUN; set `TURN_URLS` (+ `TURN_USERNAME` / `TURN_CREDENTIAL`) for a
TURN relay across strict NATs — credentials reach clients, so prefer
ephemeral ones.

On Vercel, WebSockets cannot run in functions: either point the
frontend at this FastAPI host with `VITE_SIGNALING_URL=wss://...`, or
use the KV-backed polling fallback in `api/meet-signaling.js`.

## Legacy Zoom backend (optional, not the meeting system)

`integrations/zoom/client.py` (Server-to-Server OAuth),
`services/zoom_service.py` (SQLite persistence + sync),
`api/routes/zoom.py` (routes). Default timezone: `Asia/Kolkata`.

### Configure Zoom (only if you want the legacy integration)

1. In the Zoom Marketplace, create a **Server-to-Server OAuth** app and add
   meeting scopes (create/read/update/delete meetings, registrants).
2. Set server environment variables (names in `../.env.example`):
   `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`.
3. Set `ADMIN_API_KEY` — required as the `X-Admin-Key` header on all
   Zoom write/admin endpoints.
4. Optional: `ZOOM_DB_PATH` for the meetings SQLite file
   (default `backend/zoom_meetings.db`, git-ignored).
5. Webhooks: point Zoom Event Subscriptions at
   `POST https://<your-backend-host>/api/zoom/webhook`, subscribe to
   meeting started/ended/updated/deleted events, and set
   `ZOOM_WEBHOOK_SECRET_TOKEN` to the subscription's secret token.
   The endpoint answers Zoom's `endpoint.url_validation` challenge and
   verifies `x-zm-signature` on every other event.

Without Zoom credentials the backend still works locally: meetings are
stored with `"sync_status": "not_configured"` and no fake Zoom links are
invented. Registrant creation returns `503` until Zoom is configured and
the meeting is synced.

### Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/zoom/status` | public | Configured? (no secrets) |
| POST | `/api/zoom/meetings` | admin | Create instant (no `start_time`) or scheduled meeting |
| GET | `/api/zoom/meetings?status=` | public | List meetings (never includes host `start_url`) |
| GET | `/api/zoom/meetings/{id}` | public/admin | Get meeting (`start_url` only for admin) |
| PATCH | `/api/zoom/meetings/{id}` | admin | Update meeting (syncs to Zoom when configured) |
| DELETE | `/api/zoom/meetings/{id}` | admin | Cancel meeting (deletes on Zoom when configured) |
| POST | `/api/zoom/meetings/{id}/registrants` | admin | Add registrant (Zoom-synced meetings) |
| GET | `/api/zoom/meetings/{id}/registrants` | admin | List registrants |
| POST | `/api/zoom/webhook` | Zoom signature | Webhook: validation challenge + status updates |

Meeting fields: `id`, `zoom_meeting_id`, `topic`, `agenda`, `host`,
`start_time`, `duration`, `timezone`, `join_url`, `status`
(`scheduled`/`instant`/`live`/`ended`/`cancelled`), `sync_status`
(`synced`/`not_configured`/`pending`/`error`), timestamps. The host
`start_url` is stored server-side and returned only to admin callers on
create/get/update/cancel — never in list/public responses. Passcodes are
forwarded to Zoom on create and are not stored.
