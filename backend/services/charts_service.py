"""Charts-page market data: FYERS when connected, otherwise delayed public
quotes/candles, otherwise a clearly labeled sample fallback.

No order execution. Simulated trades/positions/orders stay educational.
"""

from __future__ import annotations

from typing import Any

from integrations.fyers.token_manager import token_manager
from services.live_chart_service import get_tv_candles, get_tv_quotes, normalize_timeframe
from services.market_data_service import get_candles, get_quotes
from services.workspace_store import get_workspace_store

SAMPLE_NOTE = "SAMPLE DATA — live market data unavailable. Education only, not order execution."
DELAYED_NOTE = (
    "Public-source market data; prices may be delayed by source/exchange. "
    "For education/analysis only, not order execution."
)
FYERS_NOTE = "FYERS market data. Education/analysis only, not order execution."


def _fyers_connected() -> bool:
    status = token_manager.get_public_status()
    return status.get("status") == "connected"


def _watchlist() -> list[dict[str, Any]]:
    return get_workspace_store().list_watchlist()


def _fyers_quote_map(symbols: list[str]) -> dict[str, float]:
    fyers_symbols = [s for s in symbols if s]
    if not fyers_symbols:
        return {}
    res = get_quotes(fyers_symbols)
    if not res.get("ok"):
        return {}
    out: dict[str, float] = {}
    for row in res.get("quotes") or []:
        payload = row.get("v") if isinstance(row, dict) else None
        if not isinstance(payload, dict):
            continue
        name = str(row.get("n") or payload.get("symbol") or "")
        price = payload.get("lp") or payload.get("ltp") or payload.get("close")
        try:
            value = float(price)
        except (TypeError, ValueError):
            continue
        if value > 0:
            out[name] = value
    return out


def charts_watchlist() -> dict[str, Any]:
    items = _watchlist()
    source = "sample"
    live = False
    delayed = False
    note = SAMPLE_NOTE
    prices: dict[str, float] = {}

    if _fyers_connected():
        fyers_keys = [item["symbol"] for item in items if item.get("fyersSymbol")]
        fyers_prices = _fyers_quote_map(fyers_keys)
        for item in items:
            fyers_symbol = item.get("fyersSymbol")
            if fyers_symbol and fyers_symbol in fyers_prices:
                prices[item["symbol"]] = fyers_prices[fyers_symbol]
            elif item["symbol"] in fyers_prices:
                prices[item["symbol"]] = fyers_prices[item["symbol"]]
        if prices:
            source = "fyers"
            live = True
            note = FYERS_NOTE

    missing = [item for item in items if item["symbol"] not in prices]
    if missing:
        tickers = ",".join(item["tvTicker"] for item in missing if item.get("tvTicker"))
        quotes = get_tv_quotes(tickers) if tickers else {"ok": False, "quotes": {}}
        tv_quotes = quotes.get("quotes") or {}
        filled = 0
        for item in missing:
            quote = tv_quotes.get(item.get("tvTicker") or "")
            close = quote.get("close") if isinstance(quote, dict) else None
            try:
                value = float(close)
            except (TypeError, ValueError):
                continue
            if value > 0:
                prices[item["symbol"]] = value
                filled += 1
        if filled and source == "sample":
            source = quotes.get("source") or "tradingview"
            delayed = True
            note = DELAYED_NOTE
        elif filled and source == "fyers":
            delayed = True
            note = FYERS_NOTE + " Some symbols use delayed public quotes."

    watchlist = []
    for item in items:
        price = prices.get(item["symbol"], item["basePrice"])
        labeled_sample = item["symbol"] not in prices
        watchlist.append({
            **item,
            "basePrice": price,
            "samplePrice": item["basePrice"],
            "priceSource": "sample" if labeled_sample else source,
            "live": (not labeled_sample) and live and source == "fyers",
        })

    any_live = any(row["priceSource"] != "sample" for row in watchlist)
    if not any_live:
        source = "sample"
        live = False
        delayed = False
        note = SAMPLE_NOTE

    return {
        "ok": True,
        "source": source,
        "live": live,
        "delayed": delayed,
        "sample": source == "sample",
        "note": note,
        "watchlist": watchlist,
    }


def charts_candles(symbol: str, timeframe: str = "15m", days: int = 30) -> dict[str, Any]:
    if _fyers_connected():
        fyers = get_candles(symbol=symbol, timeframe=timeframe, lookback_days=days)
        if fyers.get("ok") and fyers.get("candles"):
            return {
                "ok": True,
                "source": "fyers",
                "live": True,
                "delayed": False,
                "sample": False,
                "note": FYERS_NOTE,
                "symbol": symbol,
                "timeframe": timeframe,
                "fyers_symbol": fyers.get("fyers_symbol"),
                "candles": fyers["candles"],
            }

    tv = get_tv_candles(symbol=symbol, tf=normalize_timeframe(timeframe))
    raw = tv.get("candles") or []
    if tv.get("ok") and raw:
        candles = [
            {
                "time": int(c.get("t", c.get("time"))),
                "open": float(c.get("o", c.get("open"))),
                "high": float(c.get("h", c.get("high"))),
                "low": float(c.get("l", c.get("low"))),
                "close": float(c.get("c", c.get("close"))),
                "volume": float(c.get("v", c.get("volume") or 0)),
            }
            for c in raw
        ]
        return {
            "ok": True,
            "source": tv.get("source") or "yahoo-finance",
            "live": False,
            "delayed": True,
            "sample": False,
            "stale": bool(tv.get("stale")),
            "note": DELAYED_NOTE,
            "symbol": symbol,
            "timeframe": timeframe,
            "candles": candles,
        }

    return {
        "ok": False,
        "source": "sample",
        "live": False,
        "delayed": False,
        "sample": True,
        "note": SAMPLE_NOTE,
        "symbol": symbol,
        "timeframe": timeframe,
        "error": tv.get("error") or "Live candles unavailable",
        "candles": [],
    }


