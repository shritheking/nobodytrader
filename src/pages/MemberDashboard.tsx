import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { TerminalShell } from '../components/layout/TerminalShell';
import { usePlatform } from '../context/PlatformContext';
import { generateSimulatedAIReport } from '../services/ai/analystService';

export const MemberDashboard: React.FC = () => {
  const { currentUser, sessions, announcements, courses, challenges, activeChallengeId, trades } =
    usePlatform();

  const activeChallenge =
    challenges.find((c) => c.id === activeChallengeId) ?? challenges[0];

  const challengeTrades = useMemo(
    () => trades.filter((t) => t.challengeId === activeChallenge.id),
    [trades, activeChallenge.id]
  );

  const stats = useMemo(() => {
    const netPnl = challengeTrades.reduce((s, t) => s + t.pnl, 0);
    const equity = activeChallenge.accountSize + netPnl;
    const wins = challengeTrades.filter((t) => t.pnl > 0);
    const losses = challengeTrades.filter((t) => t.pnl < 0);
    const winRate = challengeTrades.length ? (wins.length / challengeTrades.length) * 100 : 0;
    const grossProfit = wins.reduce((s, t) => s + t.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 3.0 : 0;
    const latestTrade = challengeTrades[0];
    const dailyPnl = latestTrade ? latestTrade.pnl : 0;
    const avgRisk = challengeTrades.length
      ? challengeTrades.reduce((s, t) => s + t.riskPercent, 0) / challengeTrades.length
      : 0;

    return { netPnl, equity, winRate, profitFactor, dailyPnl, avgRisk };
  }, [challengeTrades, activeChallenge.accountSize]);

  const totalLessons = courses.reduce((s, c) => s + c.lessons.length, 0);
  const completedLessons = courses.reduce(
    (s, c) => s + c.lessons.filter((l) => l.completed).length,
    0
  );
  const learningPct = totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 100) : 0;

  const aiReport = useMemo(
    () => generateSimulatedAIReport(challengeTrades, activeChallenge),
    [challengeTrades, activeChallenge]
  );

  return (
    <TerminalShell>
      <div className="space-y-3">
        {/* Compact Account Strip */}
        <div className="term-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3 text-xs">
            <span className="font-bold text-[#E6EAF0]">{currentUser?.name}</span>
            <span className="font-mono text-[11px] px-1.5 py-0.5 bg-[#1D222B] border border-[#303743] text-[#2585D6]">
              {currentUser?.tier}
            </span>
            <span className="text-[#929BA8] hidden sm:inline">
              Active Evaluation: {activeChallenge.name}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Link to="/charts" className="term-btn-secondary text-[11px]">Open Charts</Link>
            <Link to="/app/arena" className="term-btn-primary text-[11px]">Practice Arena</Link>
          </div>
        </div>

        {/* 6-Column Institutional KPI Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {[
            {
              label: 'Account Balance',
              value: `$${activeChallenge.accountSize.toLocaleString()}`,
              color: 'text-[#E6EAF0]',
            },
            {
              label: 'Current Equity (Sim)',
              value: `$${stats.equity.toLocaleString()}`,
              color: stats.netPnl >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]',
            },
            {
              label: 'Latest Session P&L',
              value:
                stats.dailyPnl >= 0
                  ? `+$${stats.dailyPnl.toLocaleString()}`
                  : `-$${Math.abs(stats.dailyPnl).toLocaleString()}`,
              color: stats.dailyPnl >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]',
            },
            {
              label: 'Win Rate',
              value: `${stats.winRate.toFixed(1)}%`,
              color: 'text-[#E6EAF0]',
            },
            {
              label: 'Profit Factor',
              value: stats.profitFactor.toFixed(2),
              color: 'text-[#2585D6]',
            },
            {
              label: 'Avg Risk Exposure',
              value: `${stats.avgRisk.toFixed(2)}% / trade`,
              color: stats.avgRisk <= activeChallenge.maxRiskPerTradePct ? 'text-[#26A69A]' : 'text-[#EF5350]',
            },
          ].map((kpi) => (
            <div key={kpi.label} className="term-panel p-2.5">
              <p className="text-[10px] uppercase tracking-wider text-[#929BA8]">{kpi.label}</p>
              <p className={`text-sm sm:text-base font-mono font-bold mt-1 ${kpi.color}`}>
                {kpi.value}
              </p>
            </div>
          ))}
        </div>

        {/* Main Workspace Grid */}
        <div className="grid lg:grid-cols-12 gap-3">
          {/* Recent Activity / Trade Ledger */}
          <div className="lg:col-span-8 term-surface flex flex-col">
            <div className="px-3 py-2 border-b border-[#303743] flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
                Recent Simulated Trade Activity
              </span>
              <Link to="/app/arena" className="text-[11px] font-mono text-[#2585D6] hover:underline">
                Full Journal →
              </Link>
            </div>
            <div className="overflow-x-auto">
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
                    <th className="term-table-th">Session</th>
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
                      <td className="term-table-td text-[#929BA8]">{t.session}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Right Stack: AI Score + Learning Progress */}
          <div className="lg:col-span-4 space-y-3">
            <div className="term-surface p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
                  AI Analyst Score (Simulated)
                </span>
                <Link to="/app/ai-analyst" className="text-[11px] font-mono text-[#2585D6] hover:underline">
                  Report →
                </Link>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-mono font-bold text-[#2585D6]">
                  {aiReport.overallScore}
                </span>
                <span className="text-xs font-mono text-[#929BA8]">/ 100</span>
              </div>
              <p className="text-[11px] text-[#929BA8]">{aiReport.riskAssessment}</p>
            </div>

            <div className="term-surface p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
                  Academy Progress
                </span>
                <span className="text-xs font-mono text-[#26A69A]">{learningPct}%</span>
              </div>
              <div className="w-full h-1.5 bg-[#101318] border border-[#303743] overflow-hidden">
                <div className="h-full bg-[#2585D6]" style={{ width: `${learningPct}%` }} />
              </div>
              <p className="text-[11px] text-[#929BA8]">
                {completedLessons} of {totalLessons} modules completed
              </p>
              <Link to="/app/academy" className="inline-block text-[11px] font-mono text-[#2585D6] hover:underline">
                Resume Curriculum →
              </Link>
            </div>
          </div>
        </div>

        {/* Bottom Row: Upcoming Live Sessions + Announcements */}
        <div className="grid lg:grid-cols-2 gap-3">
          <div className="term-surface">
            <div className="px-3 py-2 border-b border-[#303743] flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
                Upcoming &amp; Demo Sessions
              </span>
              <Link to="/app/sessions" className="text-[11px] font-mono text-[#2585D6] hover:underline">
                Schedule →
              </Link>
            </div>
            <table className="w-full text-left border-collapse">
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id} className="hover:bg-[#1D222B]">
                    <td className="term-table-td font-semibold">{s.title}</td>
                    <td className="term-table-td font-mono text-[#929BA8] whitespace-nowrap">
                      {s.scheduledAt}
                    </td>
                    <td className="term-table-td font-mono text-[10px] text-[#2585D6] whitespace-nowrap">
                      {s.status.replace('_', ' ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="term-surface">
            <div className="px-3 py-2 border-b border-[#303743]">
              <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
                Desk Announcements
              </span>
            </div>
            <div className="divide-y divide-[#303743]/60">
              {announcements.map((a) => (
                <div key={a.id} className="px-3 py-2 text-xs">
                  <div className="flex items-center justify-between text-[10px] font-mono text-[#929BA8]">
                    <span className="text-[#2585D6]">{a.category.toUpperCase()}</span>
                    <span>{a.createdAt}</span>
                  </div>
                  <p className="font-semibold text-[#E6EAF0] mt-0.5">{a.title}</p>
                  <p className="text-[11px] text-[#929BA8]">{a.body}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </TerminalShell>
  );
};
