# MR NOBODY TRADER — Backend

FastAPI backend for the Nobody Trader web/mobile app. **Backend only:**
nothing here changes the UI (`src/**`, `index.html`,
`pipforge_trading_chart_v7.html` are untouched by the chart/Zoom work).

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

## Zoom meeting backend (live sessions)

`integrations/zoom/client.py` (Server-to-Server OAuth),
`services/zoom_service.py` (SQLite persistence + sync),
`api/routes/zoom.py` (routes). Default timezone: `Asia/Kolkata`.

### Configure Zoom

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
