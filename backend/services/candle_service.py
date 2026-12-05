from typing import Any


def normalize_candles(candles: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deduplicate by timestamp and sort ascending for TradingView Lightweight Charts."""
    by_time: dict[int, dict[str, Any]] = {}
    for c in candles:
        t = int(c["time"])
        by_time[t] = {
            "time": t,
            "open": float(c["open"]),
            "high": float(c["high"]),
            "low": float(c["low"]),
            "close": float(c["close"]),
            "volume": float(c.get("volume", 0.0)),
        }
    return [by_time[t] for t in sorted(by_time.keys())]
