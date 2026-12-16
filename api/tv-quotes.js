const DEFAULT_TICKERS = [
  "FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX_IDC:USDINR", "FX:AUDUSD",
  "FX:USDCAD", "FX:USDCHF", "FX:NZDUSD", "FX:EURGBP", "FX:EURJPY", "FX:GBPJPY",
  "NSE:NIFTY", "NSE:BANKNIFTY", "NSE:CNXFINANCE", "BSE:SENSEX",
  "NSE:RELIANCE", "NSE:TCS", "NSE:HDFCBANK", "NSE:INFY", "NSE:ICICIBANK", "NSE:SBIN",
  "OANDA:XAUUSD", "MCX:CRUDEOIL1!", "OANDA:XAGUSD",
  "BITSTAMP:BTCUSD", "BITSTAMP:ETHUSD", "DJ:DJI", "NASDAQ:NDX",
];

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "s-maxage=5, stale-while-revalidate=10");
  try {
    const raw = typeof req.query?.tickers === "string" ? req.query.tickers : "";
    const tickers = raw
      ? raw.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 40)
      : DEFAULT_TICKERS;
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
      const [close, chp, ch, open, high, low, volume] = row.d || [];
      if (close != null) {
        quotes[row.s] = { close, chp, ch, open, high, low, volume };
      }
    }
    return res.status(200).json({ ok: true, source: "tradingview", quotes });
  } catch (err) {
    return res.status(200).json({ ok: false, error: String(err), quotes: {} });
  }
}
