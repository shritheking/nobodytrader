import type { Time } from 'lightweight-charts';

export type Timeframe = '1m' | '3m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1D' | '1W' | '1M';

export const ALL_TIMEFRAMES: Timeframe[] = [
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '1D',
  '1W',
  '1M',
];

export interface SymbolSpec {
  symbol: string;
  fyersSymbol?: string;
  name: string;
  market: 'Indices' | 'NSE Stocks' | 'BSE Stocks' | 'Currency' | 'Commodities' | 'Forex' | 'Crypto';
  tradingViewSymbol: string;
  quoteTicker: string;
  basePrice: number;
  volatility: number;
  precision: number;
  spread: string;
  pipSize: number;
  session: string;
}

export const WATCHLIST_SYMBOLS: SymbolSpec[] = [
  {
    symbol: 'NIFTY 50',
    tradingViewSymbol: 'NSE:NIFTY',
    quoteTicker: 'NSE:NIFTY',
    fyersSymbol: 'NSE:NIFTY50-INDEX',
    name: 'NSE NIFTY 50 Index',
    market: 'Indices',
    basePrice: 24310.0,
    volatility: 42.0,
    precision: 2,
    spread: 'NSE Index',
    pipSize: 1.0,
    session: 'NSE 09:15–15:30 IST',
  },
  {
    symbol: 'BANKNIFTY',
    tradingViewSymbol: 'NSE:BANKNIFTY',
    quoteTicker: 'NSE:BANKNIFTY',
    fyersSymbol: 'NSE:NIFTYBANK-INDEX',
    name: 'NSE Bank NIFTY Index',
    market: 'Indices',
    basePrice: 52180.0,
    volatility: 115.0,
    precision: 2,
    spread: 'NSE Index',
    pipSize: 1.0,
    session: 'NSE 09:15–15:30 IST',
  },
  {
    symbol: 'FINNIFTY',
    tradingViewSymbol: 'NSE:CNXFINANCE',
    quoteTicker: 'NSE:CNXFINANCE',
    fyersSymbol: 'NSE:FINNIFTY-INDEX',
    name: 'NSE FinNIFTY Index',
    market: 'Indices',
    basePrice: 23640.0,
    volatility: 38.0,
    precision: 2,
    spread: 'NSE Index',
    pipSize: 1.0,
    session: 'NSE 09:15–15:30 IST',
  },
  {
    symbol: 'SENSEX',
    tradingViewSymbol: 'BSE:SENSEX',
    quoteTicker: 'BSE:SENSEX',
    fyersSymbol: 'BSE:SENSEX-INDEX',
    name: 'BSE SENSEX Index',
    market: 'Indices',
    basePrice: 80120.0,
    volatility: 140.0,
    precision: 2,
    spread: 'BSE Index',
    pipSize: 1.0,
    session: 'BSE 09:15–15:30 IST',
  },
  {
    symbol: 'RELIANCE',
    tradingViewSymbol: 'NSE:RELIANCE',
    quoteTicker: 'NSE:RELIANCE',
    fyersSymbol: 'NSE:RELIANCE-EQ',
    name: 'Reliance Industries Ltd',
    market: 'NSE Stocks',
    basePrice: 1295.4,
    volatility: 8.5,
    precision: 2,
    spread: 'NSE EQ',
    pipSize: 0.05,
    session: 'NSE 09:15–15:30 IST',
  },
  {
    symbol: 'TCS',
    tradingViewSymbol: 'NSE:TCS',
    quoteTicker: 'NSE:TCS',
    fyersSymbol: 'NSE:TCS-EQ',
    name: 'Tata Consultancy Services',
    market: 'NSE Stocks',
    basePrice: 4185.0,
    volatility: 22.0,
    precision: 2,
    spread: 'NSE EQ',
    pipSize: 0.05,
    session: 'NSE 09:15–15:30 IST',
  },
  {
    symbol: 'HDFCBANK',
    tradingViewSymbol: 'NSE:HDFCBANK',
    quoteTicker: 'NSE:HDFCBANK',
    fyersSymbol: 'NSE:HDFCBANK-EQ',
    name: 'HDFC Bank Ltd',
    market: 'NSE Stocks',
    basePrice: 1742.5,
    volatility: 9.0,
    precision: 2,
    spread: 'NSE EQ',
    pipSize: 0.05,
    session: 'NSE 09:15–15:30 IST',
  },
  {
    symbol: 'USD/INR',
    tradingViewSymbol: 'FX_IDC:USDINR',
    quoteTicker: 'FX_IDC:USDINR',
    fyersSymbol: 'NSE:USDINR-CD',
    name: 'US Dollar / Indian Rupee',
    market: 'Currency',
    basePrice: 84.425,
    volatility: 0.06,
    precision: 4,
    spread: 'NSE CDS',
    pipSize: 0.0025,
    session: '09:00–17:00 IST',
  },
  {
    symbol: 'GOLD',
    tradingViewSymbol: 'MCX:GOLD1!',
    quoteTicker: 'OANDA:XAUUSD',
    fyersSymbol: 'MCX:GOLD-FUT',
    name: 'MCX Gold Futures',
    market: 'Commodities',
    basePrice: 76850.0,
    volatility: 190.0,
    precision: 2,
    spread: 'MCX',
    pipSize: 1.0,
    session: '09:00–23:30 IST',
  },
  {
    symbol: 'CRUDEOIL',
    tradingViewSymbol: 'MCX:CRUDEOIL1!',
    quoteTicker: 'MCX:CRUDEOIL1!',
    fyersSymbol: 'MCX:CRUDEOIL-FUT',
    name: 'MCX Crude Oil Futures',
    market: 'Commodities',
    basePrice: 5890.0,
    volatility: 32.0,
    precision: 2,
    spread: 'MCX',
    pipSize: 1.0,
    session: '09:00–23:30 IST',
  },
  {
    symbol: 'EUR/USD',
    tradingViewSymbol: 'FX:EURUSD',
    quoteTicker: 'FX:EURUSD',
    name: 'Euro / US Dollar',
    market: 'Forex',
    basePrice: 1.0842,
    volatility: 0.0014,
    precision: 5,
    spread: '0.2 pips',
    pipSize: 0.0001,
    session: 'London / NY',
  },
  {
    symbol: 'GBP/USD',
    tradingViewSymbol: 'FX:GBPUSD',
    quoteTicker: 'FX:GBPUSD',
    name: 'British Pound / US Dollar',
    market: 'Forex',
    basePrice: 1.2665,
    volatility: 0.0018,
    precision: 5,
    spread: '0.4 pips',
    pipSize: 0.0001,
    session: 'London / NY',
  },
  {
    symbol: 'XAU/USD',
    tradingViewSymbol: 'OANDA:XAUUSD',
    quoteTicker: 'OANDA:XAUUSD',
    name: 'Gold / US Dollar',
    market: 'Forex',
    basePrice: 2654.2,
    volatility: 4.8,
    precision: 2,
    spread: '1.8 pips',
    pipSize: 0.1,
    session: 'NY / London',
  },
  {
    symbol: 'USD/JPY',
    tradingViewSymbol: 'FX:USDJPY',
    quoteTicker: 'FX:USDJPY',
    name: 'US Dollar / Japanese Yen',
    market: 'Forex',
    basePrice: 154.2,
    volatility: 0.18,
    precision: 3,
    spread: '0.3 pips',
    pipSize: 0.01,
    session: 'Tokyo / London / NY',
  },
  {
    symbol: 'BTC/USD',
    tradingViewSymbol: 'BITSTAMP:BTCUSD',
    quoteTicker: 'BITSTAMP:BTCUSD',
    name: 'Bitcoin / US Dollar',
    market: 'Crypto',
    basePrice: 97000.0,
    volatility: 650.0,
    precision: 2,
    spread: 'Bitstamp',
    pipSize: 1.0,
    session: '24x7',
  },
];

