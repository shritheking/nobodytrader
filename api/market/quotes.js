const UI_TO_TV = {
  NIFTY: "NSE:NIFTY", "NIFTY 50": "NSE:NIFTY", BANKNIFTY: "NSE:BANKNIFTY", FINNIFTY: "NSE:CNXFINANCE",
  SENSEX: "BSE:SENSEX", RELIANCE: "NSE:RELIANCE", TCS: "NSE:TCS", HDFCBANK: "NSE:HDFCBANK",
  INFY: "NSE:INFY", ICICIBANK: "NSE:ICICIBANK", SBIN: "NSE:SBIN", USDINR: "FX_IDC:USDINR",
  EURUSD: "FX:EURUSD", GBPUSD: "FX:GBPUSD", USDJPY: "FX:USDJPY", XAUUSD: "OANDA:XAUUSD",
  GOLD: "OANDA:XAUUSD", CRUDEOIL: "MCX:CRUDEOIL1!",
};

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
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
    const quotes = [];
    for (const row of data.data || []) {
      const close = row?.d?.[0];
      const chp = row?.d?.[1];
      const symbol = symbolForTicker[row.s];
      if (!symbol || typeof close !== "number" || close <= 0) continue;
      quotes.push({ n: symbol, v: { lp: close, ltp: close, chp: typeof chp === "number" ? chp : 0 } });
    }
    if (!quotes.length) throw new Error("empty quotes");
    return res.status(200).json({
      ok: true, source: "tradingview", live: false, delayed: true, sample: false, quotes,
    });
  } catch (err) {
    return res.status(200).json({
      ok: false, source: "sample", live: false, delayed: false, sample: true,
      error: String(err?.message || err), quotes: [],
    });
  }
}
