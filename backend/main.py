import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from api.routes.fyers import router as fyers_router
from api.routes.market_data import router as market_router
from api.routes.trading import router as trading_router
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
app.include_router(trading_router)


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


_TV_CACHE = {"ts": 0.0, "quotes": {}}
_TV_DEFAULT_TICKERS = [
    "FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX_IDC:USDINR", "FX:AUDUSD",
    "FX:USDCAD", "FX:USDCHF", "FX:NZDUSD", "FX:EURGBP", "FX:EURJPY", "FX:GBPJPY",
    "NSE:NIFTY", "NSE:BANKNIFTY", "NSE:CNXFINANCE", "BSE:SENSEX",
    "NSE:RELIANCE", "NSE:TCS", "NSE:HDFCBANK", "NSE:INFY", "NSE:ICICIBANK", "NSE:SBIN",
    "OANDA:XAUUSD", "MCX:CRUDEOIL1!", "OANDA:XAGUSD",
    "BITSTAMP:BTCUSD", "BITSTAMP:ETHUSD", "DJ:DJI", "NASDAQ:NDX",
]


@app.get("/api/tv-quotes")
def tv_quotes(tickers: str = ""):
    import json, time, urllib.request
    now = time.time()
    if not tickers and _TV_CACHE["quotes"] and now - _TV_CACHE["ts"] < 5:
        return {"ok": True, "source": "tradingview", "quotes": _TV_CACHE["quotes"]}
    tlist = [s.strip() for s in tickers.split(",") if s.strip()][:40] if tickers else _TV_DEFAULT_TICKERS
    try:
        payload = json.dumps({
            "symbols": {"tickers": tlist, "query": {"types": []}},
            "columns": ["close", "change", "change_abs", "open", "high", "low", "volume"],
        }).encode("utf-8")
        req = urllib.request.Request(
            "https://scanner.tradingview.com/global/scan",
            data=payload,
            headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0"},
        )
        with urllib.request.urlopen(req, timeout=8) as r:
            d = json.loads(r.read().decode("utf-8"))
        quotes = {}
        for row in d.get("data", []):
            vals = row.get("d") or []
            if vals and vals[0] is not None:
                quotes[row["s"]] = {
                    "close": vals[0], "chp": vals[1], "ch": vals[2],
                    "open": vals[3], "high": vals[4], "low": vals[5], "volume": vals[6],
                }
        if not tickers and quotes:
            _TV_CACHE["quotes"] = quotes
            _TV_CACHE["ts"] = now
        return {"ok": True, "source": "tradingview", "quotes": quotes}
    except Exception as exc:
        if _TV_CACHE["quotes"]:
            return {"ok": True, "source": "tradingview-cache", "quotes": _TV_CACHE["quotes"]}
        return {"ok": False, "error": str(exc), "quotes": {}}


_YF_SYM = {
    "EURUSD": "EURUSD=X", "GBPUSD": "GBPUSD=X", "USDJPY": "JPY=X", "USDINR": "INR=X",
    "AUDUSD": "AUDUSD=X", "USDCAD": "CAD=X", "USDCHF": "CHF=X", "NZDUSD": "NZDUSD=X",
    "EURGBP": "EURGBP=X", "EURJPY": "EURJPY=X", "GBPJPY": "GBPJPY=X",
    "NIFTY": "^NSEI", "BANKNIFTY": "^NSEBANK", "FINNIFTY": "NIFTY_FIN_SERVICE.NS", "SENSEX": "^BSESN",
    "RELIANCE": "RELIANCE.NS", "TCS": "TCS.NS", "HDFCBANK": "HDFCBANK.NS", "INFY": "INFY.NS",
    "ICICIBANK": "ICICIBANK.NS", "SBIN": "SBIN.NS",
    "XAUUSD": "GC=F", "CRUDEOIL": "CL=F", "XAGUSD": "SI=F",
    "BTCUSD": "BTC-USD", "ETHUSD": "ETH-USD", "US30": "^DJI", "NAS100": "^NDX",
}
_YF_TF = {
    "M1": ("1m", "5d"), "M3": ("2m", "5d"), "M5": ("5m", "5d"), "M15": ("15m", "1mo"),
    "M30": ("30m", "1mo"), "M45": ("30m", "1mo"), "H1": ("1h", "1mo"), "H2": ("1h", "3mo"),
    "H4": ("1h", "3mo"), "H8": ("1d", "1y"), "H12": ("1d", "1y"),
    "D1": ("1d", "1y"), "W1": ("1wk", "5y"), "MN1": ("1mo", "10y"),
}
_CANDLE_CACHE = {}


@app.get("/api/tv-candles")
def tv_candles(symbol: str = "NIFTY", tf: str = "H1"):
    import json, time, urllib.parse, urllib.request
    sym = symbol.upper()
    tf_u = tf.upper()
    yf_sym = _YF_SYM.get(sym)
    if not yf_sym:
        return {"ok": False, "candles": []}
    key = (sym, tf_u)
    now = time.time()
    cached = _CANDLE_CACHE.get(key)
    if cached and now - cached["ts"] < 30:
        return {"ok": True, "source": "yahoo-finance", "candles": cached["candles"]}
    interval, rng = _YF_TF.get(tf_u, ("1h", "1mo"))
    try:
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(yf_sym)}?interval={interval}&range={rng}"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=8) as r:
            d = json.loads(r.read().decode("utf-8"))
        res = (d.get("chart") or {}).get("result", [{}])[0]
        ts = res.get("timestamp") or []
        q = (res.get("indicators") or {}).get("quote", [{}])[0]
        opens, highs, lows, closes, vols = q.get("open", []), q.get("high", []), q.get("low", []), q.get("close", []), q.get("volume", [])
        candles = []
        for i, t in enumerate(ts):
            o = opens[i] if i < len(opens) else None
            h = highs[i] if i < len(highs) else None
            l = lows[i] if i < len(lows) else None
            c = closes[i] if i < len(closes) else None
            v = vols[i] if i < len(vols) else 1
            if o is not None and h is not None and l is not None and c is not None:
                candles.append({"t": t, "o": o, "h": h, "l": l, "c": c, "v": v or 1})
        candles = candles[-260:]
        _CANDLE_CACHE[key] = {"ts": now, "candles": candles}
        return {"ok": True, "source": "yahoo-finance", "candles": candles}
    except Exception as exc:
        if cached:
            return {"ok": True, "source": "yahoo-cache", "candles": cached["candles"]}
        return {"ok": False, "error": str(exc), "candles": []}
