// Phase 3 market-data normalization, unsupported symbols, and status flags.

import { createServer } from "node:http";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const realFetch = globalThis.fetch;
let yahooMode = "ok";

function yahooPayload() {
  const now = Math.floor(Date.now() / 1000);
  const timestamp = Array.from({ length: 12 }, (_, i) => now - (12 - i) * 3600);
  return {
    chart: {
      result: [{
        timestamp,
        indicators: { quote: [{
          open: timestamp.map((_, i) => 100 + i),
          high: timestamp.map((_, i) => 102 + i),
          low: timestamp.map((_, i) => 99 + i),
          close: timestamp.map((_, i) => 101 + i),
          volume: timestamp.map(() => 10),
        }] },
      }],
    },
  };
}

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.startsWith("http://127.0.0.1")) return realFetch(url, options);
  if (target.includes("finance.yahoo.com") || target.includes("query1.finance.yahoo.com") || target.includes("query2.finance.yahoo.com")) {
    if (yahooMode === "fail") throw new Error("yahoo down");
    return { ok: true, status: 200, json: async () => yahooPayload() };
  }
  if (target.includes("scanner.tradingview.com")) {
    if (yahooMode === "fail") throw new Error("quotes down");
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: [{ s: "NSE:NIFTY", d: [25000, 0.2, 10, 24900, 25100, 24800, 100] }] }),
    };
  }
  return realFetch(url, options);
};

const { default: market } = await import("../../api/market.js");
const { default: tvCandles } = await import("../../api/tv-candles.js");
const { normalizeSymbol, isSupportedSymbol } = await import("../../api/_symbols.js");

const variations = [
  ["NIFTY 50", "NIFTY"], ["NIFTY50", "NIFTY"], ["nifty 50", "NIFTY"], ["NIFTY", "NIFTY"],
  ["EUR/USD", "EURUSD"], ["EUR USD", "EURUSD"], ["eur/usd", "EURUSD"], ["EURUSD", "EURUSD"],
  ["GBP/USD", "GBPUSD"], ["GBP USD", "GBPUSD"], ["gbp/usd", "GBPUSD"], ["GBPUSD", "GBPUSD"],
  ["USD/INR", "USDINR"], ["USD INR", "USDINR"], ["usd/inr", "USDINR"], ["USDINR", "USDINR"],
  ["XAU/USD", "XAUUSD"], ["XAU USD", "XAUUSD"], ["GOLD", "XAUUSD"], ["XAUUSD", "XAUUSD"],
  [" EUR-USD ", "EURUSD"],
];
for (const [input, expected] of variations) {
  assert(normalizeSymbol(input) === expected, `${input} -> ${normalizeSymbol(input)}`);
  assert(isSupportedSymbol(input), `${input} should be supported`);
}
assert(!isSupportedSymbol("NOTAREAL"), "unknown symbol accepted");

function serve(handler) {
  return createServer((req, res) => {
    const fake = {
      status(code) { this.code = code; return this; },
      setHeader(k, v) { res.setHeader(k, v); },
      json(body) { this.body = body; this.end(); },
      end() {
        res.statusCode = this.code || 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(this.body || {}));
      },
    };
    const url = new URL(req.url, "http://127.0.0.1");
    req.query = Object.fromEntries(url.searchParams.entries());
    handler(req, fake);
  });
}

const marketServer = serve(market);
const candleServer = serve(tvCandles);
await new Promise((resolve) => marketServer.listen(0, resolve));
await new Promise((resolve) => candleServer.listen(0, resolve));

async function get(server, path) {
  const response = await realFetch(`http://127.0.0.1:${server.address().port}${path}`);
  const json = await response.json();
  return { status: response.status, json, cacheControl: response.headers.get("cache-control") || "" };
}

yahooMode = "ok";
for (const [input, expected] of variations) {
  const result = await get(marketServer, `/api/market/candles?symbol=${encodeURIComponent(input)}&timeframe=1h`);
  assert(result.status === 200, `${input} status ${result.status}`);
  assert(result.json.ok === true, `${input} not ok ${JSON.stringify(result.json)}`);
  assert(result.json.symbol === expected, `${input} symbol ${result.json.symbol}`);
  assert(result.json.live === false && result.json.fallback === true, `${input} flags`);
  assert(result.json.dataStatus === "fallback", `${input} dataStatus`);
  assert(result.json.sample === false, `${input} sample`);
  assert(Array.isArray(result.json.candles) && result.json.candles.length > 0, `${input} candles`);
}

const cachedCandles = await get(marketServer, "/api/market/candles?symbol=NIFTY&timeframe=1h");
assert(cachedCandles.cacheControl.includes("s-maxage=15"), `expected s-maxage=15 on candles, got ${cachedCandles.cacheControl}`);

const cachedQuotes = await get(marketServer, "/api/market/quotes?symbols=NIFTY");
assert(cachedQuotes.status === 200 && cachedQuotes.cacheControl.includes("s-maxage=5"), `expected s-maxage=5 on quotes, got ${cachedQuotes.cacheControl}`);

