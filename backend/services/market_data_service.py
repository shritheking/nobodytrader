from dataclasses import asdict
from typing import Any
from integrations.fyers.market_data import (
    fetch_historical_candles,
    fetch_market_depth,
    fetch_market_status,
    fetch_quotes,
)
from integrations.fyers.symbol_mapping import SUPPORTED_SYMBOLS
from services.candle_service import normalize_candles


def list_supported_symbols() -> list[dict[str, Any]]:
    return [asdict(s) for s in SUPPORTED_SYMBOLS]


def get_quotes(symbols: list[str]) -> dict[str, Any]:
    return fetch_quotes(symbols)


def get_candles(symbol: str, timeframe: str, lookback_days: int = 30) -> dict[str, Any]:
    res = fetch_historical_candles(symbol=symbol, timeframe=timeframe, lookback_days=lookback_days)
    if res.get("ok") and "candles" in res:
        res["candles"] = normalize_candles(res["candles"])
    return res


def get_depth(symbol: str) -> dict[str, Any]:
    return fetch_market_depth(symbol)


def get_status() -> dict[str, Any]:
    return fetch_market_status()
