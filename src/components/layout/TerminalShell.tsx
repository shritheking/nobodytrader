import React, { useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Bell,
  CandlestickChart,
  ChevronDown,
  GraduationCap,
  Home,
  Menu,
  Radio,
  User,
  Wrench,
  X,
} from 'lucide-react';
import { BrandLogo } from '../common/BrandLogo';
import { usePlatform } from '../../context/PlatformContext';
import { WATCHLIST_SYMBOLS } from '../../data/marketSampleData';

interface TerminalShellProps {
  children: React.ReactNode;
  activeSymbol?: string;
  onSelectSymbol?: (sym: string) => void;
  fullBleed?: boolean;
}

export const TerminalShell: React.FC<TerminalShellProps> = ({
  children,
  activeSymbol = 'EUR/USD',
  onSelectSymbol,
  fullBleed = false,
}) => {
  const { currentUser, announcements, logout, loginAsDemoRole } = usePlatform();
  const navigate = useNavigate();
  const location = useLocation();

  const [moreOpen, setMoreOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [mobileWatchlistOpen, setMobileWatchlistOpen] = useState(false);

  const desktopPrimary = [
    { to: '/', label: 'Home', end: true },
    { to: '/charts', label: 'Analysis' },
    { to: '/academy', label: 'Academy' },
    { to: '/tools', label: 'Tools' },
    { to: '/sessions', label: 'Sessions' },
    { to: '/scam-alert', label: 'Scam Alert' },
    { to: '/profile', label: 'Profile' },
  ];

  const mobileBottom = [
    { to: '/', label: 'Home', icon: Home, end: true },
    { to: '/charts', label: 'Analysis', icon: CandlestickChart },
    { to: '/academy', label: 'Academy', icon: GraduationCap },
    { to: '/tools', label: 'Tools', icon: Wrench },
    { to: '/sessions', label: 'Sessions', icon: Radio },
    { to: '/profile', label: 'Profile', icon: User },
  ];

  const extraLinks = [
    { to: '/community', label: 'Community Hub' },
    { to: '/arena', label: 'Practice Arena (Sim)' },
    { to: '/ai-analyst', label: 'AI Performance Analyst' },
    { to: '/scam-alert', label: 'Scam Alert & Verify' },
    ...(currentUser?.role === 'admin' ? [{ to: '/admin', label: 'Admin Control Center' }] : []),
  ];

  const handleRoleSwitch = (target: 'visitor' | 'member' | 'admin') => {
    if (target === 'visitor') {
      logout();
      navigate('/');
      return;
    }
    loginAsDemoRole(target);
    navigate(target === 'admin' ? '/admin' : location.pathname === '/admin' ? '/' : location.pathname);
  };

  return (
    <div className="min-h-screen bg-[#08090B] text-[#F5F5F5] flex flex-col pb-[calc(64px+env(safe-area-inset-bottom,0px))] lg:pb-0">
      {/* TOP NAVIGATION (DESKTOP & COMPACT MOBILE) */}
      <header className="sticky top-0 z-40 h-14 bg-[#111318]/95 backdrop-blur-md border-b border-[#292D35] px-2.5 sm:px-5">
        <div className="max-w-[1440px] mx-auto h-full flex items-center justify-between gap-1.5 sm:gap-2">
          {/* Left: Brand Logo */}
          <div className="flex items-center gap-2 min-w-0 shrink-0">
            <BrandLogo size="xs" showTagline={false} to="/" />
          </div>

          {/* Center: Desktop Primary Navigation */}
          <nav className="hidden lg:flex items-center gap-1">
            {desktopPrimary.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                    isActive
                      ? 'bg-[#3987E8]/15 text-[#3987E8] border border-[#3987E8]/40'
                      : 'text-[#9297A1] hover:text-[#F5F5F5] hover:bg-[#171A20] border border-transparent'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}

            {/* Desktop Dropdown for Ecosystem Modules */}
            <div className="relative">
              <button
                onClick={() => setMoreOpen((v) => !v)}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold text-[#9297A1] hover:text-[#F5F5F5] hover:bg-[#171A20] whitespace-nowrap"
              >
                <span>Ecosystem</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
              {moreOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setMoreOpen(false)} />
                  <div className="absolute right-0 mt-1.5 w-52 bg-[#171A20] border border-[#292D35] rounded-lg shadow-xl py-1 z-20">
                    {extraLinks.map((ex) => (
                      <Link
                        key={ex.to}
                        to={ex.to}
                        onClick={() => setMoreOpen(false)}
                        className="block px-3.5 py-2 text-xs font-medium text-[#F5F5F5] hover:bg-[#111318] hover:text-[#3987E8]"
                      >
                        {ex.label}
                      </Link>
                    ))}
                    <div className="xl:hidden mt-1 pt-1 border-t border-[#292D35] px-3 py-1.5 flex gap-1">
                      <button onClick={() => { setMoreOpen(false); handleRoleSwitch('visitor'); }} className="flex-1 py-1 text-[10px] rounded bg-[#111318] border border-[#292D35]">Visitor</button>
                      <button onClick={() => { setMoreOpen(false); handleRoleSwitch('member'); }} className="flex-1 py-1 text-[10px] rounded bg-[#111318] border border-[#292D35]">Member</button>
                      <button onClick={() => { setMoreOpen(false); handleRoleSwitch('admin'); }} className="flex-1 py-1 text-[10px] rounded bg-[#111318] border border-[#292D35]">Admin</button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </nav>

          {/* Right: Controls */}
          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            {/* Mobile Market Selector */}
            <button
              onClick={() => setMobileWatchlistOpen(true)}
              className="lg:hidden inline-flex items-center gap-1 px-2 min-h-[36px] rounded-lg text-[10px] sm:text-[11px] font-mono bg-[#171A20] border border-[#292D35] text-[#F5F5F5]"
            >
              <Activity className="w-3 h-3 text-[#20B99A]" /> {activeSymbol}
            </button>

            {/* Notifications Bell */}
            <div className="relative">
              <button
                onClick={() => setNotifOpen((v) => !v)}
                className="p-1.5 min-w-[36px] min-h-[36px] rounded-lg bg-[#171A20] border border-[#292D35] text-[#9297A1] hover:text-[#F5F5F5] flex items-center justify-center relative"
                aria-label="Notifications"
              >
                <Bell className="w-4 h-4" />
                <span className="w-1.5 h-1.5 rounded-full bg-[#3987E8] absolute top-2 right-2" />
              </button>
              {notifOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setNotifOpen(false)} />
                  <div className="absolute right-0 mt-2 w-72 max-w-[90vw] bg-[#171A20] border border-[#292D35] rounded-lg shadow-xl p-3 z-20 space-y-2">
                    <p className="text-xs font-bold text-[#F5F5F5]">Desk Notifications</p>
                    {announcements.slice(0, 3).map((a) => (
                      <div key={a.id} className="p-2 bg-[#111318] border border-[#292D35] rounded text-xs">
                        <p className="font-semibold text-[#F5F5F5]">{a.title}</p>
                        <p className="text-[11px] text-[#9297A1] mt-0.5">{a.createdAt}</p>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Mobile & Tablet Overflow Menu */}
            <div className="relative lg:hidden">
              <button
                onClick={() => setMoreOpen((v) => !v)}
                className="p-1.5 min-w-[36px] min-h-[36px] rounded-lg bg-[#171A20] border border-[#292D35] text-[#9297A1] hover:text-[#F5F5F5] flex items-center justify-center"
                aria-label="More navigation"
              >
                <Menu className="w-4 h-4" />
              </button>
              {moreOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setMoreOpen(false)} />
                  <div className="absolute right-0 mt-2 w-56 bg-[#171A20] border border-[#292D35] rounded-lg shadow-xl py-1.5 z-20">
                    {extraLinks.map((ex) => (
                      <Link
                        key={ex.to}
                        to={ex.to}
                        onClick={() => setMoreOpen(false)}
                        className="flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium text-[#F5F5F5] hover:bg-[#111318]"
                      >
                        {ex.to === '/scam-alert' && <AlertTriangle className="w-3.5 h-3.5 text-[#E05D66]" />}
                        <span>{ex.label}</span>
                      </Link>
                    ))}
                    <div className="mt-1 pt-1 border-t border-[#292D35] px-3 py-1.5 flex gap-1">
                      <button onClick={() => { setMoreOpen(false); handleRoleSwitch('visitor'); }} className="flex-1 py-1 text-[10px] rounded bg-[#111318] border border-[#292D35]">Visitor</button>
                      <button onClick={() => { setMoreOpen(false); handleRoleSwitch('member'); }} className="flex-1 py-1 text-[10px] rounded bg-[#111318] border border-[#292D35]">Member</button>
                      <button onClick={() => { setMoreOpen(false); handleRoleSwitch('admin'); }} className="flex-1 py-1 text-[10px] rounded bg-[#111318] border border-[#292D35]">Admin</button>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Desktop Demo Role Switcher (xl+ in header; available in dropdown on lg) */}
            <div className="hidden xl:flex items-center border border-[#292D35] rounded-lg bg-[#08090B] overflow-hidden text-[11px] font-mono">
              <button
                onClick={() => handleRoleSwitch('visitor')}
                className={`px-2.5 py-1.5 ${
                  !currentUser ? 'bg-[#3987E8] text-white' : 'text-[#9297A1] hover:text-[#F5F5F5]'
                }`}
              >
                Visitor
              </button>
              <button
                onClick={() => handleRoleSwitch('member')}
                className={`px-2.5 py-1.5 border-l border-[#292D35] ${
                  currentUser?.role === 'member'
                    ? 'bg-[#3987E8] text-white'
                    : 'text-[#9297A1] hover:text-[#F5F5F5]'
                }`}
              >
                Member
              </button>
              <button
                onClick={() => handleRoleSwitch('admin')}
                className={`px-2.5 py-1.5 border-l border-[#292D35] ${
                  currentUser?.role === 'admin'
                    ? 'bg-[#3987E8] text-white'
                    : 'text-[#9297A1] hover:text-[#F5F5F5]'
                }`}
              >
                Admin
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* MAIN CONTENT */}
      <main
        className={
          fullBleed
            ? 'flex-1 flex flex-col min-h-0'
            : 'flex-1 p-3 sm:p-5 max-w-[1440px] w-full mx-auto min-w-0'
        }
      >
        {children}
      </main>

      {/* MOBILE SLIDE-OUT WATCHLIST DRAWER */}
      {mobileWatchlistOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div className="fixed inset-0 bg-black/75" onClick={() => setMobileWatchlistOpen(false)} />
          <div className="relative w-72 max-w-[85vw] bg-[#111318] border-r border-[#292D35] h-full z-10 flex flex-col">
            <div className="px-4 py-3 border-b border-[#292D35] flex items-center justify-between">
              <span className="text-xs font-bold text-[#F5F5F5]">Market Watch (Sample)</span>
              <button
                onClick={() => setMobileWatchlistOpen(false)}
                className="p-2 text-[#9297A1] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="divide-y divide-[#292D35]/70 overflow-y-auto flex-1">
              {WATCHLIST_SYMBOLS.map((s) => (
                <button
                  key={s.symbol}
                  onClick={() => {
                    onSelectSymbol?.(s.symbol);
                    setMobileWatchlistOpen(false);
                    navigate('/charts');
                  }}
                  className={`w-full px-4 py-3 flex items-center justify-between text-left min-h-[48px] ${
                    activeSymbol === s.symbol ? 'bg-[#3987E8]/15' : 'hover:bg-[#171A20]'
                  }`}
                >
                  <div>
                    <p className="text-xs font-bold text-[#F5F5F5]">{s.symbol}</p>
                    <p className="text-[11px] text-[#9297A1]">{s.market}</p>
                  </div>
                  <div className="text-right font-mono">
                    <p className="text-xs text-[#F5F5F5]">{s.basePrice.toFixed(s.precision)}</p>
                    <p className="text-[11px] text-[#9297A1]">{s.spread}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* MOBILE & TABLET FIXED BOTTOM NAVIGATION (<1024px) */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-[#111318]/95 backdrop-blur-md border-t border-[#292D35] pb-safe">
        <div className="grid grid-cols-6 h-16">
          {mobileBottom.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.label}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `flex flex-col items-center justify-center gap-0.5 min-h-[44px] text-[10px] font-semibold transition-colors ${
                    isActive ? 'text-[#3987E8]' : 'text-[#9297A1]'
                  }`
                }
              >
                <Icon className="w-4 h-4" />
                <span className="truncate max-w-full px-0.5">{item.label}</span>
              </NavLink>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
