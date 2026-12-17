import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ChevronDown,
  ChevronUp,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react';
import { TerminalShell } from '../components/layout/TerminalShell';
import { TradingTerminalChart } from '../components/charts/TradingTerminalChart';
import { TradingViewChart } from '../components/charts/TradingViewChart';
import { SymbolBadge } from '../components/common/SymbolBadge';
import { WATCHLIST_SYMBOLS } from '../data/marketSampleData';
import { usePlatform } from '../context/PlatformContext';

export const TerminalWorkspacePage: React.FC<{ chartFocus?: boolean }> = () => {
  const { trades } = usePlatform();

  const [symbol, setSymbol] = useState('EUR/USD');
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [maximized, setMaximized] = useState(false);
  const [bottomOpen, setBottomOpen] = useState(true);
  const [bottomTab, setBottomTab] = useState<'positions' | 'orders' | 'history' | 'risk'>('history');

  // Mobile bottom drawer tab
  const [mobileTab, setMobileTab] = useState<'watchlist' | 'positions' | 'orders' | 'history'>('watchlist');

  // Quick Risk Ticket state
  const [balance, setBalance] = useState(50000);
  const [riskPct, setRiskPct] = useState(0.5);
  const [slPips, setSlPips] = useState(15);

  const spec = useMemo(
    () => WATCHLIST_SYMBOLS.find((s) => s.symbol === symbol) ?? WATCHLIST_SYMBOLS[0],
    [symbol]
  );

  const [chartMode, setChartMode] = useState<'tradingview' | 'backend'>('tradingview');
  const [quotes, setQuotes] = useState<Record<string, { close: number; chp: number | null }>>({});
  const [quotesAt, setQuotesAt] = useState('');
  const [quotesLive, setQuotesLive] = useState(false);

  // Near-live quotes from the Nobody Trader backend (TradingView scanner).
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
          setQuotesAt(data.fetched_at_ist || '');
          setQuotesLive(!data.stale);
        } else {
          setQuotesLive(false);
        }
      } catch {
        if (active) setQuotesLive(false);
      }
    };
    void load();
    const timer = window.setInterval(load, 20000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const quoteFor = (quoteTicker: string) => quotes[quoteTicker];
  const priceLabel = (s: (typeof WATCHLIST_SYMBOLS)[number]) => {
    const q = quoteFor(s.quoteTicker);
    return q ? q.close.toFixed(s.precision) : s.basePrice.toFixed(s.precision);
  };
  const changeLabel = (s: (typeof WATCHLIST_SYMBOLS)[number]) => {
    const q = quoteFor(s.quoteTicker);
    if (!q || q.chp === null || q.chp === undefined) return s.spread;
    return `${q.chp >= 0 ? '+' : ''}${q.chp.toFixed(2)}%`;
  };

  const quickRiskUSD = (balance * riskPct) / 100;
  const pipVal = symbol === 'USD/JPY' ? 6.65 : 10;
  const quickLots = slPips > 0 ? quickRiskUSD / (slPips * pipVal) : 0;

  return (
    <TerminalShell activeSymbol={symbol} onSelectSymbol={setSymbol} fullBleed>
      {/* DESKTOP WORKSTATION TOOLBAR */}
      <div className="hidden md:flex h-10 bg-[#111318] border-b border-[#292D35] px-3 items-center justify-between text-xs">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setLeftOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#171A20] border border-[#292D35] text-[#9297A1] hover:text-[#F5F5F5]"
          >
            {leftOpen ? <PanelLeftClose className="w-3.5 h-3.5" /> : <PanelLeftOpen className="w-3.5 h-3.5" />}
            <span>Watchlist</span>
          </button>
          <span className="font-mono text-[#9297A1] inline-flex items-center gap-2">
            <SymbolBadge symbol={spec.symbol} size={20} />
            {spec.symbol} • {spec.name} •{' '}
            <span className={quotesLive ? 'text-[#20B99A]' : 'text-[#F59E0B]'}>
              {quotesLive ? `NEAR-LIVE${quotesAt ? ` · ${quotesAt}` : ''}` : 'QUOTES OFFLINE — REFERENCE PRICES'}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              const next = !maximized;
              setMaximized(next);
              setLeftOpen(!next);
              setRightOpen(!next);
              setBottomOpen(!next);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#171A20] border border-[#292D35] text-[#9297A1] hover:text-[#F5F5F5]"
          >
            {maximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span>{maximized ? 'Restore Panels' : 'Maximize Chart'}</span>
          </button>
          <button
            onClick={() => setRightOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#171A20] border border-[#292D35] text-[#9297A1] hover:text-[#F5F5F5]"
          >
            <span>Details</span>
            {rightOpen ? <PanelRightClose className="w-3.5 h-3.5" /> : <PanelRightOpen className="w-3.5 h-3.5" />}
          </button>
          <button
            onClick={() => setBottomOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#171A20] border border-[#292D35] text-[#9297A1] hover:text-[#F5F5F5]"
          >
            <span>Terminal</span>
            {bottomOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* MOBILE TOP SYMBOL & PRICE STRIP */}
      <div className="md:hidden px-3 py-2 bg-[#111318] border-b border-[#292D35] flex items-center justify-between gap-2">
        <SymbolBadge symbol={symbol} size={22} />
        <select
          value={symbol}
          onChange={(e) => setSymbol(e.target.value)}
          className="bg-[#171A20] border border-[#292D35] rounded-lg px-2.5 py-1.5 text-xs font-bold text-[#F5F5F5]"
        >
          {WATCHLIST_SYMBOLS.map((s) => (
            <option key={s.symbol} value={s.symbol}>
              {s.symbol}
            </option>
          ))}
        </select>
        <div className="text-right font-mono">
          <span className="text-sm font-bold text-[#F5F5F5]">{priceLabel(spec)}</span>
          <span className="text-[11px] text-[#20B99A] ml-2">{changeLabel(spec)}</span>
        </div>
      </div>

      {/* WORKSPACE BODY */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0">
        {/* DESKTOP LEFT PANEL: WATCHLIST */}
        {leftOpen && (
          <aside className="hidden lg:flex w-60 shrink-0 flex-col bg-[#111318] border-r border-[#292D35]">
            <div className="px-3 py-2 border-b border-[#292D35] flex items-center justify-between">
              <span className="text-xs font-bold text-[#F5F5F5]">Watchlist</span>
              <span className={`text-[10px] font-mono ${quotesLive ? 'text-[#20B99A]' : 'text-[#F59E0B]'}`}>{quotesLive ? 'NEAR-LIVE' : 'OFFLINE'}</span>
            </div>
            <div className="divide-y divide-[#292D35]/60 overflow-y-auto flex-1">
              {WATCHLIST_SYMBOLS.map((s) => (
                <button
                  key={s.symbol}
                  onClick={() => setSymbol(s.symbol)}
                  className={`w-full px-3 py-2.5 flex items-center justify-between text-left ${
                    s.symbol === symbol ? 'bg-[#3987E8]/15 border-l-2 border-l-[#3987E8]' : 'hover:bg-[#171A20]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <SymbolBadge symbol={s.symbol} size={22} />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#F5F5F5] truncate">{s.symbol}</p>
                      <p className="text-[10px] text-[#9297A1] truncate">{s.market}</p>
                    </div>
                  </div>
                  <div className="text-right font-mono shrink-0">
                    <p className="text-xs text-[#F5F5F5]">{priceLabel(s)}</p>
                    <p className={`text-[10px] ${(quoteFor(s.quoteTicker)?.chp ?? 0) >= 0 ? 'text-[#20B99A]' : 'text-[#E05D66]'}`}>{changeLabel(s)}</p>
                  </div>
                </button>
              ))}
            </div>
          </aside>
        )}

        {/* MAIN INTERACTIVE CHART */}
        <section className="flex-1 min-w-0 p-2 bg-[#08090B]">
          {chartMode === 'tradingview' ? (
            <TradingViewChart
              symbol={symbol}
              onSymbolChange={setSymbol}
              heightClass={
                maximized
                  ? 'h-[520px] md:h-[680px]'
                  : 'h-[340px] sm:h-[400px] md:h-[480px]'
              }
              onUseFallback={() => setChartMode('backend')}
            />
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <span className="text-[11px] font-mono text-[#9297A1]">
                  BACKEND CHART · near-live candles, may be delayed — not FYERS tick data
                </span>
                <button
                  onClick={() => setChartMode('tradingview')}
                  className="text-[11px] font-semibold text-[#3987E8] hover:underline"
                >
                  Use TradingView chart
                </button>
              </div>
              <TradingTerminalChart
                symbol={symbol}
                onSymbolChange={setSymbol}
                heightClass={
                  maximized
                    ? 'h-[520px] md:h-[680px]'
                    : 'h-[340px] sm:h-[400px] md:h-[480px]'
                }
              />
            </div>
          )}
        </section>

        {/* DESKTOP RIGHT PANEL: MARKET DETAILS & QUICK RISK */}
        {rightOpen && (
          <aside className="hidden lg:flex w-72 shrink-0 bg-[#111318] border-l border-[#292D35] flex-col divide-y divide-[#292D35]">
            <div className="p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 text-xs font-bold text-[#F5F5F5]">
                  <SymbolBadge symbol={spec.symbol} size={22} /> {spec.symbol}
                </span>
                <span className="text-[10px] font-mono text-[#9297A1]">{spec.market}</span>
              </div>
              <p className="text-xs text-[#9297A1]">{spec.name}</p>
              <div className="grid grid-cols-2 gap-2 text-xs font-mono pt-1">
                <div className="p-2 bg-[#171A20] border border-[#292D35] rounded">
                  <span className="text-[10px] text-[#9297A1] block">Spread</span>
                  <span>{spec.spread}</span>
                </div>
                <div className="p-2 bg-[#171A20] border border-[#292D35] rounded">
                  <span className="text-[10px] text-[#9297A1] block">Session</span>
                  <span className="truncate block">{spec.session}</span>
                </div>
              </div>
            </div>

            <div className="p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#F5F5F5]">Quick Position Calculator</span>
                <Link to="/tools" className="text-[11px] text-[#3987E8] hover:underline">
                  All Tools
                </Link>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <div>
                  <label className="block text-[10px] text-[#9297A1] mb-0.5">Balance</label>
                  <input
                    type="number"
                    value={balance}
                    onChange={(e) => setBalance(Number(e.target.value) || 0)}
                    className="term-input min-h-[34px] px-2 py-1 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-[#9297A1] mb-0.5">Risk %</label>
                  <input
                    type="number"
                    step="0.1"
                    value={riskPct}
                    onChange={(e) => setRiskPct(Number(e.target.value) || 0)}
                    className="term-input min-h-[34px] px-2 py-1 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-[#9297A1] mb-0.5">SL Pips</label>
                  <input
                    type="number"
                    value={slPips}
                    onChange={(e) => setSlPips(Number(e.target.value) || 0)}
                    className="term-input min-h-[34px] px-2 py-1 text-xs font-mono"
                  />
                </div>
              </div>
              <div className="p-2.5 bg-[#171A20] border border-[#292D35] rounded flex items-center justify-between font-mono text-xs">
                <div>
                  <span className="text-[10px] text-[#9297A1] block">Lot Size</span>
                  <span className="font-bold text-[#3987E8]">{quickLots.toFixed(2)} Lots</span>
                </div>
                <div className="text-right">
                  <span className="text-[10px] text-[#9297A1] block">Max Risk</span>
                  <span className="font-bold text-[#E05D66]">${quickRiskUSD.toFixed(2)}</span>
                </div>
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* DESKTOP BOTTOM TRADING TERMINAL */}
      {bottomOpen && (
        <section className="hidden md:flex h-52 bg-[#111318] border-t border-[#292D35] flex-col">
          <div className="px-3 h-9 border-b border-[#292D35] flex items-center justify-between">
            <div className="flex gap-1">
              {[
                { id: 'history', label: `Trade History (${trades.length})` },
                { id: 'positions', label: 'Simulated Positions (0)' },
                { id: 'orders', label: 'Pending Orders (0)' },
                { id: 'risk', label: 'Arena Rules' },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setBottomTab(t.id as typeof bottomTab)}
                  className={`px-3 py-1 text-xs font-semibold border-b-2 ${
                    bottomTab === t.id
                      ? 'border-[#3987E8] text-[#F5F5F5]'
                      : 'border-transparent text-[#9297A1]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <Link to="/arena" className="text-xs font-mono text-[#3987E8] hover:underline">
              Open Practice Arena →
            </Link>
          </div>

          <div className="flex-1 overflow-auto p-3">
            {bottomTab === 'history' && (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th className="term-table-th">Date</th>
                    <th className="term-table-th">Pair</th>
                    <th className="term-table-th">Side</th>
                    <th className="term-table-th">Lots</th>
                    <th className="term-table-th">R:R</th>
                    <th className="term-table-th">P&amp;L (Sim)</th>
                  </tr>
                </thead>
                <tbody>
                  {trades.map((t) => (
                    <tr key={t.id} className="hover:bg-[#171A20]">
                      <td className="term-table-td font-mono text-[#9297A1]">{t.date}</td>
                      <td className="term-table-td font-mono font-bold">{t.pair}</td>
                      <td className={`term-table-td font-mono font-bold ${t.direction === 'BUY' ? 'text-[#20B99A]' : 'text-[#E05D66]'}`}>
                        {t.direction}
                      </td>
                      <td className="term-table-td font-mono">{t.lotSize}</td>
                      <td className="term-table-td font-mono">1:{t.rrRatio}</td>
                      <td className={`term-table-td font-mono font-bold ${t.pnl >= 0 ? 'text-[#20B99A]' : 'text-[#E05D66]'}`}>
                        {t.pnl >= 0 ? `+$${t.pnl}` : `-$${Math.abs(t.pnl)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {(bottomTab === 'positions' || bottomTab === 'orders') && (
              <p className="text-xs text-[#9297A1]">
                No open simulated {bottomTab}. Log simulated trades in the Practice Arena.
              </p>
            )}
            {bottomTab === 'risk' && (
              <p className="text-xs text-[#9297A1]">
                Max Risk Per Trade: 1.0% • Max Daily Drawdown: 4%–5% • Target: 8%–10% (Simulation Only).
              </p>
            )}
          </div>
        </section>
      )}

      {/* MOBILE BOTTOM DRAWER TABS (Watchlist | Positions | Orders | Trade History) */}
      <section className="md:hidden bg-[#111318] border-t border-[#292D35]">
        <div className="grid grid-cols-4 border-b border-[#292D35]">
          {[
            { id: 'watchlist', label: 'Watchlist' },
            { id: 'positions', label: 'Positions' },
            { id: 'orders', label: 'Orders' },
            { id: 'history', label: 'History' },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setMobileTab(t.id as typeof mobileTab)}
              className={`py-2.5 text-[11px] font-semibold border-b-2 min-h-[44px] ${
                mobileTab === t.id
                  ? 'border-[#3987E8] text-[#F5F5F5]'
                  : 'border-transparent text-[#9297A1]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-3 max-h-60 overflow-y-auto">
          {mobileTab === 'watchlist' && (
            <div className="divide-y divide-[#292D35]/60">
              {WATCHLIST_SYMBOLS.map((s) => (
                <button
                  key={s.symbol}
                  onClick={() => setSymbol(s.symbol)}
                  className="w-full py-2.5 flex items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2">
                    <SymbolBadge symbol={s.symbol} size={22} />
                    <div>
                      <span className="text-xs font-bold text-[#F5F5F5] block">{s.symbol}</span>
                      <span className="text-[10px] text-[#9297A1]">{s.market}</span>
                    </div>
                  </div>
                  <span className="text-right">
                    <span className="text-xs font-mono text-[#F5F5F5] block">{priceLabel(s)}</span>
                    <span className={`text-[10px] font-mono ${(quoteFor(s.quoteTicker)?.chp ?? 0) >= 0 ? 'text-[#20B99A]' : 'text-[#E05D66]'}`}>{changeLabel(s)}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
          {(mobileTab === 'positions' || mobileTab === 'orders') && (
            <p className="text-xs text-[#9297A1] py-4 text-center">
              No active simulated {mobileTab}. Log trades in Practice Arena.
            </p>
          )}
          {mobileTab === 'history' && (
            <div className="space-y-2">
              {trades.slice(0, 5).map((t) => (
                <div
                  key={t.id}
                  className="p-2.5 bg-[#171A20] border border-[#292D35] rounded-lg flex items-center justify-between text-xs"
                >
                  <div>
                    <span className="font-bold text-[#F5F5F5]">{t.pair}</span>
                    <span className="text-[11px] text-[#9297A1] ml-2">{t.direction}</span>
                  </div>
                  <span className={`font-mono font-bold ${t.pnl >= 0 ? 'text-[#20B99A]' : 'text-[#E05D66]'}`}>
                    {t.pnl >= 0 ? `+$${t.pnl}` : `-$${Math.abs(t.pnl)}`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </TerminalShell>
  );
};
