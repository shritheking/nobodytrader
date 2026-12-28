import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from services.live_chart_service import (  # noqa: E402
    CandleCache,
    aggregate_candles,
    bucket_start,
    get_tv_candles,
    get_tv_quotes,
    normalize_symbol,
    validate_candles,
)

IST = ZoneInfo("Asia/Kolkata")


def _candle(t, o=100.0, h=101.0, l=99.0, c=100.5, v=10.0):
    return {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}


def test_validate_drops_invalid_and_dedupes_sorts():
    raw = [
        _candle(300, h=105.0, c=103.0),
        _candle(60),
        _candle(300, h=105.0, c=104.0),             # duplicate: last wins
        _candle(120, o=None),                       # null open
        _candle(180, h=90.0),                       # high below open/close
        _candle(240, l=200.0),                      # low above open/close
        _candle(360, c=-5.0),                       # non-positive
        {"t": "bad", "o": 1, "h": 1, "l": 1, "c": 1},
    ]
    out = validate_candles(raw)
    assert [c["t"] for c in out] == [60, 300]
    assert out[1]["c"] == 104.0


def test_m3_aggregation_exact_spacing_and_ohlc():
    base = int(datetime(2026, 12, 17, 9, 15, tzinfo=IST).timestamp())
    raw = [_candle(base + i * 60, o=100 + i, h=102 + i, l=99 + i, c=101 + i, v=5)
           for i in range(9)]
    out = aggregate_candles(raw, "M3", "NIFTY")
    assert [c["t"] for c in out] == [base, base + 180, base + 360]
    assert out[0]["o"] == 100 and out[0]["c"] == 103
    assert out[0]["h"] == 104 and out[0]["l"] == 99 and out[0]["v"] == 15


def test_h4_aggregation_from_hourly_exact_spacing():
    base = int(datetime(2026, 12, 17, 0, 0, tzinfo=ZoneInfo("UTC")).timestamp())
    raw = [_candle(base + i * 3600) for i in range(12)]
    out = aggregate_candles(raw, "H4", "EURUSD")
    assert [c["t"] - base for c in out] == [0, 4 * 3600, 8 * 3600]


def test_indian_intraday_buckets_anchor_0915_ist():
    t_1000 = int(datetime(2026, 12, 17, 10, 0, tzinfo=IST).timestamp())
    t_1020 = int(datetime(2026, 12, 17, 10, 20, tzinfo=IST).timestamp())
    assert bucket_start(t_1000, "H1", "NIFTY") == int(
        datetime(2026, 12, 17, 9, 15, tzinfo=IST).timestamp())
    assert bucket_start(t_1020, "H1", "NIFTY") == int(
        datetime(2026, 12, 17, 10, 15, tzinfo=IST).timestamp())


def test_d1_bucket_is_ist_midnight_for_indian_symbols():
    t = int(datetime(2026, 12, 17, 15, 29, tzinfo=IST).timestamp())
    assert bucket_start(t, "D1", "RELIANCE") == int(
        datetime(2026, 12, 17, 0, 0, tzinfo=IST).timestamp())


def test_symbol_mapping_aliases():
    assert normalize_symbol("NIFTY 50") == "NIFTY"
    assert normalize_symbol("EUR/USD") == "EURUSD"
    assert normalize_symbol("xau/usd") == "XAUUSD"
    assert normalize_symbol("USD/INR") == "USDINR"
    assert normalize_symbol("GOLD") == "XAUUSD"


def _yahoo_payload(base, count=9):
    return {"chart": {"result": [{
        "timestamp": [base + i * 60 for i in range(count)],
        "indicators": {"quote": [{
            "open": [100 + i for i in range(count)],
            "high": [102 + i for i in range(count)],
            "low": [99 + i for i in range(count)],
            "close": [101 + i for i in range(count)],
            "volume": [5] * count,
        }]},
    }]}}


def test_get_tv_candles_resamples_and_metadata_and_cache():
    base = int(datetime(2026, 12, 17, 9, 15, tzinfo=IST).timestamp())
    calls = []

    def fetcher(url):
        calls.append(url)
        assert "interval=1m" in url  # M3 must come from 1m, not 2m
        return _yahoo_payload(base)

    cache = CandleCache(ttl_seconds=30)
    res = get_tv_candles("NIFTY 50", "M3", fetcher=fetcher, cache=cache, now=1000.0)
    assert res["ok"] is True and res["source"] == "yahoo-finance"
    assert res["symbol"] == "NIFTY" and res["timeframe"] == "M3"
    assert res["timezone"] == "Asia/Kolkata" and res["stale"] is False
    assert [c["t"] for c in res["candles"]] == [base, base + 180, base + 360]
    assert set(res["candles"][0]) == {"t", "o", "h", "l", "c", "v"}

    again = get_tv_candles("NIFTY", "M3", fetcher=fetcher, cache=cache, now=1010.0)
    assert again["cached"] is True and len(calls) == 1


def test_get_tv_candles_stale_fallback_on_fetch_failure():
    base = int(datetime(2026, 12, 17, 9, 15, tzinfo=IST).timestamp())
    cache = CandleCache(ttl_seconds=30)
    ok = get_tv_candles("NIFTY", "M5", fetcher=lambda url: _yahoo_payload(base, 15),
                        cache=cache, now=1000.0)
    assert ok["ok"] is True

    def boom(url):
        raise RuntimeError("network down")

    stale = get_tv_candles("NIFTY", "M5", fetcher=boom, cache=cache, now=2000.0)
    assert stale["ok"] is True and stale["stale"] is True
    assert stale["source"] == "yahoo-cache" and stale["candles"] == ok["candles"]


def test_get_tv_candles_unknown_symbol_and_timeframe():
    res = get_tv_candles("NOTREAL", "H1", fetcher=lambda url: {}, cache=CandleCache())
    assert res["ok"] is False and res["candles"] == []
    res = get_tv_candles("NIFTY", "M7", fetcher=lambda url: {}, cache=CandleCache())
    assert res["ok"] is False and "timeframe" in res["error"].lower()


def test_get_tv_quotes_parse_and_metadata():
    def poster(tickers):
        return {"data": [{"s": "NSE:NIFTY", "d": [25660.25, 0.5, 120.0, 25540.0,
                                                    25700.0, 25500.0, 12345]}]}

    res = get_tv_quotes("NSE:NIFTY", poster=poster, now=1000.0)
    assert res["ok"] is True and res["stale"] is False
    assert res["quotes"]["NSE:NIFTY"]["close"] == 25660.25
    assert res["quotes"]["NSE:NIFTY"]["chp"] == 0.5
