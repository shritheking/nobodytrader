// Live candle backend (public data, no broker credentials).
//
// Correctness rules:
// - Every requested timeframe is resampled from finer source candles into
//   exact buckets (M3 from 1m, M45 from 15m, H2/H4/H8/H12 from 1h, W1/MN1
//   from 1d) instead of serving a neighbouring interval under the wrong label.
// - Indian session symbols anchor intraday buckets to the session open in
//   Asia/Kolkata (NSE/BSE 09:15, currency 09:00); 24h markets anchor to UTC.
//   Daily/weekly/monthly buckets start at exchange-timezone midnight.
// - Rows are validated (finite positive OHLC, high/low envelope), sorted and
//   deduped; Yahoo's synthetic trailing flat "current price" point is removed
//   and the real last candle is flagged complete/incomplete.
// - The fresh TradingView quote is merged into the still-forming last candle
//   only for the same instrument (never for proxy candles).
// Response keeps the original { ok, source, candles: [{t,o,h,l,c,v}] } shape;
// extra fields are additive.

import { normalizeSymbol, unsupportedPayload } from "./_symbols.js";
import { allowedOriginFor } from "./_workspace.js";

const IST = "Asia/Kolkata";
const NSE = { tz: IST, openMin: 9 * 60 + 15, closeMin: 15 * 60 + 30, proxy: false, merge: true };
const FX24 = { tz: "UTC", openMin: 0, closeMin: null, proxy: false, merge: true };
const PROXY24 = { tz: "UTC", openMin: 0, closeMin: null, proxy: true, merge: false };

// symbol -> { yf: Yahoo symbol, tv: TradingView ticker, ...bucket config }
const SYMBOLS = {
  EURUSD: { yf: "EURUSD=X", tv: "FX:EURUSD", ...FX24 },
  GBPUSD: { yf: "GBPUSD=X", tv: "FX:GBPUSD", ...FX24 },
  USDJPY: { yf: "JPY=X", tv: "FX:USDJPY", ...FX24 },
  USDINR: { yf: "INR=X", tv: "FX_IDC:USDINR", tz: IST, openMin: 9 * 60, closeMin: 17 * 60, proxy: false, merge: true },
  AUDUSD: { yf: "AUDUSD=X", tv: "FX:AUDUSD", ...FX24 },
  USDCAD: { yf: "CAD=X", tv: "FX:USDCAD", ...FX24 },
  USDCHF: { yf: "CHF=X", tv: "FX:USDCHF", ...FX24 },
  NZDUSD: { yf: "NZDUSD=X", tv: "FX:NZDUSD", ...FX24 },
  EURGBP: { yf: "EURGBP=X", tv: "FX:EURGBP", ...FX24 },
  EURJPY: { yf: "EURJPY=X", tv: "FX:EURJPY", ...FX24 },
  GBPJPY: { yf: "GBPJPY=X", tv: "FX:GBPJPY", ...FX24 },
  NIFTY: { yf: "^NSEI", tv: "NSE:NIFTY", ...NSE },
  BANKNIFTY: { yf: "^NSEBANK", tv: "NSE:BANKNIFTY", ...NSE },
  FINNIFTY: { yf: "NIFTY_FIN_SERVICE.NS", tv: "NSE:CNXFINANCE", ...NSE },
  SENSEX: { yf: "^BSESN", tv: "BSE:SENSEX", ...NSE },
  RELIANCE: { yf: "RELIANCE.NS", tv: "NSE:RELIANCE", ...NSE },
  TCS: { yf: "TCS.NS", tv: "NSE:TCS", ...NSE },
  HDFCBANK: { yf: "HDFCBANK.NS", tv: "NSE:HDFCBANK", ...NSE },
  INFY: { yf: "INFY.NS", tv: "NSE:INFY", ...NSE },
  ICICIBANK: { yf: "ICICIBANK.NS", tv: "NSE:ICICIBANK", ...NSE },
  SBIN: { yf: "SBIN.NS", tv: "NSE:SBIN", ...NSE },
  // Spot/MCX quote vs COMEX/NYMEX futures candles: proxy, never merged.
  XAUUSD: { yf: "GC=F", tv: "OANDA:XAUUSD", ...PROXY24 },
  CRUDEOIL: { yf: "CL=F", tv: "MCX:CRUDEOIL1!", ...PROXY24 },
  XAGUSD: { yf: "SI=F", tv: "OANDA:XAGUSD", ...PROXY24 },
  BTCUSD: { yf: "BTC-USD", tv: "BITSTAMP:BTCUSD", ...PROXY24 },
  ETHUSD: { yf: "ETH-USD", tv: "BITSTAMP:ETHUSD", ...PROXY24 },
  US30: { yf: "^DJI", tv: "DJ:DJI", ...PROXY24 },
  NAS100: { yf: "^NDX", tv: "NASDAQ:NDX", ...PROXY24 },
};