const unsupported = await get(marketServer, "/api/market/candles?symbol=NOTAREAL&timeframe=1h");
assert(unsupported.status === 400, `unsupported status ${unsupported.status}`);
assert(unsupported.cacheControl.includes("no-store"), `expected no-store on unsupported, got ${unsupported.cacheControl}`);
assert(unsupported.json.error === "unsupported_symbol", unsupported.json.error);
assert(unsupported.json.live === false && unsupported.json.fallback === false && unsupported.json.sample === false, "unsupported flags");
assert(unsupported.json.dataStatus === "unsupported", "unsupported dataStatus");
assert(Array.isArray(unsupported.json.candles) && unsupported.json.candles.length === 0, "unsupported candles");

const tvUnsupported = await get(candleServer, "/api/tv-candles?symbol=NOTAREAL&tf=H1");
assert(tvUnsupported.status === 400 && tvUnsupported.json.error === "unsupported_symbol", "tv unsupported");

yahooMode = "fail";
const failed = await get(marketServer, "/api/market/candles?symbol=USDJPY&timeframe=1h");
assert(failed.status === 200, `failure status ${failed.status}`);
assert(failed.cacheControl.includes("no-store"), `expected no-store on fallback sample, got ${failed.cacheControl}`);
assert(failed.json.ok === false && failed.json.live === false && failed.json.sample === true, JSON.stringify(failed.json));
assert(failed.json.dataStatus === "fallback" && failed.json.fallback === true, "failure dataStatus");
assert(Array.isArray(failed.json.candles) && failed.json.candles.length === 0, "failure returned candles");

marketServer.close();
candleServer.close();

const html = await import("node:fs").then((fs) => fs.readFileSync(new URL("../../pipforge_trading_chart_v7.html", import.meta.url), "utf8"));
const symsMatch = html.match(/const SYMS=[\s\S]*?\.map\(a=>\(\{s:a\[0\],d:a\[1\],c:a\[2\],t:a\[3\],x:a\[4\],b:a\[5\],v:a\[6\],dc:a\[7\],ic:a\[8\],col:a\[9\]\}\)\);/);
const canonMatch = html.match(/const canonSym=k=>\{[\s\S]*?\};const SY=k=>\{[\s\S]*?\};/);
assert(symsMatch && canonMatch, "chart symbol resolver missing from HTML");
const chartSymbols = new Function(`${symsMatch[0]}${canonMatch[0]}return {SYMS,canonSym,SY};`)();
for (const [input, expected] of [["GOLD", "XAUUSD"], ["XAU/USD", "XAUUSD"], ["NIFTY 50", "NIFTY"], ["EUR/USD", "EURUSD"], ["GBP/USD", "GBPUSD"], ["USD/INR", "USDINR"]]) {
  assert(chartSymbols.canonSym(input) === expected, `chart alias ${input} -> ${chartSymbols.canonSym(input)}`);
  assert(chartSymbols.SY(input).s === expected, `chart lookup ${input} -> ${chartSymbols.SY(input).s}`);
}
const gold = chartSymbols.SY("GOLD");
assert(gold.s === "XAUUSD" && gold.d === "Gold / U.S. Dollar" && gold.x === "CFD", `GOLD metadata ${JSON.stringify(gold)}`);
assert(chartSymbols.SY("GOLD").s !== "EURUSD", "GOLD fell back to EURUSD");
assert(html.includes('chart:()=>{cs.p=canonSym(cs.p)||cs.p;const Z=SY(cs.p)'), "chart header does not normalize aliases");

function clearUnsupportedCandles(candles, { known, status, res }) {
  let x = candles.slice();
  if (!known || status === 400 || (res && (res.dataStatus === "unsupported" || res.error === "unsupported_symbol"))) x = [];
  return x;
}
assert(html.includes("x=[];liveFeedMode=\"sample\";markChartData({dataStatus:\"unsupported\",error:\"unsupported_symbol\"})"), "unsupported handler does not clear candles");
assert(html.includes("recalc();draw();showToast((res&&res.message)||\"Unsupported symbol\")"), "unsupported handler does not redraw empty chart");
assert(html.includes("let x=known?gen(") && html.includes("):[];"), "unknown symbols still seed sample candles");
const stale = [{ o: 1, h: 2, l: 0.5, c: 1.5, v: 1, t: 1 }, { o: 1.5, h: 2, l: 1, c: 1.8, v: 1, t: 2 }];
assert(clearUnsupportedCandles(stale, { known: false, status: 200, res: { ok: true } }).length === 0, "unknown symbol left stale candles");
assert(clearUnsupportedCandles(stale, { known: true, status: 400, res: { error: "unsupported_symbol", dataStatus: "unsupported" } }).length === 0, "400 left stale candles");
assert(clearUnsupportedCandles(stale, { known: true, status: 200, res: { error: "unsupported_symbol" } }).length === 0, "unsupported_symbol left stale candles");
assert(clearUnsupportedCandles(stale, { known: true, status: 200, res: { ok: true, dataStatus: "fallback" } }).length === 2, "supported fallback cleared candles");

console.log("phase 3 market data tests passed");
