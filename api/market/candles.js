import tvCandles from "../tv-candles.js";

const TF_MAP = {
  "1m": "M1", "3m": "M3", "5m": "M5", "15m": "M15", "30m": "M30", "45m": "M45",
  "1h": "H1", "2h": "H2", "4h": "H4", "8h": "H8", "12h": "H12",
  "1D": "D1", "1W": "W1", "1M": "MN1",
};

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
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
