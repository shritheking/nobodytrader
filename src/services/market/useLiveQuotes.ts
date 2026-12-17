import { useEffect, useState } from 'react';
import { WATCHLIST_SYMBOLS } from '../../data/marketSampleData';

export interface LiveQuote {
  close: number;
  chp: number | null;
  ch?: number | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
}

/** Near-live quotes from /api/tv-quotes (may be delayed by source/exchange). */
export function useLiveQuotes(pollMs = 20000) {
  const [quotes, setQuotes] = useState<Record<string, LiveQuote>>({});
  const [fetchedAtIst, setFetchedAtIst] = useState('');
  const [live, setLive] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const tickers = WATCHLIST_SYMBOLS.map((s) => s.quoteTicker).join(',');
        const res = await fetch(`/api/tv-quotes?tickers=${encodeURIComponent(tickers)}`);
        const data = await res.json();
        if (!active) return;
        if (data.ok && data.quotes) {
          setQuotes(data.quotes);
          setFetchedAtIst(data.fetched_at_ist || '');
          setLive(!data.stale);
        } else {
          setLive(false);
        }
      } catch {
        if (active) setLive(false);
      }
    };
    void load();
    const timer = window.setInterval(load, pollMs);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [pollMs]);

  return { quotes, fetchedAtIst, live };
}
