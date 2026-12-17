import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BarChart2,
  BrainCircuit,
  CandlestickChart,
  GraduationCap,
  MessageSquare,
  Radio,
  ShieldAlert,
  Trophy,
} from 'lucide-react';
import { TerminalShell } from '../components/layout/TerminalShell';
import { BrandLogo } from '../components/common/BrandLogo';
import { usePlatform } from '../context/PlatformContext';
import { WATCHLIST_SYMBOLS } from '../data/marketSampleData';
import { SymbolBadge } from '../components/common/SymbolBadge';
import { useLiveQuotes } from '../services/market/useLiveQuotes';
import { generateSimulatedAIReport } from '../services/ai/analystService';

const EVOLUTION_TIMELINE = [
  { era: 'Stage 01', title: 'Retail Indicators', desc: 'Lagging moving-average crossovers and retail S/R traps.' },
  { era: 'Stage 02', title: 'Market Structure & Liquidity', desc: 'Understanding BOS, CHoCH, inducement, and stop hunts.' },
  { era: 'Stage 03', title: 'ICT Killzones & Orderflow', desc: 'Time-and-price alignment across Asia, London, and NY.' },
  { era: 'Stage 04', title: 'Risk-First Prop Discipline', desc: 'Strict 0.5%–1.0% risk, journaling, and AI performance audits.' },
];

