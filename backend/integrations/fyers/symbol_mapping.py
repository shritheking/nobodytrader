from dataclasses import dataclass


@dataclass(frozen=True)
class FyersSymbolInfo:
    symbol: str
    fyers_symbol: str
    name: str
    exchange: str
    category: str
    precision: int
    supported: bool = True


SUPPORTED_SYMBOLS: list[FyersSymbolInfo] = [
    # Indices
    FyersSymbolInfo("NIFTY 50", "NSE:NIFTY50-INDEX", "NSE NIFTY 50 Index", "NSE", "Indices", 2),
    FyersSymbolInfo("BANKNIFTY", "NSE:NIFTYBANK-INDEX", "NSE Bank NIFTY Index", "NSE", "Indices", 2),
    FyersSymbolInfo("FINNIFTY", "NSE:FINNIFTY-INDEX", "NSE FinNIFTY Index", "NSE", "Indices", 2),
    FyersSymbolInfo("SENSEX", "BSE:SENSEX-INDEX", "BSE SENSEX Index", "BSE", "Indices", 2),
    # NSE Stocks
    FyersSymbolInfo("RELIANCE", "NSE:RELIANCE-EQ", "Reliance Industries Ltd", "NSE", "NSE Stocks", 2),
    FyersSymbolInfo("TCS", "NSE:TCS-EQ", "Tata Consultancy Services", "NSE", "NSE Stocks", 2),
    FyersSymbolInfo("HDFCBANK", "NSE:HDFCBANK-EQ", "HDFC Bank Ltd", "NSE", "NSE Stocks", 2),
    FyersSymbolInfo("INFY", "NSE:INFY-EQ", "Infosys Ltd", "NSE", "NSE Stocks", 2),
    FyersSymbolInfo("ICICIBANK", "NSE:ICICIBANK-EQ", "ICICI Bank Ltd", "NSE", "NSE Stocks", 2),
    FyersSymbolInfo("SBIN", "NSE:SBIN-EQ", "State Bank of India", "NSE", "NSE Stocks", 2),
    # BSE Stocks
    FyersSymbolInfo("BSE:RELIANCE", "BSE:RELIANCE-A", "Reliance Industries (BSE)", "BSE", "BSE Stocks", 2),
    FyersSymbolInfo("BSE:TCS", "BSE:TCS-A", "TCS (BSE)", "BSE", "BSE Stocks", 2),
    # Supported Currency (NSE CDS)
    FyersSymbolInfo("USD/INR", "NSE:USDINR-CD", "US Dollar / Indian Rupee (NSE CDS)", "NSE", "Currency", 4),
    # Supported Commodities (MCX)
    FyersSymbolInfo("GOLD", "MCX:GOLD-FUT", "MCX Gold Futures", "MCX", "Commodities", 2),
    FyersSymbolInfo("CRUDEOIL", "MCX:CRUDEOIL-FUT", "MCX Crude Oil Futures", "MCX", "Commodities", 2),
]

SYMBOL_BY_KEY = {s.symbol: s for s in SUPPORTED_SYMBOLS}
SYMBOL_BY_FYERS = {s.fyers_symbol: s for s in SUPPORTED_SYMBOLS}

TIMEFRAME_TO_FYERS_RESOLUTION: dict[str, str] = {
    "1m": "1",
    "3m": "3",
    "5m": "5",
    "15m": "15",
    "30m": "30",
    "1h": "60",
    "4h": "240",
    "1D": "D",
    "1W": "W",
    "1M": "M",
}


def resolve_fyers_symbol(symbol: str) -> str:
    """Resolve platform display symbol or raw FYERS symbol to FYERS v3 format."""
    cleaned = symbol.strip()
    if cleaned in SYMBOL_BY_KEY:
        return SYMBOL_BY_KEY[cleaned].fyers_symbol
    if ":" in cleaned:
        return cleaned
    return f"NSE:{cleaned.upper()}-EQ"


def resolve_fyers_resolution(timeframe: str) -> str:
    return TIMEFRAME_TO_FYERS_RESOLUTION.get(timeframe, "15")
