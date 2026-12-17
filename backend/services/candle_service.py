from typing import Any

from services.live_chart_service import validate_candles


def normalize_candles(candles: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Validate, deduplicate by timestamp and sort ascending.

    Invalid OHLC rows (null/non-positive prices, high/low inconsistent with
    open/close) are dropped instead of reaching the chart. Output shape is
    unchanged: {"time", "open", "high", "low", "close", "volume"}.
    """
    return [
        {
            "time": c["t"],
            "open": c["o"],
            "high": c["h"],
            "low": c["l"],
            "close": c["c"],
            "volume": c["v"],
        }
        for c in validate_candles(candles)
    ]