const TIMEFRAMES = {
  M1: { seconds: 60, kind: "intraday", src: "1m", srcSeconds: 60, range: "5d" },
  M3: { seconds: 180, kind: "intraday", src: "1m", srcSeconds: 60, range: "5d" },
  M5: { seconds: 300, kind: "intraday", src: "5m", srcSeconds: 300, range: "1mo" },
  M15: { seconds: 900, kind: "intraday", src: "15m", srcSeconds: 900, range: "1mo" },
  M30: { seconds: 1800, kind: "intraday", src: "30m", srcSeconds: 1800, range: "1mo" },
  M45: { seconds: 2700, kind: "intraday", src: "15m", srcSeconds: 900, range: "1mo" },
  H1: { seconds: 3600, kind: "intraday", src: "1h", srcSeconds: 3600, range: "3mo" },
  H2: { seconds: 7200, kind: "intraday", src: "1h", srcSeconds: 3600, range: "6mo" },
  H4: { seconds: 14400, kind: "intraday", src: "1h", srcSeconds: 3600, range: "6mo" },
  H8: { seconds: 28800, kind: "intraday", src: "1h", srcSeconds: 3600, range: "1y" },
  H12: { seconds: 43200, kind: "intraday", src: "1h", srcSeconds: 3600, range: "1y" },
  D1: { seconds: null, kind: "daily", src: "1d", srcSeconds: 86400, range: "2y" },
  W1: { seconds: null, kind: "weekly", src: "1d", srcSeconds: 86400, range: "5y" },
  MN1: { seconds: null, kind: "monthly", src: "1d", srcSeconds: 86400, range: "10y" },
};

const DELAY_NOTE =
  "Public source data; may be delayed by source/exchange. Education only, not order execution.";

/* --- timezone helpers --- */
const WEEKDAYS = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

function tzParts(tz, epochSec) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23", weekday: "short",
  }).formatToParts(new Date(epochSec * 1000));
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    y: Number(get("year")), mo: Number(get("month")), d: Number(get("day")),
    h: Number(get("hour")) % 24, mi: Number(get("minute")), s: Number(get("second")),
    weekday: WEEKDAYS[get("weekday")] ?? 0,
  };
}

