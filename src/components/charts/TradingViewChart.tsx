import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ALL_TIMEFRAMES, TRADINGVIEW_INTERVALS, tradingViewSymbolFor, type Timeframe } from '../../data/marketSampleData';
import { SymbolBadge } from '../common/SymbolBadge';
import { WATCHLIST_SYMBOLS } from '../../data/marketSampleData';

/**
 * Official TradingView Advanced Chart widget embed (dark theme).
 * Symbol/interval stay synced to the app selectors. Data is TradingView's
 * near-live public feed and may be delayed by source/exchange — it is not
 * FYERS tick data. If the widget is blocked, the parent can switch to the
 * built-in backend candle chart (fallback button in the toolbar).
 */
export const TradingViewChart: React.FC<{
  symbol: string;
  onSymbolChange?: (sym: string) => void;
  heightClass?: string;
  onUseFallback: () => void;
}> = ({ symbol, onSymbolChange, heightClass = 'h-[420px] md:h-[520px]', onUseFallback }) => {
  const [tf, setTf] = useState<Timeframe>('15m');
  const [loaded, setLoaded] = useState(false);
  const [slowLoad, setSlowLoad] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  const tvSymbol = tradingViewSymbolFor(symbol);
  const isGoldProxyNote = symbol === 'GOLD';

  const src = useMemo(() => {
    const params = new URLSearchParams({
      symbol: tvSymbol,
      interval: TRADINGVIEW_INTERVALS[tf],
      theme: 'dark',
      style: '1',
      timezone: 'Asia/Kolkata',
      locale: 'en',
      toolbarbg: '111318',
      hide_top_toolbar: '0',
      hide_side_toolbar: '0',
      allow_symbol_change: '0',
      save_image: '1',
      withdateranges: '1',
      details: '1',
      hotlist: '0',
      calendar: '0',
      studies: '[]',
    });
    return `https://www.tradingview.com/widgetembed/?${params.toString()}`;
  }, [tvSymbol, tf]);

  useEffect(() => {
    setLoaded(false);
    setSlowLoad(false);
    const timer = window.setTimeout(() => setSlowLoad(true), 8000);
    return () => window.clearTimeout(timer);
  }, [src]);

  return (
    <div className="flex flex-col bg-[#08090B] border border-[#292D35] rounded-xl overflow-hidden">
      <div className="px-3 py-2 bg-[#111318] border-b border-[#292D35] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <SymbolBadge symbol={symbol} />
          {onSymbolChange && (
            <select
              value={symbol}
              onChange={(e) => onSymbolChange(e.target.value)}
              className="bg-[#171A20] border border-[#292D35] rounded-lg px-2.5 py-1 text-xs font-bold text-[#F5F5F5]"
              aria-label="Symbol"
            >
              {WATCHLIST_SYMBOLS.map((s) => (
                <option key={s.symbol} value={s.symbol}>
                  {s.symbol}
                </option>
              ))}
            </select>
          )}
          <div className="flex items-center gap-0.5 bg-[#08090B] border border-[#292D35] rounded-lg p-0.5 overflow-x-auto max-w-full">
            {ALL_TIMEFRAMES.map((item) => (
              <button
                key={item}
                onClick={() => setTf(item)}
                className={`px-2 py-1 rounded text-[11px] font-mono transition-colors ${
                  tf === item ? 'bg-[#3987E8] text-white font-bold' : 'text-[#9297A1] hover:text-[#F5F5F5]'
                }`}
              >
                {item}
              </button>
            ))}
          </div>
          <span className="text-[11px] font-mono text-[#9297A1]">
            TradingView · {tvSymbol} · {tf}
          </span>
        </div>
        <button
          onClick={onUseFallback}
          className="text-[11px] font-semibold text-[#3987E8] hover:underline"
          title="Switch to the built-in chart powered by the Nobody Trader backend"
        >
          Use backend chart
        </button>
      </div>

      <div className={`relative ${heightClass}`}>
        {!loaded && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-[#9297A1] p-4 text-center">
            <span>Loading TradingView chart for {symbol}…</span>
            {slowLoad && (
              <span>
                Taking long? The widget may be blocked on this network.{' '}
                <button onClick={onUseFallback} className="text-[#3987E8] font-semibold hover:underline">
                  Open the backend chart instead
                </button>
              </span>
            )}
          </div>
        )}
        <iframe
          ref={frameRef}
          key={src}
          src={src}
          title={`TradingView chart ${tvSymbol}`}
          className="absolute inset-0 w-full h-full border-0"
          allowFullScreen
          loading="lazy"
          onLoad={() => setLoaded(true)}
        />
      </div>

      <p className="px-3 py-1.5 bg-[#08090B] border-t border-[#292D35]/70 text-[10px] leading-relaxed text-[#9297A1]">
        Near-live market data via TradingView; prices may be delayed by source/exchange and are
        for education/analysis only — not FYERS tick data and not order execution.
        {isGoldProxyNote
          ? ' GOLD shows MCX:GOLD1! on TradingView; if unavailable there, check XAU/USD (OANDA) as the labelled proxy.'
          : ''}
      </p>
    </div>
  );
};
