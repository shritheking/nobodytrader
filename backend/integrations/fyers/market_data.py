from datetime import datetime, timedelta, timezone
from typing import Any
from integrations.fyers.client import get_fyers_client
from integrations.fyers.symbol_mapping import resolve_fyers_resolution, resolve_fyers_symbol
from integrations.fyers.token_manager import token_manager


def _handle_auth_error(resp: dict[str, Any]) -> None:
    msg = str(resp.get("message", ""))
    if resp.get("code") in (-15, -16, -17) or "token" in msg.lower() or "expired" in msg.lower():
        token_manager.set_status("expired")
    else:
        token_manager.set_status("error")
    token_manager.log_error(msg or "FYERS API error")


def fetch_quotes(symbols: list[str]) -> dict[str, Any]:
    client = get_fyers_client()
    if not client:
        return {"ok": False, "status": "disconnected", "error": "FYERS API not connected."}

    fyers_symbols = [resolve_fyers_symbol(s) for s in symbols]
    try:
        resp = client.quotes({"symbols": ",".join(fyers_symbols)})
        if resp.get("s") == "ok":
            token_manager.set_status("connected")
            return {"ok": True, "provider": "FYERS API v3", "quotes": resp.get("d", [])}
        _handle_auth_error(resp)
        return {"ok": False, "error": resp.get("message", "Failed to fetch quotes"), "raw": resp}
    except Exception as exc:
        token_manager.log_error(f"Quotes error: {exc}")
        return {"ok": False, "error": str(exc)}


def fetch_historical_candles(
    symbol: str,
    timeframe: str = "15m",
    lookback_days: int = 30,
) -> dict[str, Any]:
    client = get_fyers_client()
    if not client:
        return {"ok": False, "status": "disconnected", "error": "FYERS API not connected."}

    fyers_sym = resolve_fyers_symbol(symbol)
    resolution = resolve_fyers_resolution(timeframe)

    # Adjust lookback window to respect FYERS v3 per-resolution range limits
    if resolution in ("1", "3", "5", "15", "30"):
        days = min(lookback_days, 30)
    elif resolution in ("60", "240"):
        days = min(max(lookback_days, 60), 90)
    else:
        days = min(max(lookback_days, 365), 365)

    now = datetime.now(timezone.utc)
    range_to = str(int(now.timestamp()))
    range_from = str(int((now - timedelta(days=days)).timestamp()))

    try:
        resp = client.history(
            {
                "symbol": fyers_sym,
                "resolution": resolution,
                "date_format": "0",
                "range_from": range_from,
                "range_to": range_to,
                "cont_flag": "1",
            }
        )
        if resp.get("s") == "ok":
            token_manager.set_status("connected")
            raw_candles = resp.get("candles", [])
            # FYERS candle format: [epoch, open, high, low, close, volume]
            candles = [
                {
                    "time": int(c[0]),
                    "open": float(c[1]),
                    "high": float(c[2]),
                    "low": float(c[3]),
                    "close": float(c[4]),
                    "volume": float(c[5]) if len(c) > 5 else 0.0,
                }
                for c in raw_candles
            ]
            return {
                "ok": True,
                "provider": "FYERS API v3",
                "symbol": symbol,
                "fyers_symbol": fyers_sym,
                "timeframe": timeframe,
                "candles": candles,
            }
        _handle_auth_error(resp)
        return {"ok": False, "error": resp.get("message", "Failed to fetch candles"), "raw": resp}
    except Exception as exc:
        token_manager.log_error(f"History error: {exc}")
        return {"ok": False, "error": str(exc)}


def fetch_market_depth(symbol: str) -> dict[str, Any]:
    client = get_fyers_client()
    if not client:
        return {"ok": False, "status": "disconnected", "error": "FYERS API not connected."}

    fyers_sym = resolve_fyers_symbol(symbol)
    try:
        resp = client.depth({"symbol": fyers_sym, "ohlcv_flag": "1"})
        if resp.get("s") == "ok":
            return {"ok": True, "provider": "FYERS API v3", "depth": resp.get("d", {})}
        _handle_auth_error(resp)
        return {"ok": False, "error": resp.get("message", "Failed to fetch depth")}
    except Exception as exc:
        token_manager.log_error(f"Depth error: {exc}")
        return {"ok": False, "error": str(exc)}


def fetch_market_status() -> dict[str, Any]:
    client = get_fyers_client()
    if not client:
        return {"ok": False, "status": "disconnected", "error": "FYERS API not connected."}
    try:
        resp = client.market_status()
        if resp.get("s") == "ok":
            return {"ok": True, "provider": "FYERS API v3", "market_status": resp.get("marketStatus", [])}
        _handle_auth_error(resp)
        return {"ok": False, "error": resp.get("message", "Failed to fetch market status")}
    except Exception as exc:
        token_manager.log_error(f"Market status error: {exc}")
        return {"ok": False, "error": str(exc)}
