import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from api.routes.auth import router as auth_router
from api.routes.charts import router as charts_router
from api.routes.fyers import router as fyers_router
from api.routes.market_data import router as market_router
from api.routes.meet import router as meet_router
from api.routes.sessions import router as sessions_router
from api.routes.trading import router as trading_router
from api.routes.zoom import router as zoom_router
from services.live_chart_service import (
    TIMEFRAME_PLAN,
    TV_DEFAULT_TICKERS,
    YF_SYM,
    get_tv_candles,
    get_tv_quotes,
)
from config.settings import settings
from integrations.fyers.websocket import fyers_ws_manager

ROOT_HTML = Path(__file__).resolve().parent.parent / "pipforge_trading_chart_v7.html"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    fyers_ws_manager.attach_loop(asyncio.get_running_loop())
    yield
    fyers_ws_manager.stop_upstream()


app = FastAPI(
    title="MR NOBODY TRADER — Backend API",
    version="1.0.0",
    description="Auth, Nobody Meet live classroom, live chart and FYERS market data (no order execution).",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    # Credentialed CORS (auth cookie) cannot use "*": list real origins via
    # ALLOWED_ORIGINS (comma-separated) in production.
    allow_origins=[o for o in settings.allowed_origins if o != "*"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-Admin-Key"],
)

app.include_router(auth_router)
app.include_router(fyers_router)
app.include_router(market_router)
app.include_router(charts_router)
app.include_router(meet_router)
app.include_router(sessions_router)
app.include_router(trading_router)
app.include_router(zoom_router)


@app.get("/", include_in_schema=False)
def serve_app():
    return FileResponse(ROOT_HTML, media_type="text/html", headers={"Cache-Control": "no-store"})


@app.get("/health")
def health():
    return {"ok": True, "service": "mr-nobody-trader-fyers-api"}


_CAL_CACHE = {"ts": 0.0, "events": []}


@app.get("/api/calendar")
def free_calendar():
    import json, time, urllib.request
    now = time.time()
    if _CAL_CACHE["events"] and now - _CAL_CACHE["ts"] < 600:
        return {"ok": True, "source": "forexfactory-free", "events": _CAL_CACHE["events"]}
    try:
        req = urllib.request.Request(
            "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
            headers={"User-Agent": "Mozilla/5.0"},
        )
        with urllib.request.urlopen(req, timeout=8) as r:
            data = json.loads(r.read().decode("utf-8"))
        _CAL_CACHE["events"] = data if isinstance(data, list) else []
        _CAL_CACHE["ts"] = now
        return {"ok": True, "source": "forexfactory-free", "events": _CAL_CACHE["events"]}
    except Exception as exc:
        if _CAL_CACHE["events"]:
            return {"ok": True, "source": "forexfactory-cache", "events": _CAL_CACHE["events"]}
        return {"ok": False, "error": str(exc), "events": []}


# Live chart backend lives in services/live_chart_service.py: exact
# timeframe aggregation/resampling, OHLC validation, bucket alignment,
# cache with stale fallback. Response shapes stay backward compatible
# ({"ok", "source", "quotes"/"candles"}) with additive metadata.
_TV_DEFAULT_TICKERS = TV_DEFAULT_TICKERS
_YF_SYM = YF_SYM
_YF_TF = TIMEFRAME_PLAN


@app.get("/api/tv-quotes")
def tv_quotes(tickers: str = ""):
    return get_tv_quotes(tickers)


@app.get("/api/tv-candles")
def tv_candles(symbol: str = "NIFTY", tf: str = "H1"):
    payload = get_tv_candles(symbol=symbol, tf=tf)
    if payload.get("error") == "unsupported_symbol":
        from fastapi.responses import JSONResponse

        return JSONResponse(status_code=400, content=payload)
    payload.setdefault("live", False)
    payload.setdefault("fallback", True)
    payload.setdefault("sample", not payload.get("ok"))
    payload.setdefault("dataStatus", "fallback")
    return payload
