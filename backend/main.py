import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from api.routes.fyers import router as fyers_router
from api.routes.market_data import router as market_router
from config.settings import settings
from integrations.fyers.websocket import fyers_ws_manager

ROOT_HTML = Path(__file__).resolve().parent.parent / "pipforge_trading_chart_v7.html"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    fyers_ws_manager.attach_loop(asyncio.get_running_loop())
    yield
    fyers_ws_manager.stop_upstream()


app = FastAPI(
    title="MR NOBODY TRADER — FYERS Market Data API",
    version="1.0.0",
    description="Non-Trading Market Analysis API powered by FYERS API v3 (No order execution).",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(fyers_router)
app.include_router(market_router)


@app.get("/", include_in_schema=False)
def serve_app():
    return FileResponse(ROOT_HTML, media_type="text/html", headers={"Cache-Control": "no-store"})


@app.get("/health")
def health():
    return {"ok": True, "service": "mr-nobody-trader-fyers-api", "allowed_origins": settings.allowed_origins}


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
