import React, { useMemo, useState } from 'react';
import { AlertTriangle, Plus, Trash2 } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { TerminalShell } from '../components/layout/TerminalShell';
import { usePlatform } from '../context/PlatformContext';

export const PracticeArenaPage: React.FC = () => {
  const {
    challenges,
    activeChallengeId,
    setActiveChallengeId,
    trades,
    addSimulatedTrade,
    deleteSimulatedTrade,
  } = usePlatform();

  const activeChallenge =
    challenges.find((c) => c.id === activeChallengeId) ?? challenges[0];

  const challengeTrades = useMemo(
    () => trades.filter((t) => t.challengeId === activeChallenge.id),
    [trades, activeChallenge.id]
  );

  const [pair, setPair] = useState('EUR/USD');
  const [direction, setDirection] = useState<'BUY' | 'SELL'>('BUY');
  const [lotSize, setLotSize] = useState(1.0);
  const [entryPrice, setEntryPrice] = useState(1.085);
  const [stopLoss, setStopLoss] = useState(1.083);
  const [takeProfit, setTakeProfit] = useState(1.09);
  const [riskPercent, setRiskPercent] = useState(0.5);
  const [pnl, setPnl] = useState(500);
  const [session, setSession] = useState<'Asia' | 'London' | 'New York' | 'NSE/MCX'>('London');
  const [setupTag, setSetupTag] = useState('M15 Order Block');
  const [notes, setNotes] = useState('');

  const metrics = useMemo(() => {
    const netPnl = challengeTrades.reduce((s, t) => s + t.pnl, 0);
    const currentEquity = activeChallenge.accountSize + netPnl;
    const profitTargetUSD = (activeChallenge.accountSize * activeChallenge.profitTargetPct) / 100;

    let eq = activeChallenge.accountSize;
    let peak = eq;
    let maxDdUSD = 0;
    const equityCurve = [{ label: 'Start', equity: eq }];
    const chronological = [...challengeTrades].reverse();
    chronological.forEach((t, i) => {
      eq += t.pnl;
      if (eq > peak) peak = eq;
      if (peak - eq > maxDdUSD) maxDdUSD = peak - eq;
      equityCurve.push({ label: `T${i + 1}`, equity: Math.round(eq) });
    });

    const dailyMap = new Map<string, number>();
    chronological.forEach((t) => {
      dailyMap.set(t.date, (dailyMap.get(t.date) ?? 0) + t.pnl);
    });
    const worstDayPnl = Math.min(0, ...Array.from(dailyMap.values()));
    const dailyDdPct = (Math.abs(worstDayPnl) / activeChallenge.accountSize) * 100;
    const overallDdPct = (maxDdUSD / activeChallenge.accountSize) * 100;
    const uniqueDays = new Set(challengeTrades.map((t) => t.date)).size;
    const targetProgress = Math.max(0, Math.min(100, (netPnl / profitTargetUSD) * 100));
    const violations = challengeTrades.filter(
      (t) => Boolean(t.ruleViolation) || t.riskPercent > activeChallenge.maxRiskPerTradePct
    );

    const ddBreached =
      dailyDdPct > activeChallenge.maxDailyDrawdownPct ||
      overallDdPct > activeChallenge.maxOverallDrawdownPct;
    const evaluationStatus: 'PASSED' | 'FAILED' | 'IN PROGRESS' = ddBreached
      ? 'FAILED'
      : netPnl >= profitTargetUSD && uniqueDays >= activeChallenge.minTradingDays
      ? 'PASSED'
      : 'IN PROGRESS';

    return {
      netPnl,
      currentEquity,
      profitTargetUSD,
      dailyDdPct,
      overallDdPct,
      uniqueDays,
      targetProgress,
      equityCurve,
      violations,
      evaluationStatus,
    };
  }, [challengeTrades, activeChallenge]);

  const handleAddTrade = (e: React.FormEvent) => {
    e.preventDefault();
    const riskDist = Math.abs(entryPrice - stopLoss);
    const rewardDist = Math.abs(takeProfit - entryPrice);
    const rrRatio = riskDist > 0 ? Number((rewardDist / riskDist).toFixed(2)) : 1.0;

    const ruleViolation =
      riskPercent > activeChallenge.maxRiskPerTradePct
        ? `Risk exceeded ${activeChallenge.maxRiskPerTradePct}% max limit (${riskPercent}%)`
        : undefined;

    addSimulatedTrade({
      challengeId: activeChallenge.id,
      pair,
      direction,
      lotSize,
      entryPrice,
      stopLoss,
      takeProfit,
      riskPercent,
      pnl,
      rrRatio,
      setupTag,
      session,
      date: new Date().toISOString().slice(0, 10),
      notes: notes || 'Simulated evaluation trade.',
      ruleViolation,
    });
    setNotes('');
  };

  return (
    <TerminalShell>
      <div className="space-y-3">
        {/* Simulation Header Bar */}
        <div className="term-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs">
            <AlertTriangle className="w-4 h-4 text-[#EAB308] shrink-0" />
            <span className="font-mono font-bold text-[#EAB308]">SIMULATION ONLY</span>
            <span
              className={`font-mono text-[10px] px-1.5 py-0.5 border ${
                metrics.evaluationStatus === 'PASSED'
                  ? 'bg-[#26A69A]/20 border-[#26A69A] text-[#26A69A]'
                  : metrics.evaluationStatus === 'FAILED'
                  ? 'bg-[#EF5350]/20 border-[#EF5350] text-[#EF5350]'
                  : 'bg-[#2585D6]/20 border-[#2585D6] text-[#2585D6]'
              }`}
            >
              STATUS: {metrics.evaluationStatus}
            </span>
            <span className="text-[#929BA8] hidden sm:inline">
              Prop-style challenge practice — not a live funded account.
            </span>
          </div>
          <select
            value={activeChallenge.id}
            onChange={(e) => setActiveChallengeId(e.target.value)}
            className="term-input w-auto text-xs font-mono"
          >
            {challenges.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        {/* Challenge Metrics Table Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
          {[
            { label: 'Starting Balance', val: `$${activeChallenge.accountSize.toLocaleString()}` },
            { label: 'Current Equity', val: `$${metrics.currentEquity.toLocaleString()}` },
            {
              label: `Target (${activeChallenge.profitTargetPct}%)`,
              val: `$${metrics.profitTargetUSD.toLocaleString()}`,
            },
            {
              label: 'Progress',
              val: `${metrics.targetProgress.toFixed(1)}%`,
            },
            {
              label: `Daily DD (Max ${activeChallenge.maxDailyDrawdownPct}%)`,
              val: `${metrics.dailyDdPct.toFixed(2)}%`,
            },
            {
              label: `Max DD (Max ${activeChallenge.maxOverallDrawdownPct}%)`,
              val: `${metrics.overallDdPct.toFixed(2)}%`,
            },
            {
              label: 'Trading Days / Breaches',
              val: `${metrics.uniqueDays}/${activeChallenge.minTradingDays} • ${metrics.violations.length}`,
            },
          ].map((m) => (
            <div key={m.label} className="term-panel p-2.5">
              <span className="text-[10px] uppercase tracking-wider text-[#929BA8] block truncate">
                {m.label}
              </span>
              <span className="text-sm font-mono font-bold text-[#E6EAF0] mt-0.5 block">
                {m.val}
              </span>
            </div>
          ))}
        </div>

        {/* Equity Curve + Rule Violations */}
        <div className="grid lg:grid-cols-12 gap-3">
          <div className="lg:col-span-8 term-surface p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
                Challenge Equity Curve (Simulated)
              </span>
              <span
                className={`text-xs font-mono font-bold ${
                  metrics.netPnl >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]'
                }`}
              >
                Net P&amp;L: {metrics.netPnl >= 0 ? `+$${metrics.netPnl}` : `-$${Math.abs(metrics.netPnl)}`}
              </span>
            </div>
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={metrics.equityCurve}>
                  <CartesianGrid stroke="#1D222B" />
                  <XAxis dataKey="label" stroke="#929BA8" fontSize={11} />
                  <YAxis domain={['auto', 'auto']} stroke="#929BA8" fontSize={11} width={60} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#101318',
                      borderColor: '#303743',
                      borderRadius: '3px',
                      fontSize: '11px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="equity"
                    stroke="#2585D6"
                    strokeWidth={2}
                    fill="#2585D622"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="lg:col-span-4 term-surface flex flex-col">
            <div className="px-3 py-2 border-b border-[#303743]">
              <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
                Rule Violations Log ({metrics.violations.length})
              </span>
            </div>
            <div className="p-3 space-y-2 flex-1 overflow-y-auto">
              {metrics.violations.length === 0 ? (
                <p className="text-xs text-[#26A69A] font-mono">
                  0 rule violations. All trades within {activeChallenge.maxRiskPerTradePct}% risk cap.
                </p>
              ) : (
                metrics.violations.map((v) => (
                  <div
                    key={v.id}
                    className="p-2 bg-[#EF5350]/10 border border-[#EF5350]/40 rounded-[3px] text-xs"
                  >
                    <p className="font-mono font-bold text-[#EF5350]">
                      {v.pair} ({v.date})
                    </p>
                    <p className="text-[11px] text-[#E6EAF0]">{v.ruleViolation}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Log Simulated Trade + Dense Trade History Table */}
        <div className="grid lg:grid-cols-12 gap-3">
          <form onSubmit={handleAddTrade} className="lg:col-span-4 term-surface p-3 space-y-2.5">
            <p className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0] flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-[#2585D6]" /> Log Simulated Trade
            </p>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Pair</label>
                <select value={pair} onChange={(e) => setPair(e.target.value)} className="term-input">
                  <option>EUR/USD</option>
                  <option>GBP/USD</option>
                  <option>XAU/USD</option>
                  <option>USD/JPY</option>
                  <option>NIFTY 50</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Direction</label>
                <select
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as 'BUY' | 'SELL')}
                  className="term-input"
                >
                  <option value="BUY">BUY</option>
                  <option value="SELL">SELL</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Lots</label>
                <input
                  type="number"
                  step="0.01"
                  value={lotSize}
                  onChange={(e) => setLotSize(Number(e.target.value) || 0)}
                  className="term-input font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">
                  Risk % (Max {activeChallenge.maxRiskPerTradePct}%)
                </label>
                <input
                  type="number"
                  step="0.1"
                  value={riskPercent}
                  onChange={(e) => setRiskPercent(Number(e.target.value) || 0)}
                  className="term-input font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Entry</label>
                <input
                  type="number"
                  step="0.0001"
                  value={entryPrice}
                  onChange={(e) => setEntryPrice(Number(e.target.value) || 0)}
                  className="term-input font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Stop Loss</label>
                <input
                  type="number"
                  step="0.0001"
                  value={stopLoss}
                  onChange={(e) => setStopLoss(Number(e.target.value) || 0)}
                  className="term-input font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Take Profit</label>
                <input
                  type="number"
                  step="0.0001"
                  value={takeProfit}
                  onChange={(e) => setTakeProfit(Number(e.target.value) || 0)}
                  className="term-input font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Simulated P&amp;L ($)</label>
                <input
                  type="number"
                  value={pnl}
                  onChange={(e) => setPnl(Number(e.target.value) || 0)}
                  className="term-input font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={session}
                onChange={(e) => setSession(e.target.value as typeof session)}
                className="term-input"
              >
                <option>London</option>
                <option>New York</option>
                <option>Asia</option>
                <option>NSE/MCX</option>
              </select>
              <input
                type="text"
                value={setupTag}
                onChange={(e) => setSetupTag(e.target.value)}
                placeholder="Setup tag"
                className="term-input"
              />
            </div>
            <button type="submit" className="term-btn-primary w-full">
              Execute &amp; Log Simulated Trade
            </button>
          </form>

          <div className="lg:col-span-8 term-surface overflow-x-auto">
            <div className="px-3 py-2 border-b border-[#303743]">
              <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
                Simulated Trade History
              </span>
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr>
                  <th className="term-table-th">Date</th>
                  <th className="term-table-th">Pair</th>
                  <th className="term-table-th">Side</th>
                  <th className="term-table-th">Lots</th>
                  <th className="term-table-th">Risk</th>
                  <th className="term-table-th">R:R</th>
                  <th className="term-table-th">P&amp;L</th>
                  <th className="term-table-th">Setup</th>
                  <th className="term-table-th"></th>
                </tr>
              </thead>
              <tbody>
                {challengeTrades.map((t) => (
                  <tr key={t.id} className="hover:bg-[#1D222B]">
                    <td className="term-table-td font-mono text-[#929BA8]">{t.date}</td>
                    <td className="term-table-td font-mono font-bold">{t.pair}</td>
                    <td
                      className={`term-table-td font-mono font-bold ${
                        t.direction === 'BUY' ? 'text-[#26A69A]' : 'text-[#EF5350]'
                      }`}
                    >
                      {t.direction}
                    </td>
                    <td className="term-table-td font-mono">{t.lotSize}</td>
                    <td className="term-table-td font-mono">{t.riskPercent}%</td>
                    <td className="term-table-td font-mono">1:{t.rrRatio}</td>
                    <td
                      className={`term-table-td font-mono font-bold ${
                        t.pnl >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]'
                      }`}
                    >
                      {t.pnl >= 0 ? `+$${t.pnl}` : `-$${Math.abs(t.pnl)}`}
                    </td>
                    <td className="term-table-td text-[#929BA8]">{t.setupTag}</td>
                    <td className="term-table-td text-right">
                      <button
                        onClick={() => deleteSimulatedTrade(t.id)}
                        className="text-[#929BA8] hover:text-[#EF5350]"
                        title="Delete trade"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </TerminalShell>
  );
};
