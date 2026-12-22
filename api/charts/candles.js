import tvCandles from "../tv-candles.js";
import { DELAYED_NOTE, SAMPLE_NOTE, cors } from "../_workspace.js";

const TF_MAP = {
  "1m": "M1", "3m": "M3", "5m": "M5", "15m": "M15", "30m": "M30",
  "1h": "H1", "4h": "H4", "1D": "D1", "1W": "W1", "1M": "MN1",
};

export default async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  const symbol = String(req.query?.symbol || "");
  const timeframe = String(req.query?.timeframe || "15m");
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
      stale: Boolean(payload.stale),
      note: DELAYED_NOTE,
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
    note: SAMPLE_NOTE,
    symbol,
    timeframe,
    error: payload.error || "Live candles unavailable",
    candles: [],
  });
}
