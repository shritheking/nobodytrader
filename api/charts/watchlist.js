import {
  DELAYED_NOTE,
  SAMPLE_NOTE,
  WATCHLIST_SEED,
  cors,
  ensureSeeded,
  kvConfigured,
  readJson,
} from "../_workspace.js";

async function tvQuotes(tickers) {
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
  const quotes = {};
  for (const row of data.data || []) {
    const close = row?.d?.[0];
    if (row?.s && typeof close === "number" && close > 0) quotes[row.s] = close;
  }
  return quotes;
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  let catalog = WATCHLIST_SEED;
  if (kvConfigured()) {
    try {
      await ensureSeeded();
      catalog = await readJson("nt:ws:watchlist", WATCHLIST_SEED);
    } catch {
      catalog = WATCHLIST_SEED;
    }
  }
  const prices = {};
  try {
    const quotes = await tvQuotes(catalog.map((item) => item.tvTicker).filter(Boolean));
    for (const item of catalog) {
      if (item.tvTicker && quotes[item.tvTicker]) prices[item.symbol] = quotes[item.tvTicker];
    }
  } catch {
    /* labeled sample fallback below */
  }
  const watchlist = catalog.map((item) => ({
    ...item,
    samplePrice: item.basePrice,
    basePrice: prices[item.symbol] ?? item.basePrice,
    priceSource: prices[item.symbol] ? "tradingview" : "sample",
    live: false,
  }));
  const anyQuote = watchlist.some((row) => row.priceSource !== "sample");
  return res.status(200).json({
    ok: true,
    source: anyQuote ? "tradingview" : "sample",
    live: false,
    delayed: anyQuote,
    sample: !anyQuote,
    note: anyQuote ? DELAYED_NOTE : SAMPLE_NOTE,
    watchlist,
  });
}
