// Combined Vercel function for the live HTML chart endpoints.
// Hobby deployments are limited to 12 serverless functions, so candles and
// quotes share this handler. vercel.json rewrites /api/market/candles and
// /api/market/quotes here.

import tvCandles from "./tv-candles.js";

const TF_MAP = {
  "1m": "M1", "3m": "M3", "5m": "M5", "15m": "M15", "30m": "M30", "45m": "M45",
  "1h": "H1", "2h": "H2", "4h": "H4", "8h": "H8", "12h": "H12",
  "1D": "D1", "1W": "W1", "1M": "MN1",
};

const UI_TO_TV = {
  NIFTY: "NSE:NIFTY", "NIFTY 50": "NSE:NIFTY", BANKNIFTY: "NSE:BANKNIFTY", FINNIFTY: "NSE:CNXFINANCE",
  SENSEX: "BSE:SENSEX", RELIANCE: "NSE:RELIANCE", TCS: "NSE:TCS", HDFCBANK: "NSE:HDFCBANK",
  INFY: "NSE:INFY", ICICIBANK: "NSE:ICICIBANK", SBIN: "NSE:SBIN", USDINR: "FX_IDC:USDINR",
  EURUSD: "FX:EURUSD", GBPUSD: "FX:GBPUSD", USDJPY: "FX:USDJPY", XAUUSD: "OANDA:XAUUSD",
  GOLD: "OANDA:XAUUSD", CRUDEOIL: "MCX:CRUDEOIL1!",
};

function kindOf(req) {
  const explicit = String(req.query?.kind || "").toLowerCase();
  if (explicit) return explicit;
  const url = String(req.url || "");
  if (url.includes("/quotes")) return "quotes";
  return "candles";
}

async function candles(req, res) {
  const symbol = String(req.query?.symbol || "");
  const timeframe = String(req.query?.timeframe || "1h");
  const fakeRes = {
    statusCode: 200,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
  await tvCandles({ query: { symbol, tf: TF_MAP[timeframe] || timeframe } }, fakeRes);
  const payload = fakeRes.payload || {};
  const raw = payload.candles || [];
  if (payload.ok && raw.length) {
    return res.status(200).json({
      ok: true,
      source: payload.source || "yahoo-finance",
      live: false,
      delayed: true,
      sample: false,
      symbol,
      timeframe,
      candles: raw.map((c) => ({
        time: c.t ?? c.time,
        open: c.o ?? c.open,
        high: c.h ?? c.high,
        low: c.l ?? c.low,
        close: c.c ?? c.close,
        volume: c.v ?? c.volume ?? 0,
      })),
    });
  }
  return res.status(200).json({
    ok: false,
    source: "sample",
    live: false,
    delayed: false,
    sample: true,
    symbol,
    timeframe,
    error: payload.error || "Live candles unavailable",
    candles: [],
  });
}

async function quotes(req, res) {
  const symbols = String(req.query?.symbols || "").split(",").map((s) => s.trim()).filter(Boolean);
  const tickers = [];
  const symbolForTicker = {};
  for (const symbol of symbols) {
    const ticker = UI_TO_TV[symbol] || UI_TO_TV[symbol.replace(/\s+/g, "")];
    if (ticker) {
      tickers.push(ticker);
      symbolForTicker[ticker] = symbol;
    }
  }
  if (!tickers.length) {
    return res.status(200).json({ ok: false, source: "sample", sample: true, quotes: [] });
  }
  try {
    const r = await fetch("https://scanner.tradingview.com/global/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
      body: JSON.stringify({
        symbols: { tickers, query: { types: [] } },
        columns: ["close", "change", "change_abs", "open", "high", "low", "volume"],
      }),
    });
    if (!r.ok) throw new Error(`TradingView HTTP ${r.status}`);
    const data = await r.json();
    const rows = [];
    for (const row of data.data || []) {
      const close = row?.d?.[0];
      const chp = row?.d?.[1];
      const symbol = symbolForTicker[row.s];
      if (!symbol || typeof close !== "number" || close <= 0) continue;
      rows.push({ n: symbol, v: { lp: close, ltp: close, chp: typeof chp === "number" ? chp : 0 } });
    }
    if (!rows.length) throw new Error("empty quotes");
    return res.status(200).json({
      ok: true, source: "tradingview", live: false, delayed: true, sample: false, quotes: rows,
    });
  } catch (err) {
    return res.status(200).json({
      ok: false, source: "sample", live: false, delayed: false, sample: true,
      error: String(err?.message || err), quotes: [],
    });
  }
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (kindOf(req) === "quotes") return quotes(req, res);
  return candles(req, res);
}
