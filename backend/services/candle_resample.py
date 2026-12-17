"""Live candle correctness: validation + exact timeframe resampling.

Shared by the /api/tv-candles endpoint in backend/main.py and mirrored by
api/tv-candles.js (Vercel) and the Muse app backend. Rules:

- Every requested timeframe is resampled from finer source candles into
  exact buckets (M3 from 1m, M45 from 15m, H2/H4/H8/H12 from 1h, W1/MN1
  from 1d) instead of serving a neighbouring interval under the wrong label.
- Indian session symbols anchor intraday buckets to the session open in
  Asia/Kolkata (NSE/BSE 09:15, currency 09:00); 24h markets anchor to UTC.
  Daily/weekly/monthly buckets start at exchange-timezone midnight
  (Monday for weekly, 1st for monthly).
- Rows are validated (finite positive OHLC, high/low envelope), sorted and
  deduped; Yahoo's synthetic trailing flat "current price" point is removed
  and the real last candle is flagged complete/incomplete.
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

IST = "Asia/Kolkata"
_NSE = {"tz": IST, "open_min": 9 * 60 + 15, "close_min": 15 * 60 + 30, "proxy": False, "merge": True}
_FX24 = {"tz": "UTC", "open_min": 0, "close_min": None, "proxy": False, "merge": True}
_PROXY24 = {"tz": "UTC", "open_min": 0, "close_min": None, "proxy": True, "merge": False}

# symbol -> {yf: Yahoo symbol, tv: TradingView ticker, **bucket config}
SYMBOLS = {
    "EURUSD": {"yf": "EURUSD=X", "tv": "FX:EURUSD", **_FX24},
    "GBPUSD": {"yf": "GBPUSD=X", "tv": "FX:GBPUSD", **_FX24},
    "USDJPY": {"yf": "JPY=X", "tv": "FX:USDJPY", **_FX24},
    "USDINR": {"yf": "INR=X", "tv": "FX_IDC:USDINR", "tz": IST,
               "open_min": 9 * 60, "close_min": 17 * 60, "proxy": False, "merge": True},
    "AUDUSD": {"yf": "AUDUSD=X", "tv": "FX:AUDUSD", **_FX24},
    "USDCAD": {"yf": "CAD=X", "tv": "FX:USDCAD", **_FX24},
    "USDCHF": {"yf": "CHF=X", "tv": "FX:USDCHF", **_FX24},
    "NZDUSD": {"yf": "NZDUSD=X", "tv": "FX:NZDUSD", **_FX24},
    "EURGBP": {"yf": "EURGBP=X", "tv": "FX:EURGBP", **_FX24},
    "EURJPY": {"yf": "EURJPY=X", "tv": "FX:EURJPY", **_FX24},
    "GBPJPY": {"yf": "GBPJPY=X", "tv": "FX:GBPJPY", **_FX24},
    "NIFTY": {"yf": "^NSEI", "tv": "NSE:NIFTY", **_NSE},
    "BANKNIFTY": {"yf": "^NSEBANK", "tv": "NSE:BANKNIFTY", **_NSE},
    "FINNIFTY": {"yf": "NIFTY_FIN_SERVICE.NS", "tv": "NSE:CNXFINANCE", **_NSE},
    "SENSEX": {"yf": "^BSESN", "tv": "BSE:SENSEX", **_NSE},
    "RELIANCE": {"yf": "RELIANCE.NS", "tv": "NSE:RELIANCE", **_NSE},
    "TCS": {"yf": "TCS.NS", "tv": "NSE:TCS", **_NSE},
    "HDFCBANK": {"yf": "HDFCBANK.NS", "tv": "NSE:HDFCBANK", **_NSE},
    "INFY": {"yf": "INFY.NS", "tv": "NSE:INFY", **_NSE},
    "ICICIBANK": {"yf": "ICICIBANK.NS", "tv": "NSE:ICICIBANK", **_NSE},
    "SBIN": {"yf": "SBIN.NS", "tv": "NSE:SBIN", **_NSE},
    # Spot/MCX quote vs COMEX/NYMEX futures candles: proxy, never merged.
    "XAUUSD": {"yf": "GC=F", "tv": "OANDA:XAUUSD", **_PROXY24},
    "CRUDEOIL": {"yf": "CL=F", "tv": "MCX:CRUDEOIL1!", **_PROXY24},
    "XAGUSD": {"yf": "SI=F", "tv": "OANDA:XAGUSD", **_PROXY24},
    "BTCUSD": {"yf": "BTC-USD", "tv": "BITSTAMP:BTCUSD", **_PROXY24},
    "ETHUSD": {"yf": "ETH-USD", "tv": "BITSTAMP:ETHUSD", **_PROXY24},
    "US30": {"yf": "^DJI", "tv": "DJ:DJI", **_PROXY24},
    "NAS100": {"yf": "^NDX", "tv": "NASDAQ:NDX", **_PROXY24},
}

TIMEFRAMES = {
    "M1": {"seconds": 60, "kind": "intraday", "src": "1m", "src_seconds": 60, "range": "5d"},
    "M3": {"seconds": 180, "kind": "intraday", "src": "1m", "src_seconds": 60, "range": "5d"},
    "M5": {"seconds": 300, "kind": "intraday", "src": "5m", "src_seconds": 300, "range": "1mo"},
    "M15": {"seconds": 900, "kind": "intraday", "src": "15m", "src_seconds": 900, "range": "1mo"},
    "M30": {"seconds": 1800, "kind": "intraday", "src": "30m", "src_seconds": 1800, "range": "1mo"},
    "M45": {"seconds": 2700, "kind": "intraday", "src": "15m", "src_seconds": 900, "range": "1mo"},
    "H1": {"seconds": 3600, "kind": "intraday", "src": "1h", "src_seconds": 3600, "range": "3mo"},
    "H2": {"seconds": 7200, "kind": "intraday", "src": "1h", "src_seconds": 3600, "range": "6mo"},
    "H4": {"seconds": 14400, "kind": "intraday", "src": "1h", "src_seconds": 3600, "range": "6mo"},
    "H8": {"seconds": 28800, "kind": "intraday", "src": "1h", "src_seconds": 3600, "range": "1y"},
    "H12": {"seconds": 43200, "kind": "intraday", "src": "1h", "src_seconds": 3600, "range": "1y"},
    "D1": {"seconds": None, "kind": "daily", "src": "1d", "src_seconds": 86400, "range": "2y"},
    "W1": {"seconds": None, "kind": "weekly", "src": "1d", "src_seconds": 86400, "range": "5y"},
    "MN1": {"seconds": None, "kind": "monthly", "src": "1d", "src_seconds": 86400, "range": "10y"},
}

DELAY_NOTE = (
    "Public source data; may be delayed by source/exchange. "
    "Education only, not order execution."
)


def _wall_epoch(tz_name, year, month, day, hour=0, minute=0):
    dt = datetime(year, month, day, hour, minute, tzinfo=ZoneInfo(tz_name))
    return int(dt.timestamp())


def bucket_start(t_sec, cfg, tf):
    local = datetime.fromtimestamp(t_sec, tz=ZoneInfo(cfg["tz"]))
    if tf["kind"] == "daily":
        return _wall_epoch(cfg["tz"], local.year, local.month, local.day)
    if tf["kind"] == "monthly":
        return _wall_epoch(cfg["tz"], local.year, local.month, 1)
    if tf["kind"] == "weekly":
        monday = local.date() - timedelta(days=local.weekday())
        return _wall_epoch(cfg["tz"], monday.year, monday.month, monday.day)
    anchor = _wall_epoch(
        cfg["tz"], local.year, local.month, local.day,
        cfg["open_min"] // 60, cfg["open_min"] % 60,
    )
    return anchor + ((t_sec - anchor) // tf["seconds"]) * tf["seconds"]


def bucket_end(start_sec, cfg, tf):
    local = datetime.fromtimestamp(start_sec, tz=ZoneInfo(cfg["tz"]))
    if tf["kind"] == "daily":
        if cfg["close_min"] is not None:
            return _wall_epoch(cfg["tz"], local.year, local.month, local.day,
                               cfg["close_min"] // 60, cfg["close_min"] % 60)
        nxt = local.date() + timedelta(days=1)
        return _wall_epoch(cfg["tz"], nxt.year, nxt.month, nxt.day)
    if tf["kind"] == "weekly":
        nxt = local.date() + timedelta(days=7)
        return _wall_epoch(cfg["tz"], nxt.year, nxt.month, nxt.day)
    if tf["kind"] == "monthly":
        year, month = (local.year + 1, 1) if local.month == 12 else (local.year, local.month + 1)
        return _wall_epoch(cfg["tz"], year, month, 1)
    end = start_sec + tf["seconds"]
    if cfg["close_min"] is not None:
        close = _wall_epoch(cfg["tz"], local.year, local.month, local.day,
                            cfg["close_min"] // 60, cfg["close_min"] % 60)
        if close > start_sec:
            end = min(end, close)
    return end


def clean_and_resample(raw, cfg, tf, regular_market_price=None, now_sec=None):
    """raw: iterable of {t,o,h,l,c,v} dicts. Returns [{t,o,h,l,c,v,complete}]."""
    if now_sec is None:
        now_sec = int(datetime.now(timezone.utc).timestamp())
    valid = []
    for c in raw:
        t, o, h, l, close = c.get("t"), c.get("o"), c.get("h"), c.get("l"), c.get("c")
        if None in (t, o, h, l, close):
            continue
        if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (t, o, h, l, close)):
            continue
        if t <= 0 or o <= 0 or h <= 0 or l <= 0 or close <= 0:
            continue
        if t > now_sec + tf["src_seconds"]:
            continue
        hi_need, lo_need = max(o, close), min(o, close)
        if h < hi_need:
            if hi_need - h <= hi_need * 0.0001:
                h = hi_need
            else:
                continue
        if l > lo_need:
            if l - lo_need <= lo_need * 0.0001:
                l = lo_need
            else:
                continue
        if h < l:
            continue
        v = c.get("v")
        valid.append({
            "t": int(t), "o": o, "h": h, "l": l, "c": close,
            "v": v if isinstance(v, (int, float)) and math.isfinite(v) and v > 0 else 0,
        })
    valid.sort(key=lambda c: c["t"])
    deduped = []
    for c in valid:
        if deduped and deduped[-1]["t"] == c["t"]:
            deduped[-1] = c
        else:
            deduped.append(c)

    # Drop Yahoo's synthetic trailing flat point (not a real candle).
    if tf["kind"] == "intraday" and len(deduped) >= 2:
        last, prev = deduped[-1], deduped[-2]
        if last["o"] == last["h"] == last["l"] == last["c"]:
            matches = regular_market_price is None or abs(
                last["c"] - regular_market_price
            ) <= max(1e-9, regular_market_price * 1e-9)
            off_grid = bucket_start(last["t"], cfg, tf) != last["t"]
            local = datetime.fromtimestamp(last["t"], tz=ZoneInfo(cfg["tz"]))
            at_or_after_close = (
                cfg["close_min"] is not None
                and local.hour * 60 + local.minute >= cfg["close_min"]
            )
            crowds_prev = last["t"] - prev["t"] < tf["src_seconds"]
            if matches and (off_grid or at_or_after_close or crowds_prev):
                deduped.pop()

    buckets = {}
    for c in deduped:
        start = bucket_start(c["t"], cfg, tf)
        b = buckets.get(start)
        if b is None:
            buckets[start] = {"t": start, "o": c["o"], "h": c["h"], "l": c["l"],
                              "c": c["c"], "v": c["v"], "complete": False}
        else:
            b["h"] = max(b["h"], c["h"])
            b["l"] = min(b["l"], c["l"])
            b["c"] = c["c"]
            b["v"] += c["v"]
    out = [buckets[k] for k in sorted(buckets)]
    for c in out:
        c["complete"] = bucket_end(c["t"], cfg, tf) <= now_sec
    return out[-260:]


def format_ist(epoch_sec):
    dt = datetime.fromtimestamp(epoch_sec, tz=ZoneInfo(IST))
    return dt.strftime("%d %b %Y, %I:%M:%S %p IST")