export const HomePage: React.FC = () => {
  const {
    currentUser,
    sessions,
    courses,
    announcements,
    challenges,
    activeChallengeId,
    trades,
  } = usePlatform();
  const { quotes, fetchedAtIst, live: quotesLive } = useLiveQuotes();

  const activeChallenge =
    challenges.find((c) => c.id === activeChallengeId) ?? challenges[0];
  const challengeTrades = useMemo(
    () => trades.filter((t) => t.challengeId === activeChallenge.id),
    [trades, activeChallenge.id]
  );

  const netPnl = challengeTrades.reduce((s, t) => s + t.pnl, 0);
  const equity = activeChallenge.accountSize + netPnl;
  const wins = challengeTrades.filter((t) => t.pnl > 0);
  const winRate = challengeTrades.length ? (wins.length / challengeTrades.length) * 100 : 0;

  const aiReport = useMemo(
    () => generateSimulatedAIReport(challengeTrades, activeChallenge),
    [challengeTrades, activeChallenge]
  );

  return (
    <TerminalShell>
      <div className="space-y-8 sm:space-y-12" data-enter>
        {/* 1. EDITORIAL HERO + INTERACTIVE MARKET OVERVIEW */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center pt-2">
          <div className="lg:col-span-7 space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#111318] border border-[#292D35] text-xs font-medium text-[#9297A1]">
              <span className="w-2 h-2 rounded-full bg-[#20B99A]" />
              <span>MR NOBODY TRADER • OWN YOUR TOMORROW</span>
            </div>

            <h1 className="fluid-h1 grad-text">
              Trade Smart. Master Your Risk. Build Consistency.
            </h1>

            <p className="text-sm sm:text-base text-[#9297A1] max-w-2xl leading-relaxed">
              Institutional Forex, Smart Money Concepts, ICT, and Indian market education —
              combining TradingView charts, risk calculators, WebRTC live classrooms, funded
              challenge simulations, and AI diagnostics.
            </p>

            <div className="flex flex-col sm:flex-row gap-3 pt-1">
              <Link to="/charts" className="term-btn-primary w-full sm:w-auto">
                Open Analysis Terminal <ArrowRight className="w-4 h-4" />
              </Link>
              <Link to="/arena" className="term-btn-secondary w-full sm:w-auto">
                Funded Practice Arena (Sim)
              </Link>
            </div>
          </div>

          {/* Interactive Market Overview + Simulated Snapshot */}
          <div className="lg:col-span-5 term-surface p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-[#292D35] pb-3">
              <span className="text-xs font-bold text-[#F5F5F5]">
                {quotesLive ? `Market Overview · Near-live${fetchedAtIst ? ` · ${fetchedAtIst}` : ''}` : 'Market Overview · Quotes offline'}
              </span>
              <span className="text-[11px] font-mono text-[#9297A1]">
                {currentUser ? `${currentUser.tier} Member` : 'Visitor'}
              </span>
            </div>

            <div className="divide-y divide-[#292D35]/70">
              {WATCHLIST_SYMBOLS.slice(0, 4).map((s) => (
                <Link
                  key={s.symbol}
                  to="/charts"
                  className="py-2.5 flex items-center justify-between hover:bg-[#171A20] px-2 -mx-2 rounded transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <SymbolBadge symbol={s.symbol} size={22} />
                    <div>
                      <p className="text-xs font-bold text-[#F5F5F5]">{s.symbol}</p>
                      <p className="text-[11px] text-[#9297A1]">{s.session}</p>
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <p className="text-xs font-bold text-[#F5F5F5]">
                      {(quotes[s.quoteTicker]?.close ?? s.basePrice).toFixed(s.precision)}
                    </p>
                    <p className={`text-[11px] ${(quotes[s.quoteTicker]?.chp ?? 0) >= 0 ? 'text-[#20B99A]' : 'text-[#E05D66]'}`}>
                      {quotes[s.quoteTicker]?.chp != null
                        ? `${quotes[s.quoteTicker].chp! >= 0 ? '+' : ''}${quotes[s.quoteTicker].chp!.toFixed(2)}%`
                        : s.spread}
                    </p>
                  </div>
                </Link>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2 pt-3 border-t border-[#292D35] font-mono">
              <div className="p-2 bg-[#171A20] border border-[#292D35] rounded">
                <span className="text-[10px] text-[#9297A1] block">Sim Equity</span>
                <span className="text-xs font-bold text-[#F5F5F5]">${equity.toLocaleString()}</span>
              </div>
              <div className="p-2 bg-[#171A20] border border-[#292D35] rounded">
                <span className="text-[10px] text-[#9297A1] block">Win Rate</span>
                <span className="text-xs font-bold text-[#20B99A]">{winRate.toFixed(1)}%</span>
              </div>
              <div className="p-2 bg-[#171A20] border border-[#292D35] rounded">
                <span className="text-[10px] text-[#9297A1] block">AI Score</span>
                <span className="text-xs font-bold text-[#3987E8]">{aiReport.overallScore}/100</span>
              </div>
            </div>
          </div>
        </section>

        {/* 2. HORIZONTALLY SCROLLABLE HISTORICAL TIMELINE */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="fluid-h2 text-[#F5F5F5]">The Evolution of Trading</h2>
            <Link to="/academy" className="text-xs font-semibold text-[#3987E8] hover:underline">
              Explore Academy →
            </Link>
          </div>
          <div className="flex md:grid md:grid-cols-4 gap-3 overflow-x-auto pb-2 md:pb-0">
            {EVOLUTION_TIMELINE.map((step) => (
              <div
                key={step.era}
                className="min-w-[240px] md:min-w-0 term-panel p-4 space-y-1.5 shrink-0"
              >
                <span className="text-[11px] font-mono text-[#3987E8]">{step.era}</span>
                <h3 className="text-sm font-bold text-[#F5F5F5]">{step.title}</h3>
                <p className="text-xs text-[#9297A1] leading-relaxed">{step.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* 3. ECOSYSTEM MODULES */}
        <section className="space-y-3">
          <h2 className="fluid-h2 text-[#F5F5F5]">Platform Ecosystem</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { to: '/charts', label: 'Analysis', sub: 'Candlesticks & TA', icon: CandlestickChart },
              { to: '/academy', label: 'Academy', sub: `${courses.length} Courses`, icon: GraduationCap },
              { to: '/tools', label: 'Tools', sub: '6 Calculators', icon: BarChart2 },
              { to: '/sessions', label: 'Classroom', sub: 'WebRTC Live', icon: Radio },
              { to: '/community', label: 'Community', sub: 'Forex & SMC', icon: MessageSquare },
              { to: '/scam-alert', label: 'Scam Alert', sub: 'Verify Handles', icon: ShieldAlert },
            ].map((m) => {
              const Icon = m.icon;
              return (
                <Link
                  key={m.label}
                  to={m.to}
                  className="term-card-interactive p-3.5 flex flex-col gap-2"
                >
                  <Icon className="w-4 h-4 text-[#3987E8]" />
                  <div>
                    <p className="text-xs font-bold text-[#F5F5F5]">{m.label}</p>
                    <p className="text-[11px] text-[#9297A1]">{m.sub}</p>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>

        {/* 4. FEATURED ACADEMY & UPCOMING LIVE SESSIONS */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 term-surface p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-[#F5F5F5]">Featured Academy Curriculum</h2>
              <Link to="/academy" className="text-xs text-[#3987E8] hover:underline">
                All Courses →
              </Link>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {courses.slice(0, 4).map((c) => (
                <Link
                  key={c.id}
                  to={`/academy/${c.id}`}
                  className="p-3 bg-[#171A20] border border-[#292D35] hover:border-[#3987E8] rounded-lg space-y-1 transition-colors"
                >
                  <span className="text-[10px] font-mono text-[#3987E8]">{c.category}</span>
                  <p className="text-xs font-bold text-[#F5F5F5] line-clamp-2">{c.title}</p>
                  <p className="text-[11px] text-[#9297A1]">
                    {c.level} • {c.totalDuration}
                  </p>
                </Link>
              ))}
            </div>
          </div>

          <div className="lg:col-span-5 term-surface p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-[#F5F5F5]">Upcoming Live Sessions</h2>
              <Link to="/sessions" className="text-xs text-[#3987E8] hover:underline">
                Classroom →
              </Link>
            </div>
            <div className="space-y-2.5">
              {sessions.slice(0, 3).map((s) => (
                <Link
                  key={s.id}
                  to="/sessions"
                  className="block p-3 bg-[#171A20] border border-[#292D35] hover:border-[#3987E8] rounded-lg"
                >
                  <div className="flex items-center justify-between text-[10px] font-mono text-[#9297A1]">
                    <span>{s.category}</span>
                    <span className="text-[#3987E8]">{s.status.replace('_', ' ')}</span>
                  </div>
                  <p className="text-xs font-bold text-[#F5F5F5] mt-1">{s.title}</p>
                  <p className="text-[11px] text-[#9297A1] mt-0.5">{s.scheduledAt}</p>
                </Link>
              ))}
            </div>
          </div>
        </section>

        {/* 5. PRACTICE ARENA, AI ANALYST & ANNOUNCEMENTS */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Link to="/arena" className="term-card-interactive p-4 space-y-2">
            <div className="flex items-center gap-2 text-[#20B99A]">
              <Trophy className="w-4 h-4" />
              <span className="text-xs font-bold">Funded Practice Arena (Sim)</span>
            </div>
            <p className="text-xs text-[#9297A1]">
              Simulate $10K–$100K funded challenges with daily drawdown tracking and rule violation
              detection.
            </p>
          </Link>

          <Link to="/ai-analyst" className="term-card-interactive p-4 space-y-2">
            <div className="flex items-center gap-2 text-[#3987E8]">
              <BrainCircuit className="w-4 h-4" />
              <span className="text-xs font-bold">AI Trader Analysis (Sim)</span>
            </div>
            <p className="text-xs text-[#9297A1]">
              Overall score ({aiReport.overallScore}/100), risk management audit, and weekly
              improvement plans.
            </p>
          </Link>

          <div className="term-surface p-4 space-y-2">
            <span className="text-xs font-bold text-[#F5F5F5] block">Latest Announcement</span>
            <p className="text-xs font-semibold text-[#3987E8]">{announcements[0]?.title}</p>
            <p className="text-xs text-[#9297A1] line-clamp-2">{announcements[0]?.body}</p>
          </div>
        </section>

        {/* 6. MULTI-COLUMN FOOTER */}
        <footer className="pt-8 border-t border-[#292D35] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 text-xs">
          <div className="space-y-2">
            <BrandLogo size="sm" showTagline />
            <p className="text-[#9297A1] leading-relaxed">
              Professional Forex, SMC, ICT &amp; Indian market education, tools, and simulated
              funded practice.
            </p>
          </div>
          <div className="space-y-1.5">
            <p className="font-bold text-[#F5F5F5]">Platform</p>
            <Link to="/charts" className="block text-[#9297A1] hover:text-[#F5F5F5]">Analysis Terminal</Link>
            <Link to="/academy" className="block text-[#9297A1] hover:text-[#F5F5F5]">Learning Academy</Link>
            <Link to="/tools" className="block text-[#9297A1] hover:text-[#F5F5F5]">Trading Calculators</Link>
          </div>
          <div className="space-y-1.5">
            <p className="font-bold text-[#F5F5F5]">Community &amp; Live</p>
            <Link to="/sessions" className="block text-[#9297A1] hover:text-[#F5F5F5]">Live Classroom</Link>
            <Link to="/community" className="block text-[#9297A1] hover:text-[#F5F5F5]">Discussion Rooms</Link>
            <Link to="/arena" className="block text-[#9297A1] hover:text-[#F5F5F5]">Practice Arena (Sim)</Link>
          </div>
          <div className="space-y-1.5">
            <p className="font-bold text-[#F5F5F5]">Trust &amp; Governance</p>
            <Link to="/scam-alert" className="block text-[#9297A1] hover:text-[#F5F5F5]">Scam Alert &amp; Verify</Link>
            <Link to="/profile" className="block text-[#9297A1] hover:text-[#F5F5F5]">Profile &amp; Plans</Link>
            <Link to="/admin" className="block text-[#9297A1] hover:text-[#F5F5F5]">Admin Console</Link>
          </div>
        </footer>
      </div>
    </TerminalShell>
  );
};
