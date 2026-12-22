import type { SimulatedTrade } from '../../types';
import type { SymbolSpec } from '../../data/marketSampleData';

export interface ChartsWatchlistItem extends SymbolSpec {
  tvTicker?: string;
  samplePrice?: number;
  priceSource?: string;
  live?: boolean;
}

export interface ChartsWatchlistResponse {
  ok: boolean;
  source: string;
  live: boolean;
  delayed: boolean;
  sample: boolean;
  note: string;
  watchlist: ChartsWatchlistItem[];
}

export interface ChartsCandlesResponse {
  ok: boolean;
  source: string;
  live: boolean;
  delayed: boolean;
  sample: boolean;
  note?: string;
  error?: string;
  fyers_symbol?: string;
  candles?: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }[];
}

export async function fetchChartsWatchlist(): Promise<ChartsWatchlistResponse | null> {
  try {
    const res = await fetch('/api/charts/watchlist');
    if (!res.ok) return null;
    return (await res.json()) as ChartsWatchlistResponse;
  } catch {
    return null;
  }
}

export async function fetchChartsCandles(
  symbol: string,
  timeframe: string,
  days = 30
): Promise<ChartsCandlesResponse> {
  try {
    const params = new URLSearchParams({ symbol, timeframe, days: String(days) });
    const res = await fetch(`/api/charts/candles?${params.toString()}`);
    return (await res.json()) as ChartsCandlesResponse;
  } catch {
    return { ok: false, source: 'sample', live: false, delayed: false, sample: true, error: 'Backend API unreachable' };
  }
}

export async function fetchChartsTrades(): Promise<SimulatedTrade[] | null> {
  try {
    const res = await fetch('/api/charts/trades');
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; trades?: SimulatedTrade[] };
    return data.ok && Array.isArray(data.trades) ? data.trades : null;
  } catch {
    return null;
  }
}

export async function fetchChartsPositions(): Promise<unknown[] | null> {
  try {
    const res = await fetch('/api/charts/positions');
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; positions?: unknown[] };
    return data.ok && Array.isArray(data.positions) ? data.positions : null;
  } catch {
    return null;
  }
}

export async function fetchChartsOrders(): Promise<unknown[] | null> {
  try {
    const res = await fetch('/api/charts/orders');
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; orders?: unknown[] };
    return data.ok && Array.isArray(data.orders) ? data.orders : null;
  } catch {
    return null;
  }
}
