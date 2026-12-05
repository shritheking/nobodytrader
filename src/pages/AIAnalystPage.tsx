import React, { useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { TerminalShell } from '../components/layout/TerminalShell';
import { usePlatform } from '../context/PlatformContext';
import { generateSimulatedAIReport } from '../services/ai/analystService';

export const AIAnalystPage: React.FC = () => {
  const { challenges, activeChallengeId, setActiveChallengeId, trades } = usePlatform();
  const [refreshTick, setRefreshTick] = useState(0);
  const [reportPeriod, setReportPeriod] = useState<'weekly' | 'monthly'>('weekly');

  const activeChallenge =
    challenges.find((c) => c.id === activeChallengeId) ?? challenges[0];

  const challengeTrades = useMemo(
    () => trades.filter((t) => t.challengeId === activeChallenge.id),
    [trades, activeChallenge.id]
  );

  const report = useMemo(() => {
    void refreshTick;
    return generateSimulatedAIReport(challengeTrades, activeChallenge);
  }, [challengeTrades, activeChallenge, refreshTick]);

  const rawStats = useMemo(() => {
    const wins = challengeTrades.filter((t) => t.pnl > 0);
    const losses = challengeTrades.filter((t) => t.pnl < 0);
    const winRate = challengeTrades.length ? (wins.length / challengeTrades.length) * 100 : 0;
    const avgProfit = wins.length ? wins.reduce((s, t) => s + t.pnl, 0) / wins.length : 0;
    const avgLoss = losses.length ? Math.abs(losses.reduce((s, t) => s + t.pnl, 0) / losses.length) : 0;
    const grossProfit = wins.reduce((s, t) => s + t.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 3.0 : 0;
    const avgRR = challengeTrades.length
      ? challengeTrades.reduce((s, t) => s + t.rrRatio, 0) / challengeTrades.length
      : 0;

    let eq = activeChallenge.accountSize;
    let peak = eq;
    let maxDdPct = 0;
    [...challengeTrades].reverse().forEach((t) => {
      eq += t.pnl;
      if (eq > peak) peak = eq;
      const dd = ((peak - eq) / peak) * 100;
      if (dd > maxDdPct) maxDdPct = dd;
    });

    return { winRate, avgProfit, avgLoss, profitFactor, avgRR, maxDdPct };
  }, [challengeTrades, activeChallenge.accountSize]);

  const metricBars = [
    { name: 'Discipline', score: report.metrics.discipline },
    { name: 'Risk Mgmt', score: report.metrics.riskManagement },
    { name: 'Win Rate', score: report.metrics.winRate },
    { name: 'Consistency', score: report.metrics.consistency },
    { name: 'Drawdown', score: report.metrics.drawdownControl },
    { name: 'R:R', score: report.metrics.riskReward },
    { name: 'Frequency', score: report.metrics.tradingFrequency },
    { name: 'Rules', score: report.metrics.ruleAdherence },
  ];

  return (
    <TerminalShell>
      <div className="space-y-3">
        <div className="term-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs">
            <span className="font-mono font-bold text-[#2585D6]">SIMULATED AI ANALYST</span>
            <span className="text-[#929BA8] ml-2">
              Computed from Practice Arena simulated trades. Backend LLM API ready.
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={activeChallenge.id}
              onChange={(e) => setActiveChallengeId(e.target.value)}
              className="term-input w-auto text-xs font-mono"
            >
              {challenges.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <button onClick={() => setRefreshTick((t) => t + 1)} className="term-btn-primary">
              <RefreshCw className="w-3.5 h-3.5" /> Re-Analyze
            </button>
          </div>
        </div>

        {/* Quantitative Metrics Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          <div className="term-panel p-2.5">
            <span className="text-[10px] uppercase text-[#929BA8] block">Win Rate</span>
            <span className="text-sm font-mono font-bold text-[#E6EAF0]">{rawStats.winRate.toFixed(1)}%</span>
          </div>
          <div className="term-panel p-2.5">
            <span className="text-[10px] uppercase text-[#929BA8] block">Profit Factor</span>
            <span className="text-sm font-mono font-bold text-[#2585D6]">{rawStats.profitFactor.toFixed(2)}</span>
          </div>
          <div className="term-panel p-2.5">
            <span className="text-[10px] uppercase text-[#929BA8] block">Avg R:R</span>
            <span className="text-sm font-mono font-bold text-[#E6EAF0]">1 : {rawStats.avgRR.toFixed(2)}</span>
          </div>
          <div className="term-panel p-2.5">
            <span className="text-[10px] uppercase text-[#929BA8] block">Avg Profit</span>
            <span className="text-sm font-mono font-bold text-[#26A69A]">+${rawStats.avgProfit.toFixed(0)}</span>
          </div>
          <div className="term-panel p-2.5">
            <span className="text-[10px] uppercase text-[#929BA8] block">Avg Loss</span>
            <span className="text-sm font-mono font-bold text-[#EF5350]">-${rawStats.avgLoss.toFixed(0)}</span>
          </div>
          <div className="term-panel p-2.5">
            <span className="text-[10px] uppercase text-[#929BA8] block">Max Drawdown</span>
            <span className="text-sm font-mono font-bold text-[#EF5350]">{rawStats.maxDdPct.toFixed(2)}%</span>
          </div>
        </div>

        <div className="grid lg:grid-cols-12 gap-3">
          <div className="lg:col-span-4 term-surface p-4 space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-[11px] font-mono uppercase tracking-wider text-[#929BA8]">
                Overall Score (Sim)
              </p>
              <div className="inline-flex border border-[#303743] rounded-[3px] overflow-hidden text-[10px] font-mono">
                <button
                  onClick={() => setReportPeriod('weekly')}
                  className={`px-2 py-0.5 ${
                    reportPeriod === 'weekly' ? 'bg-[#2585D6] text-white' : 'text-[#929BA8]'
                  }`}
                >
                  Weekly
                </button>
                <button
                  onClick={() => setReportPeriod('monthly')}
                  className={`px-2 py-0.5 ${
                    reportPeriod === 'monthly' ? 'bg-[#2585D6] text-white' : 'text-[#929BA8]'
                  }`}
                >
                  Monthly
                </button>
              </div>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-4xl font-mono font-bold text-[#2585D6]">
                {report.overallScore}
              </span>
              <span className="text-sm font-mono text-[#929BA8]">/ 100</span>
            </div>
            <p className="text-xs text-[#E6EAF0] leading-relaxed">
              {reportPeriod === 'weekly'
                ? report.weeklySummary
                : `Monthly Horizon (${challengeTrades.length} simulated trades): Consistency ${report.metrics.consistency}/100, Discipline ${report.metrics.discipline}/100, Rule Adherence ${report.metrics.ruleAdherence}/100.`}
            </p>
            <div className="p-2.5 bg-[#101318] border border-[#303743] rounded-[3px] text-[11px] font-mono">
              <span className="text-[#929BA8] block">Risk Management Assessment</span>
              <span className="text-[#E6EAF0]">{report.riskAssessment}</span>
            </div>
          </div>

          <div className="lg:col-span-8 term-surface p-3 space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
              8-Dimension Quantitative Breakdown
            </p>
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={metricBars}>
                  <CartesianGrid stroke="#1D222B" />
                  <XAxis dataKey="name" stroke="#929BA8" fontSize={11} />
                  <YAxis domain={[0, 100]} stroke="#929BA8" fontSize={11} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#101318',
                      borderColor: '#303743',
                      borderRadius: '3px',
                      fontSize: '11px',
                    }}
                  />
                  <Bar dataKey="score" fill="#2585D6" radius={[2, 2, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        <div className="grid md:grid-cols-3 gap-3">
          <div className="term-surface p-3 space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider text-[#26A69A]">Strengths</p>
            <ul className="space-y-1.5 text-xs text-[#E6EAF0]">
              {report.strengths.map((s) => (
                <li key={s} className="p-2 bg-[#101318] border border-[#303743] rounded-[3px]">{s}</li>
              ))}
            </ul>
          </div>
          <div className="term-surface p-3 space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider text-[#EF5350]">Weaknesses</p>
            <ul className="space-y-1.5 text-xs text-[#E6EAF0]">
              {report.weaknesses.map((w) => (
                <li key={w} className="p-2 bg-[#101318] border border-[#303743] rounded-[3px]">{w}</li>
              ))}
            </ul>
          </div>
          <div className="term-surface p-3 space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider text-[#2585D6]">
              Actionable Suggestions
            </p>
            <ul className="space-y-1.5 text-xs text-[#E6EAF0]">
              {report.suggestions.map((sg) => (
                <li key={sg} className="p-2 bg-[#101318] border border-[#303743] rounded-[3px]">{sg}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </TerminalShell>
  );
};