_UI_TO_TV = {
    "NIFTY": "NSE:NIFTY",
    "NIFTY 50": "NSE:NIFTY",
    "BANKNIFTY": "NSE:BANKNIFTY",
    "FINNIFTY": "NSE:CNXFINANCE",
    "SENSEX": "BSE:SENSEX",
    "RELIANCE": "NSE:RELIANCE",
    "TCS": "NSE:TCS",
    "HDFCBANK": "NSE:HDFCBANK",
    "INFY": "NSE:INFY",
    "ICICIBANK": "NSE:ICICIBANK",
    "SBIN": "NSE:SBIN",
    "USDINR": "FX_IDC:USDINR",
    "USD/INR": "FX_IDC:USDINR",
    "EURUSD": "FX:EURUSD",
    "EUR/USD": "FX:EURUSD",
    "GBPUSD": "FX:GBPUSD",
    "GBP/USD": "FX:GBPUSD",
    "USDJPY": "FX:USDJPY",
    "XAUUSD": "OANDA:XAUUSD",
    "XAU/USD": "OANDA:XAUUSD",
    "GOLD": "OANDA:XAUUSD",
    "CRUDEOIL": "MCX:CRUDEOIL1!",
}


def market_candles_for_chart(symbol: str, timeframe: str = "1h", days: int = 30) -> dict[str, Any]:
    """Candle payload for pipforge_trading_chart_v7.html #chart.

    The live chart reads ``ok`` and ``candles[].open/high/low/close/volume/time``.
    FYERS is used when connected; otherwise delayed public candles are returned.
    If both fail, ``ok`` is false so the chart keeps its local sample series.
    """
    from services.live_chart_service import YF_SYM, normalize_symbol

    canonical = normalize_symbol(symbol)
    if canonical not in YF_SYM:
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
        }
    payload = charts_candles(symbol=canonical, timeframe=timeframe, days=days)
    payload["provider"] = payload.get("source")
    payload["fallback"] = not bool(payload.get("live"))
    payload["dataStatus"] = "live" if payload.get("live") else "fallback"
    if payload.get("sample"):
        payload["dataStatus"] = "fallback"
    return payload


def market_quotes_for_chart(symbols: list[str]) -> dict[str, Any]:
    """Quote payload matching the live chart watchlist reader.

    The HTML reads ``quotes[].n`` and ``quotes[].v.lp`` / ``v.chp``.
    """
    if _fyers_connected():
        fyers = get_quotes(symbols)
        if fyers.get("ok") and fyers.get("quotes"):
            fyers["source"] = "fyers"
            fyers["live"] = True
            fyers["delayed"] = False
            fyers["sample"] = False
            return fyers

    tickers = []
    symbol_for_ticker: dict[str, str] = {}
    for symbol in symbols:
        ticker = _UI_TO_TV.get(symbol) or _UI_TO_TV.get(symbol.replace(" ", ""))
        if ticker:
            tickers.append(ticker)
            symbol_for_ticker[ticker] = symbol
    quotes_res = get_tv_quotes(",".join(tickers)) if tickers else {"ok": False, "quotes": {}}
    tv_quotes = quotes_res.get("quotes") or {}
    rows = []
    for ticker, symbol in symbol_for_ticker.items():
        quote = tv_quotes.get(ticker)
        if not isinstance(quote, dict):
            continue
        close = quote.get("close")
        try:
            last = float(close)
        except (TypeError, ValueError):
            continue
        if last <= 0:
            continue
        change = quote.get("chp")
        try:
            chp = float(change)
        except (TypeError, ValueError):
            chp = 0.0
        rows.append({"n": symbol, "v": {"lp": last, "ltp": last, "chp": chp}})
    if rows:
        return {
            "ok": True,
            "source": quotes_res.get("source") or "tradingview",
            "live": False,
            "fallback": True,
            "delayed": True,
            "sample": False,
            "dataStatus": "fallback",
            "note": DELAYED_NOTE,
            "quotes": rows,
        }
    return {
        "ok": False,
        "source": "sample",
        "live": False,
        "fallback": True,
        "delayed": False,
        "sample": True,
        "dataStatus": "fallback",
        "note": SAMPLE_NOTE,
        "quotes": [],
        "error": quotes_res.get("error") or "Live quotes unavailable",
    }
