// Live quote backend (TradingView scanner, public data, no credentials).
// Quotes are validated (positive close, day high/low envelope), deduped by
// ticker, and returned with fetch time (UTC + IST), stale flag and delay note.
// Response keeps the original { ok, source, quotes: { TICKER: {...} } } shape.

import { isSupportedSymbol, toTicker, unsupportedPayload } from "./_symbols.js";
import { allowedOriginFor } from "./_workspace.js";

const DEFAULT_TICKERS = [
  "FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX_IDC:USDINR", "FX:AUDUSD",
  "FX:USDCAD", "FX:USDCHF", "FX:NZDUSD", "FX:EURGBP", "FX:EURJPY", "FX:GBPJPY",
  "NSE:NIFTY", "NSE:BANKNIFTY", "NSE:CNXFINANCE", "BSE:SENSEX",
  "NSE:RELIANCE", "NSE:TCS", "NSE:HDFCBANK", "NSE:INFY", "NSE:ICICIBANK", "NSE:SBIN",
  "OANDA:XAUUSD", "MCX:CRUDEOIL1!", "OANDA:XAGUSD",
  "BITSTAMP:BTCUSD", "BITSTAMP:ETHUSD", "DJ:DJI", "NASDAQ:NDX",
];

const DELAY_NOTE =
  "Public source data; may be delayed by source/exchange. Education only, not order execution.";

let cache = null; // { at, quotes } for the default ticker set

function formatIst(date) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true,
  }).format(date) + " IST";
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pos = (v) => { const n = num(v); return n !== null && n > 0 ? n : null; };

export default async function handler(req, res) {
  res.setHeader("Vary", "Origin");
  const origin = allowedOriginFor(req);
  if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Cache-Control", "s-maxage=5, stale-while-revalidate=10");
  const raw = typeof req.query?.tickers === "string" ? req.query.tickers : "";
  const requested = raw
    ? raw.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 40)
    : [];
  if (requested.some((symbol) => !isSupportedSymbol(symbol))) {
    const bad = requested.find((symbol) => !isSupportedSymbol(symbol));
    return res.status(400).json(unsupportedPayload(bad));
  }
  const tickers = raw
    ? requested.map((symbol) => toTicker(symbol)).filter(Boolean).slice(0, 40)
    : DEFAULT_TICKERS;
  const isDefault = !raw;
  if (isDefault && cache && Date.now() - cache.at < 5000) {
    const fetchedAt = new Date(cache.at);
    return res.status(200).json({
      ok: true, source: "tradingview", stale: false,
      live: false, fallback: true, sample: false, dataStatus: "fallback",
      fetched_at: fetchedAt.toISOString(), fetched_at_ist: formatIst(fetchedAt),
      delay_note: DELAY_NOTE, quotes: cache.quotes,
    });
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
    const d = await r.json();
    const quotes = {};
    for (const row of d.data || []) {
      const [closeRaw, chp, ch, openRaw, highRaw, lowRaw, volumeRaw] = row.d || [];
      const close = pos(closeRaw);
      if (!row.s || close === null) continue;
      const open = pos(openRaw);
      let high = pos(highRaw);
      let low = pos(lowRaw);
      if (high !== null) high = Math.max(high, close, open ?? close);
      if (low !== null) low = Math.min(low, close, open ?? close);
      if (high !== null && low !== null && high < low) { high = null; low = null; }
      const volume = num(volumeRaw);
      quotes[row.s] = {
        close, chp: num(chp), ch: num(ch), open, high, low,
        volume: volume !== null && volume >= 0 ? volume : null,
      };
    }
    if (Object.keys(quotes).length === 0) throw new Error("empty response");
    const fetchedAt = new Date();
    if (isDefault) cache = { at: fetchedAt.getTime(), quotes };
    return res.status(200).json({
      ok: true, source: "tradingview", stale: false,
      live: false, fallback: true, sample: false, dataStatus: "fallback",
      fetched_at: fetchedAt.toISOString(), fetched_at_ist: formatIst(fetchedAt),
      delay_note: DELAY_NOTE, quotes,
    });
  } catch (err) {
    if (isDefault && cache) {
      const fetchedAt = new Date(cache.at);
      return res.status(200).json({
        ok: true, source: "tradingview-cache", stale: true,
        live: false, fallback: true, sample: false, dataStatus: "fallback",
        fetched_at: fetchedAt.toISOString(), fetched_at_ist: formatIst(fetchedAt),
        delay_note: DELAY_NOTE, quotes: cache.quotes,
      });
    }
    return res.status(200).json({
      ok: false, source: "tradingview", stale: false, delay_note: DELAY_NOTE,
      live: false, fallback: true, sample: true, dataStatus: "fallback",
      error: `TradingView quotes could not be reached (${String(err?.message || err)}).`,
      quotes: {},
    });
  }
}
