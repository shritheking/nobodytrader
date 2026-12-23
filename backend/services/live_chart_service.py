"""Live chart backend: correct timeframe aggregation over public candle data.

Backward compatible response shape for ``GET /api/tv-candles``:
``{"ok": bool, "source": str, "candles": [{"t","o","h","l","c","v"}, ...]}``
plus additive metadata (symbol, timeframe, timezone, fetched_at, stale, ...).

Correctness rules (the previous inline implementation approximated several
timeframes, e.g. M3 -> 2m candles and H4 -> 1h candles, with no resampling):

* Every requested timeframe is built by aggregating finer source candles into
  exact buckets of the requested size (M3 from 1m, M45 from 15m, H2/H4/H8/H12
  from 60m, ...). Candle spacing therefore matches the requested timeframe.
* OHLC validation: non-finite / non-positive prices, ``high < max(open, close,
  low)`` and ``low > min(open, close, high)`` rows are dropped, as are
  null/missing values. Rows are deduplicated by timestamp (last wins) and
  sorted ascending.
* Bucket alignment: Indian symbols (NSE/BSE/MCX watchlist) anchor intraday
  buckets at 09:15 Asia/Kolkata (the NSE/BSE session open) each trading day,
  so e.g. H1 buckets start 09:15, 10:15, ... and D1 buckets start at IST
  midnight. Other symbols anchor intraday buckets at UTC epoch boundaries
  (00:00 UTC) and D1/W1/MN1 at UTC midnight / Monday / month start.
* Cache: successful responses are cached briefly; if a refresh fails the
  last good response is served with ``stale: true`` instead of an error.
* Prices may be delayed by the source/exchange; metadata says so explicitly.
"""

from __future__ import annotations

import json
import math
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any, Callable
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")
UTC = timezone.utc

DELAY_NOTE = (
    "Public-source market data; prices may be delayed by source/exchange. "
    "For education/analysis only, not order execution."
)

# Canonical symbol -> Yahoo Finance symbol. Keys match the repo watchlist
# (src/data/marketSampleData.ts) plus the short codes the chart UI sends.
YF_SYM: dict[str, str] = {
    "EURUSD": "EURUSD=X", "GBPUSD": "GBPUSD=X", "USDJPY": "JPY=X", "USDINR": "INR=X",
    "AUDUSD": "AUDUSD=X", "USDCAD": "CAD=X", "USDCHF": "CHF=X", "NZDUSD": "NZDUSD=X",
    "EURGBP": "EURGBP=X", "EURJPY": "EURJPY=X", "GBPJPY": "GBPJPY=X",
    "NIFTY": "^NSEI", "BANKNIFTY": "^NSEBANK", "FINNIFTY": "NIFTY_FIN_SERVICE.NS",
    "SENSEX": "^BSESN",
    "RELIANCE": "RELIANCE.NS", "TCS": "TCS.NS", "HDFCBANK": "HDFCBANK.NS",
    "INFY": "INFY.NS", "ICICIBANK": "ICICIBANK.NS", "SBIN": "SBIN.NS",
    "XAUUSD": "GC=F", "GOLD": "GC=F", "CRUDEOIL": "CL=F", "XAGUSD": "SI=F",
    "BTCUSD": "BTC-USD", "ETHUSD": "ETH-USD", "US30": "^DJI", "NAS100": "^NDX",
}

_SYMBOL_ALIASES = {
    "NIFTY50": "NIFTY",
    "GOLD": "XAUUSD",
    "NIFTYBANK": "BANKNIFTY",
    "CNXFINANCE": "FINNIFTY",
    "GOLDUSD": "XAUUSD",
    "SILVER": "XAGUSD",
    "WTI": "CRUDEOIL",
    "DJI": "US30",
    "NDX": "NAS100",
    "NASDAQ100": "NAS100",
}

INDIAN_SYMBOLS = {
    "NIFTY", "BANKNIFTY", "FINNIFTY", "SENSEX", "RELIANCE", "TCS",
    "HDFCBANK", "INFY", "ICICIBANK", "SBIN", "USDINR",
}

# Requested timeframe -> (yahoo interval, yahoo range). Source interval is
# always <= requested interval so aggregation is exact, never approximated.
TIMEFRAME_PLAN: dict[str, tuple[str, str]] = {
    "M1": ("1m", "5d"),
    "M3": ("1m", "5d"),
    "M5": ("5m", "1mo"),
    "M15": ("15m", "1mo"),
    "M30": ("30m", "1mo"),
    "M45": ("15m", "1mo"),
    "H1": ("60m", "6mo"),
    "H2": ("60m", "1y"),
    "H4": ("60m", "1y"),
    "H8": ("60m", "2y"),
    "H12": ("60m", "2y"),
    "D1": ("1d", "2y"),
    "W1": ("1wk", "10y"),
    "MN1": ("1mo", "max"),
}