export interface CandlePoint {
  time: Time;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const TF_SECONDS: Record<Timeframe, number> = {
  '1m': 60,
  '3m': 180,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1D': 86400,
  '1W': 604800,
  '1M': 2592000,
};

const TF_SCALE: Record<Timeframe, number> = {
  '1m': 0.3,
  '3m': 0.45,
  '5m': 0.6,
  '15m': 1.0,
  '30m': 1.35,
  '1h': 1.7,
  '4h': 2.8,
  '1D': 4.5,
  '1W': 8.0,
  '1M': 14.0,
};

export function getSampleCandles(symbol: string, tf: Timeframe, count = 140): CandlePoint[] {
  const spec = WATCHLIST_SYMBOLS.find((s) => s.symbol === symbol) ?? WATCHLIST_SYMBOLS[0];
  const step = TF_SECONDS[tf];
  const scale = TF_SCALE[tf];
  const volUnit = spec.volatility * scale;

  let seed = 0;
  for (const ch of `${symbol}:${tf}`) seed = (seed * 31 + ch.charCodeAt(0)) % 100000;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const endTs = Math.floor(Date.UTC(2026, 11, 3, 4, 0, 0) / 1000);
  const startTs = endTs - count * step;

  let price = spec.basePrice;
  const bars: CandlePoint[] = [];

  for (let i = 0; i < count; i++) {
    const t = (startTs + i * step) as Time;
    const wave = Math.sin(i * 0.14) * volUnit * 0.45 + (rand() - 0.48) * volUnit * 1.4;
    const open = Number(price.toFixed(spec.precision));
    const close = Number((open + wave).toFixed(spec.precision));
    const wickUp = rand() * volUnit * 0.85;
    const wickDn = rand() * volUnit * 0.85;
    const high = Number((Math.max(open, close) + wickUp).toFixed(spec.precision));
    const low = Number((Math.min(open, close) - wickDn).toFixed(spec.precision));
    const volume = Math.round(450 + rand() * 1850 + Math.abs(wave / volUnit) * 900);

    bars.push({ time: t, open, high, low, close, volume });
    price = close;
  }

  return bars;
}

export function computeEMA(bars: CandlePoint[], period: number) {
  const k = 2 / (period + 1);
  let ema = bars[0]?.close ?? 0;
  return bars.map((b, idx) => {
    ema = idx === 0 ? b.close : b.close * k + ema * (1 - k);
    return { time: b.time, value: Number(ema.toFixed(5)) };
  });
}

export function computeRSI(bars: CandlePoint[], period = 14) {
  const result: { time: Time; value: number }[] = [];
  if (bars.length <= period) return result;

  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;

  for (let i = period + 1; i < bars.length; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
    const rsi = 100 - 100 / (1 + rs);
    result.push({ time: bars[i].time, value: Number(rsi.toFixed(2)) });
  }
  return result;
}

export function computeMACD(bars: CandlePoint[]) {
  const ema12 = computeEMA(bars, 12);
  const ema26 = computeEMA(bars, 26);
  const macdLine = bars.map((b, i) => ({
    time: b.time,
    value: Number((ema12[i].value - ema26[i].value).toFixed(5)),
  }));

  const k = 2 / (9 + 1);
  let sig = macdLine[0]?.value ?? 0;
  const signalLine = macdLine.map((m, i) => {
    sig = i === 0 ? m.value : m.value * k + sig * (1 - k);
    return { time: m.time, value: Number(sig.toFixed(5)) };
  });

  const histogram = macdLine.map((m, i) => {
    const val = Number((m.value - signalLine[i].value).toFixed(5));
    return {
      time: m.time,
      value: val,
      color: val >= 0 ? '#20B99A88' : '#E05D6688',
    };
  });

  return { macdLine, signalLine, histogram };
}

/** TradingView widget interval for each app timeframe. */
export const TRADINGVIEW_INTERVALS: Record<Timeframe, string> = {
  '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30',
  '1h': '60', '4h': '240', '1D': 'D', '1W': 'W', '1M': 'M',
};

export function tradingViewSymbolFor(symbol: string): string {
  return (
    WATCHLIST_SYMBOLS.find((s) => s.symbol === symbol)?.tradingViewSymbol ??
    'NSE:NIFTY'
  );
}