function wallToEpochSec(tz, y, mo, d, h = 0, mi = 0) {
  let guess = Date.UTC(y, mo - 1, d, h, mi) / 1000;
  for (let i = 0; i < 3; i++) {
    const p = tzParts(tz, guess);
    const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) / 1000;
    const target = Date.UTC(y, mo - 1, d, h, mi) / 1000;
    const next = guess + (target - asUtc);
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

function bucketStartSec(tSec, cfg, tf) {
  const p = tzParts(cfg.tz, tSec);
  if (tf.kind === "daily") return wallToEpochSec(cfg.tz, p.y, p.mo, p.d);
  if (tf.kind === "monthly") return wallToEpochSec(cfg.tz, p.y, p.mo, 1);
  if (tf.kind === "weekly") {
    const monday = new Date(Date.UTC(p.y, p.mo - 1, p.d - p.weekday));
    return wallToEpochSec(cfg.tz, monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate());
  }
  const anchor = wallToEpochSec(cfg.tz, p.y, p.mo, p.d,
    Math.floor(cfg.openMin / 60), cfg.openMin % 60);
  return anchor + Math.floor((tSec - anchor) / tf.seconds) * tf.seconds;
}

function bucketEndSec(startSec, cfg, tf) {
  const p = tzParts(cfg.tz, startSec);
  if (tf.kind === "daily") {
    if (cfg.closeMin !== null) {
      return wallToEpochSec(cfg.tz, p.y, p.mo, p.d,
        Math.floor(cfg.closeMin / 60), cfg.closeMin % 60);
    }
    const next = new Date(Date.UTC(p.y, p.mo - 1, p.d + 1));
    return wallToEpochSec(cfg.tz, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  }
  if (tf.kind === "weekly") {
    const next = new Date(Date.UTC(p.y, p.mo - 1, p.d + 7));
    return wallToEpochSec(cfg.tz, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  }
  if (tf.kind === "monthly") {
    return wallToEpochSec(cfg.tz, p.mo === 12 ? p.y + 1 : p.y, p.mo === 12 ? 1 : p.mo + 1, 1);
  }
  let end = startSec + tf.seconds;
  if (cfg.closeMin !== null) {
    const close = wallToEpochSec(cfg.tz, p.y, p.mo, p.d,
      Math.floor(cfg.closeMin / 60), cfg.closeMin % 60);
    if (close > startSec) end = Math.min(end, close);
  }
  return end;
}

function cleanAndResample(raw, cfg, tf, regularMarketPrice, nowSec) {
  const valid = [];
  for (const c of raw) {
    if (![c.t, c.o, c.h, c.l, c.c].every((v) => Number.isFinite(v))) continue;
    if (c.t <= 0 || c.o <= 0 || c.h <= 0 || c.l <= 0 || c.c <= 0) continue;
    if (c.t > nowSec + tf.srcSeconds) continue;
    let { h, l } = c;
    const hiNeed = Math.max(c.o, c.c);
    const loNeed = Math.min(c.o, c.c);
    if (h < hiNeed) { if (hiNeed - h <= hiNeed * 0.0001) h = hiNeed; else continue; }
    if (l > loNeed) { if (l - loNeed <= loNeed * 0.0001) l = loNeed; else continue; }
    if (h < l) continue;
    valid.push({ ...c, h, l, v: Number.isFinite(c.v) && c.v > 0 ? c.v : 0 });
  }
  valid.sort((a, b) => a.t - b.t);
  const deduped = [];
  for (const c of valid) {
    if (deduped.length > 0 && deduped[deduped.length - 1].t === c.t) deduped[deduped.length - 1] = c;
    else deduped.push(c);
  }
  // Drop Yahoo's synthetic trailing flat point (not a real candle).
  if (tf.kind === "intraday" && deduped.length >= 2) {
    const last = deduped[deduped.length - 1];
    const prev = deduped[deduped.length - 2];
    if (last.o === last.h && last.h === last.l && last.l === last.c) {
      const matches = regularMarketPrice == null
        || Math.abs(last.c - regularMarketPrice) <= Math.max(1e-9, regularMarketPrice * 1e-9);
      const offGrid = bucketStartSec(last.t, cfg, tf) !== last.t;
      const p = tzParts(cfg.tz, last.t);
      const atOrAfterClose = cfg.closeMin !== null && p.h * 60 + p.mi >= cfg.closeMin;
      const crowdsPrev = last.t - prev.t < tf.srcSeconds;
      if (matches && (offGrid || atOrAfterClose || crowdsPrev)) deduped.pop();
    }
  }
  const buckets = new Map();
  for (const c of deduped) {
    const start = bucketStartSec(c.t, cfg, tf);
    const b = buckets.get(start);
    if (!b) buckets.set(start, { t: start, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v, complete: false });
    else { b.h = Math.max(b.h, c.h); b.l = Math.min(b.l, c.l); b.c = c.c; b.v += c.v; }
  }
  const out = [...buckets.values()].sort((a, b) => a.t - b.t);
  for (const c of out) c.complete = bucketEndSec(c.t, cfg, tf) <= nowSec;
  return out.slice(-260);
}

const cache = new Map(); // key -> { at, payload }

async function fetchCandles(sym, cfg, tf) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(cfg.yf)}?interval=${tf.src}&range=${tf.range}&includePrePost=false`;
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) throw new Error(`Yahoo HTTP ${r.status}`);
  const d = await r.json();
  const result = d?.chart?.result?.[0];
  const ts = result?.timestamp || [];
  const q = result?.indicators?.quote?.[0] || {};
  const raw = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i], v = q.volume?.[i];
    if (o != null && h != null && l != null && c != null) {
      raw.push({ t: ts[i], o, h, l, c, v: v ?? 0 });
    }
  }
  const candles = cleanAndResample(
    raw, cfg, tf, result?.meta?.regularMarketPrice ?? null,
    Math.floor(Date.now() / 1000),
  );
  if (candles.length === 0) throw new Error("empty response");
  return candles;
}

async function fetchLiveQuoteClose(cfg) {
  try {
    const r = await fetch("https://scanner.tradingview.com/global/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
      body: JSON.stringify({
        symbols: { tickers: [cfg.tv], query: { types: [] } },
        columns: ["close"],
      }),
    });
    if (!r.ok) return null;
    const d = await r.json();
    const row = (d.data || []).find((x) => x.s === cfg.tv);
    const close = row?.d?.[0];
    return typeof close === "number" && close > 0 ? close : null;
  } catch {
    return null;
  }
}

function formatIst(date) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: IST, day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true,
  }).format(date) + " IST";
}

export default async function handler(req, res) {
  res.setHeader("Vary", "Origin");
  const origin = allowedOriginFor(req);
  if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
  const requested = String(req.query?.symbol || "NIFTY");
  const sym = normalizeSymbol(requested);
  const tfName = String(req.query?.tf || "H1").toUpperCase();
  const cfg = SYMBOLS[sym];
  const tf = TIMEFRAMES[tfName];
  if (!cfg) {
    return res.status(400).json(unsupportedPayload(requested));
  }
  if (!tf) {
    return res.status(200).json({
      ok: false, source: "yahoo-finance", symbol: sym, timeframe: tfName,
      live: false, fallback: true, sample: false, dataStatus: "fallback",
      error: `No live candle source is mapped for ${sym} ${tfName}.`, candles: [],
    });
  }
  const meta = {
    symbol: sym, timeframe: tfName, interval_seconds: tf.seconds,
    timezone: cfg.tz, source_symbol: cfg.yf, proxy_candles: cfg.proxy,
    delay_note: DELAY_NOTE,
  };
  const key = `${sym}:${tfName}`;
  const hit = cache.get(key);
  try {
    let candles;
    let fetchedAt;
    let stale = false;
    if (hit && Date.now() - hit.at < 30000) {
      candles = hit.payload; fetchedAt = new Date(hit.at);
    } else {
      try {
        candles = await fetchCandles(sym, cfg, tf);
        fetchedAt = new Date();
        cache.set(key, { at: fetchedAt.getTime(), payload: candles });
      } catch (err) {
        if (!hit) throw err;
        candles = hit.payload; fetchedAt = new Date(hit.at); stale = true;
      }
    }
    // Merge the fresh live quote into the still-forming last candle only.
    let quoteMerged = false;
    const last = candles[candles.length - 1];
    const nowSec = Math.floor(Date.now() / 1000);
    if (!stale && cfg.merge && last && !last.complete
      && nowSec >= last.t && nowSec < bucketEndSec(last.t, cfg, tf)) {
      const close = await fetchLiveQuoteClose(cfg);
      if (close !== null && Math.abs(close / last.c - 1) < 0.05) {
        candles = [...candles.slice(0, -1), {
          ...last, c: close, h: Math.max(last.h, close), l: Math.min(last.l, close),
        }];
        quoteMerged = true;
      }
    }
    return res.status(200).json({
      ok: true, source: "yahoo-finance", stale, ...meta,
      live: false, fallback: true, sample: false, dataStatus: "fallback",
      fetched_at: fetchedAt.toISOString(), fetched_at_ist: formatIst(fetchedAt),
      last_candle_complete: candles[candles.length - 1]?.complete ?? null,
      quote_merged: quoteMerged, candles,
    });
  } catch (err) {
    return res.status(200).json({
      ok: false, source: "yahoo-finance", stale: false, ...meta,
      live: false, fallback: true, sample: true, dataStatus: "fallback",
      error: `Yahoo Finance candles could not be reached (${String(err?.message || err)}).`,
      candles: [],
    });
  }
}