_INTRADAY_MINUTES = {
    "M1": 1, "M3": 3, "M5": 5, "M15": 15, "M30": 30, "M45": 45,
    "H1": 60, "H2": 120, "H4": 240, "H8": 480, "H12": 720,
}

SUPPORTED_TIMEFRAMES = tuple(TIMEFRAME_PLAN.keys())


def normalize_symbol(symbol: str) -> str:
    """'NIFTY 50' / 'EUR/USD' / 'xau-usd' -> canonical key like 'NIFTY'/'EURUSD'."""
    raw = "".join(ch for ch in str(symbol or "").upper() if ch.isalnum())
    return _SYMBOL_ALIASES.get(raw, raw)


def normalize_timeframe(tf: str) -> str:
    raw = str(tf or "").strip().upper().replace(" ", "")
    aliases = {"1M": "M1", "3M": "M3", "5M": "M5", "15M": "M15", "30M": "M30",
               "45M": "M45", "60M": "H1", "1H": "H1", "2H": "H2", "4H": "H4",
               "8H": "H8", "12H": "H12", "1D": "D1", "D": "D1", "1W": "W1",
               "W": "W1", "1MO": "MN1", "MO": "MN1"}
    return aliases.get(raw, raw)


def symbol_timezone(symbol: str) -> ZoneInfo | timezone:
    return IST if normalize_symbol(symbol) in INDIAN_SYMBOLS else UTC


def _valid_price(value: Any) -> float | None:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num) or num <= 0:
        return None
    return num


