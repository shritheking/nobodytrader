// Shared market-symbol normalization for Vercel chart endpoints.
// Files starting with _ are not serverless routes.

export const SUPPORTED_SYMBOLS = [
  "EURUSD", "GBPUSD", "USDJPY", "USDINR", "AUDUSD", "USDCAD", "USDCHF", "NZDUSD",
  "EURGBP", "EURJPY", "GBPJPY", "NIFTY", "BANKNIFTY", "FINNIFTY", "SENSEX",
  "RELIANCE", "TCS", "HDFCBANK", "INFY", "ICICIBANK", "SBIN", "XAUUSD",
  "CRUDEOIL", "XAGUSD", "BTCUSD", "ETHUSD", "US30", "NAS100",
];

const ALIASES = {
  NIFTY: "NIFTY",
  NIFTY50: "NIFTY",
  NIFTYBANK: "BANKNIFTY",
  CNXFINANCE: "FINNIFTY",
  EURUSD: "EURUSD",
  GBPUSD: "GBPUSD",
  USDINR: "USDINR",
  XAUUSD: "XAUUSD",
  GOLD: "XAUUSD",
  GOLDUSD: "XAUUSD",
  SILVER: "XAGUSD",
  WTI: "CRUDEOIL",
  DJI: "US30",
  NDX: "NAS100",
  NASDAQ100: "NAS100",
};

const TICKER_TO_SYMBOL = {
  "FX:EURUSD": "EURUSD",
  "FX:GBPUSD": "GBPUSD",
  "FX:USDJPY": "USDJPY",
  "FX_IDC:USDINR": "USDINR",
  "NSE:NIFTY": "NIFTY",
  "NSE:NIFTY50-INDEX": "NIFTY",
  "NSE:BANKNIFTY": "BANKNIFTY",
  "NSE:CNXFINANCE": "FINNIFTY",
  "BSE:SENSEX": "SENSEX",
  "OANDA:XAUUSD": "XAUUSD",
  "MCX:GOLD-FUT": "XAUUSD",
};

export function normalizeSymbol(symbol) {
  const trimmed = String(symbol || "").trim();
  if (!trimmed) return "";
  const upper = trimmed.toUpperCase();
  if (TICKER_TO_SYMBOL[upper]) return TICKER_TO_SYMBOL[upper];
  const raw = upper.replace(/[^A-Z0-9]/g, "");
  return ALIASES[raw] || raw;
}

export const SYMBOL_TO_TICKER = {
  EURUSD: "FX:EURUSD", GBPUSD: "FX:GBPUSD", USDJPY: "FX:USDJPY", USDINR: "FX_IDC:USDINR",
  AUDUSD: "FX:AUDUSD", USDCAD: "FX:USDCAD", USDCHF: "FX:USDCHF", NZDUSD: "FX:NZDUSD",
  EURGBP: "FX:EURGBP", EURJPY: "FX:EURJPY", GBPJPY: "FX:GBPJPY",
  NIFTY: "NSE:NIFTY", BANKNIFTY: "NSE:BANKNIFTY", FINNIFTY: "NSE:CNXFINANCE", SENSEX: "BSE:SENSEX",
  RELIANCE: "NSE:RELIANCE", TCS: "NSE:TCS", HDFCBANK: "NSE:HDFCBANK", INFY: "NSE:INFY",
  ICICIBANK: "NSE:ICICIBANK", SBIN: "NSE:SBIN", XAUUSD: "OANDA:XAUUSD",
  CRUDEOIL: "MCX:CRUDEOIL1!", XAGUSD: "OANDA:XAGUSD", BTCUSD: "BITSTAMP:BTCUSD",
  ETHUSD: "BITSTAMP:ETHUSD", US30: "DJ:DJI", NAS100: "NASDAQ:NDX",
};

export function isSupportedSymbol(symbol) {
  const raw = String(symbol || "").trim().toUpperCase();
  if (raw.includes(":")) return Object.values(SYMBOL_TO_TICKER).includes(raw) || Boolean(TICKER_TO_SYMBOL[raw]);
  return SUPPORTED_SYMBOLS.includes(normalizeSymbol(symbol));
}

export function toTicker(symbol) {
  const raw = String(symbol || "").trim();
  if (raw.includes(":")) return raw.toUpperCase();
  return SYMBOL_TO_TICKER[normalizeSymbol(raw)] || "";
}

export function unsupportedPayload(symbol) {
  return {
    ok: false,
    error: "unsupported_symbol",
    message: `Unsupported symbol: ${String(symbol || "").trim() || "(empty)"}`,
    symbol: String(symbol || "").trim(),
    supportedSymbols: SUPPORTED_SYMBOLS,
    live: false,
    fallback: false,
    sample: false,
    dataStatus: "unsupported",
    candles: [],
    quotes: [],
  };
}

export function statusFields({ live = false, fallback = false, sample = false, source = "" } = {}) {
  const dataStatus = live ? "live" : "fallback";
  return { live, fallback, sample, dataStatus, source };
}
