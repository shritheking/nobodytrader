const YF_SYM = {
  EURUSD: "EURUSD=X", GBPUSD: "GBPUSD=X", USDJPY: "JPY=X", USDINR: "INR=X",
  AUDUSD: "AUDUSD=X", USDCAD: "CAD=X", USDCHF: "CHF=X", NZDUSD: "NZDUSD=X",
  EURGBP: "EURGBP=X", EURJPY: "EURJPY=X", GBPJPY: "GBPJPY=X",
  NIFTY: "^NSEI", BANKNIFTY: "^NSEBANK", FINNIFTY: "NIFTY_FIN_SERVICE.NS", SENSEX: "^BSESN",
  RELIANCE: "RELIANCE.NS", TCS: "TCS.NS", HDFCBANK: "HDFCBANK.NS", INFY: "INFY.NS",
  ICICIBANK: "ICICIBANK.NS", SBIN: "SBIN.NS",
  XAUUSD: "GC=F", CRUDEOIL: "CL=F", XAGUSD: "SI=F",
  BTCUSD: "BTC-USD", ETHUSD: "ETH-USD", US30: "^DJI", NAS100: "^NDX",
};

const YF_TF = {
  M1: ["1m", "5d"], M3: ["2m", "5d"], M5: ["5m", "5d"], M15: ["15m", "1mo"],
  M30: ["30m", "1mo"], M45: ["30m", "1mo"], H1: ["1h", "1mo"], H2: ["1h", "3mo"],
  H4: ["1h", "3mo"], H8: ["1d", "1y"], H12: ["1d", "1y"],
  D1: ["1d", "1y"], W1: ["1wk", "5y"], MN1: ["1mo", "10y"],
};

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
  try {
    const sym = String(req.query?.symbol || "NIFTY").toUpperCase();
    const tf = String(req.query?.tf || "H1").toUpperCase();
    const yfSym = YF_SYM[sym];
    if (!yfSym) return res.status(200).json({ ok: false, candles: [] });
    const [interval, range] = YF_TF[tf] || ["1h", "1mo"];
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yfSym)}?interval=${interval}&range=${range}`;
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (!r.ok) throw new Error(`Yahoo HTTP ${r.status}`);
    const d = await r.json();
    const result = d?.chart?.result?.[0];
    const ts = result?.timestamp || [];
    const q = result?.indicators?.quote?.[0] || {};
    const candles = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i], v = q.volume?.[i];
      if (o != null && h != null && l != null && c != null) {
        candles.push({ t: ts[i], o, h, l, c, v: v || 1 });
      }
    }
    return res.status(200).json({ ok: true, source: "yahoo-finance", candles: candles.slice(-260) });
  } catch (err) {
    return res.status(200).json({ ok: false, error: String(err), candles: [] });
  }
}