def validate_candles(raw: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Drop invalid rows, dedupe by timestamp (last wins), sort ascending.

    Accepts either {"t","o","h","l","c","v"} or
    {"time","open","high","low","close","volume"} rows.
    """
    by_t: dict[int, dict[str, Any]] = {}
    for row in raw or []:
        if not isinstance(row, dict):
            continue
        t_raw = row.get("t", row.get("time"))
        try:
            t = int(float(t_raw))
        except (TypeError, ValueError):
            continue
        if t <= 0:
            continue
        o = _valid_price(row.get("o", row.get("open")))
        h = _valid_price(row.get("h", row.get("high")))
        l = _valid_price(row.get("l", row.get("low")))
        c = _valid_price(row.get("c", row.get("close")))
        if o is None or h is None or l is None or c is None:
            continue
        if h < max(o, c, l) or l > min(o, c, h):
            continue
        v_raw = row.get("v", row.get("volume", 0))
        try:
            v = float(v_raw) if v_raw is not None else 0.0
        except (TypeError, ValueError):
            v = 0.0
        if not math.isfinite(v) or v < 0:
            v = 0.0
        by_t[t] = {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}
    return [by_t[t] for t in sorted(by_t)]


def bucket_start(ts: int, timeframe: str, symbol: str) -> int:
    """Epoch second at which the bucket containing ``ts`` starts."""
    tf = normalize_timeframe(timeframe)
    tz = symbol_timezone(symbol)
    local = datetime.fromtimestamp(ts, tz=tz)
    if tf in _INTRADAY_MINUTES:
        bucket = _INTRADAY_MINUTES[tf] * 60
        if tz is IST:
            anchor = local.replace(hour=9, minute=15, second=0, microsecond=0)
            anchor_ts = int(anchor.timestamp())
            return anchor_ts + ((ts - anchor_ts) // bucket) * bucket
        return (ts // bucket) * bucket
    if tf == "D1":
        start = local.replace(hour=0, minute=0, second=0, microsecond=0)
        return int(start.timestamp())
    if tf == "W1":
        monday = (local - timedelta(days=local.weekday())).replace(
            hour=0, minute=0, second=0, microsecond=0
        )
        return int(monday.timestamp())
    if tf == "MN1":
        start = local.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        return int(start.timestamp())
    raise ValueError(f"Unsupported timeframe: {timeframe}")


def aggregate_candles(
    raw: list[dict[str, Any]], timeframe: str, symbol: str
) -> list[dict[str, Any]]:
    """Aggregate validated source candles into exact requested-timeframe buckets."""
    tf = normalize_timeframe(timeframe)
    if tf not in TIMEFRAME_PLAN:
        raise ValueError(f"Unsupported timeframe: {timeframe}")
    buckets: dict[int, dict[str, Any]] = {}
    for candle in validate_candles(raw):
        start = bucket_start(candle["t"], tf, symbol)
        existing = buckets.get(start)
        if existing is None:
            buckets[start] = {"t": start, "o": candle["o"], "h": candle["h"],
                              "l": candle["l"], "c": candle["c"], "v": candle["v"]}
        else:
            existing["h"] = max(existing["h"], candle["h"])
            existing["l"] = min(existing["l"], candle["l"])
            existing["c"] = candle["c"]  # rows are time-sorted: last close wins
            existing["v"] += candle["v"]
    return [buckets[t] for t in sorted(buckets)]


def parse_yahoo_chart(payload: dict[str, Any]) -> list[dict[str, Any]]:
    result = ((payload.get("chart") or {}).get("result") or [None])[0] or {}
    timestamps = result.get("timestamp") or []
    quote = ((result.get("indicators") or {}).get("quote") or [{}])[0] or {}
    rows: list[dict[str, Any]] = []
    for i, t in enumerate(timestamps):
        def at(key: str) -> Any:
            values = quote.get(key) or []
            return values[i] if i < len(values) else None

        rows.append({"t": t, "o": at("open"), "h": at("high"),
                     "l": at("low"), "c": at("close"), "v": at("volume")})
    return validate_candles(rows)


def _default_fetcher(url: str) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=8) as resp:  # noqa: S310 - fixed host
        return json.loads(resp.read().decode("utf-8"))


class CandleCache:
    """Small TTL cache with stale fallback, keyed by (symbol, timeframe)."""

    def __init__(self, ttl_seconds: float = 30.0) -> None:
        self.ttl = ttl_seconds
        self._entries: dict[tuple[str, str], dict[str, Any]] = {}

    def get_fresh(self, key: tuple[str, str], now: float) -> dict[str, Any] | None:
        entry = self._entries.get(key)
        if entry and now - entry["cached_at"] < self.ttl:
            return entry
        return None

    def get_any(self, key: tuple[str, str]) -> dict[str, Any] | None:
        return self._entries.get(key)

    def put(self, key: tuple[str, str], payload: dict[str, Any], now: float) -> None:
        self._entries[key] = {**payload, "cached_at": now}

    def clear(self) -> None:
        self._entries.clear()


candle_cache = CandleCache()


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=UTC).isoformat().replace("+00:00", "Z")


def get_tv_candles(
    symbol: str = "NIFTY",
    tf: str = "H1",
    *,
    fetcher: Callable[[str], dict[str, Any]] | None = None,
    cache: CandleCache | None = None,
    now: float | None = None,
    limit: int = 260,
) -> dict[str, Any]:
    """Candles for /api/tv-candles. ``fetcher``/``cache``/``now`` are test seams."""
    sym = normalize_symbol(symbol)
    timeframe = normalize_timeframe(tf)
    now = time.time() if now is None else now
    cache = candle_cache if cache is None else cache
    base_meta = {
        "symbol": sym,
        "timeframe": timeframe,
        "interval": timeframe,
        "timezone": str(symbol_timezone(sym)),
        "delayed": True,
        "delay_note": DELAY_NOTE,
    }
    yf_sym = YF_SYM.get(sym)
    if not yf_sym:
        return {
            "ok": False,
            "error": "unsupported_symbol",
            "message": f"Unsupported symbol: {symbol}",
            "symbol": symbol,
            "supportedSymbols": sorted(YF_SYM),
            "live": False,
            "fallback": False,
            "sample": False,
            "dataStatus": "unsupported",
            "candles": [],
            "stale": False,
            "fetched_at": _iso(now),
            **base_meta,
        }
    if timeframe not in TIMEFRAME_PLAN:
        return {"ok": False, "error": f"Unsupported timeframe: {tf}", "candles": [],
                "stale": False, "fetched_at": _iso(now), **base_meta}

    key = (sym, timeframe)
    fresh = cache.get_fresh(key, now)
    if fresh:
        return {k: v for k, v in fresh.items() if k != "cached_at"} | {"cached": True}

    source_interval, rng = TIMEFRAME_PLAN[timeframe]
    url = (
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        f"{urllib.parse.quote(yf_sym)}?interval={source_interval}&range={rng}"
    )
    try:
        payload = (fetcher or _default_fetcher)(url)
        source_candles = parse_yahoo_chart(payload)
        if not source_candles:
            raise ValueError("Source returned no valid candles")
        candles = aggregate_candles(source_candles, timeframe, sym)[-limit:]
        result = {
            "ok": True,
            "source": "yahoo-finance",
            "yahoo_symbol": yf_sym,
            "source_interval": source_interval,
            "candles": candles,
            "stale": False,
            "cached": False,
            "fetched_at": _iso(now),
            **base_meta,
        }
        cache.put(key, result, now)
        return result
    except Exception as exc:  # stale fallback keeps the chart working
        stale = cache.get_any(key)
        if stale:
            return {k: v for k, v in stale.items() if k != "cached_at"} | {
                "source": "yahoo-cache",
                "stale": True,
                "cached": True,
                "error": str(exc),
            }
        return {"ok": False, "error": str(exc), "candles": [], "stale": False,
                "fetched_at": _iso(now), **base_meta}


# --- Quotes (TradingView scanner), same backward-compatible shape ------------

TV_DEFAULT_TICKERS = [
    "FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX_IDC:USDINR", "FX:AUDUSD",
    "FX:USDCAD", "FX:USDCHF", "FX:NZDUSD", "FX:EURGBP", "FX:EURJPY", "FX:GBPJPY",
    "NSE:NIFTY", "NSE:BANKNIFTY", "NSE:CNXFINANCE", "BSE:SENSEX",
    "NSE:RELIANCE", "NSE:TCS", "NSE:HDFCBANK", "NSE:INFY", "NSE:ICICIBANK", "NSE:SBIN",
    "OANDA:XAUUSD", "MCX:CRUDEOIL1!", "OANDA:XAGUSD",
    "BITSTAMP:BTCUSD", "BITSTAMP:ETHUSD", "DJ:DJI", "NASDAQ:NDX",
]

_quote_cache: dict[str, Any] = {"ts": 0.0, "quotes": {}}


def parse_tv_quotes(payload: dict[str, Any]) -> dict[str, Any]:
    quotes: dict[str, Any] = {}
    for row in payload.get("data", []) or []:
        vals = row.get("d") or []
        if len(vals) < 7 or vals[0] is None:
            continue
        quotes[row["s"]] = {
            "close": vals[0], "chp": vals[1], "ch": vals[2],
            "open": vals[3], "high": vals[4], "low": vals[5], "volume": vals[6],
        }
    return quotes


def get_tv_quotes(
    tickers: str = "",
    *,
    poster: Callable[[list[str]], dict[str, Any]] | None = None,
    now: float | None = None,
) -> dict[str, Any]:
    now = time.time() if now is None else now
    if not tickers and _quote_cache["quotes"] and now - _quote_cache["ts"] < 5:
        return {"ok": True, "source": "tradingview", "quotes": _quote_cache["quotes"],
                "stale": False, "cached": True, "fetched_at": _iso(_quote_cache["ts"]),
                "delayed": True, "delay_note": DELAY_NOTE}
    tlist = (
        [s.strip() for s in tickers.split(",") if s.strip()][:40]
        if tickers else TV_DEFAULT_TICKERS
    )

    def _default_poster(ticker_list: list[str]) -> dict[str, Any]:
        body = json.dumps({
            "symbols": {"tickers": ticker_list, "query": {"types": []}},
            "columns": ["close", "change", "change_abs", "open", "high", "low", "volume"],
        }).encode("utf-8")
        req = urllib.request.Request(
            "https://scanner.tradingview.com/global/scan",
            data=body,
            headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0"},
        )
        with urllib.request.urlopen(req, timeout=8) as resp:  # noqa: S310 - fixed host
            return json.loads(resp.read().decode("utf-8"))

    try:
        quotes = parse_tv_quotes((poster or _default_poster)(tlist))
        if not tickers and quotes:
            _quote_cache["quotes"] = quotes
            _quote_cache["ts"] = now
        return {"ok": True, "source": "tradingview", "quotes": quotes,
                "stale": False, "cached": False, "fetched_at": _iso(now),
                "delayed": True, "delay_note": DELAY_NOTE}
    except Exception as exc:
        if _quote_cache["quotes"]:
            return {"ok": True, "source": "tradingview-cache",
                    "quotes": _quote_cache["quotes"], "stale": True, "cached": True,
                    "fetched_at": _iso(_quote_cache["ts"]), "error": str(exc),
                    "delayed": True, "delay_note": DELAY_NOTE}
        return {"ok": False, "error": str(exc), "quotes": {}, "stale": False,
                "fetched_at": _iso(now), "delayed": True, "delay_note": DELAY_NOTE}
