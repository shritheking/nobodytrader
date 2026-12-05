import React, { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  MessageSquare,
  Radio,
  Trophy,
  BrainCircuit,
  GraduationCap,
  Calculator,
  ShieldCheck,
  LogOut,
  Menu,
  X,
  ExternalLink,
  Sparkles,
} from 'lucide-react';
import { BrandLogo } from '../common/BrandLogo';
import { usePlatform } from '../../context/PlatformContext';

interface AppShellProps {
  children: React.ReactNode;
  title: string;
  subtitle?: string;
}

export const AppShell: React.FC<AppShellProps> = ({ children, title, subtitle }) => {
  const { currentUser, logout, loginAsDemoRole } = usePlatform();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const navigate = useNavigate();

  const memberNav = [
    { to: '/app', label: 'Dashboard', icon: LayoutDashboard, end: true },
    { to: '/app/community', label: 'Community Hub', icon: MessageSquare },
    { to: '/app/sessions', label: 'Live Sessions', icon: Radio },
    { to: '/app/arena', label: 'Funded Arena (Sim)', icon: Trophy },
    { to: '/app/ai-analyst', label: 'AI Performance', icon: BrainCircuit },
    { to: '/app/academy', label: 'Learning Academy', icon: GraduationCap },
    { to: '/app/tools', label: 'Trading Tools', icon: Calculator },
  ];

  const handleLogout = () => {
    logout();
    navigate('/');
  };

  const SidebarContent = () => (
    <div className="flex flex-col h-full">
      <div className="p-4 border-b border-slate-800/80">
        <BrandLogo size="sm" showTagline to="/" />
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        <p className="px-3 pb-1.5 text-[10px] font-semibold tracking-widest uppercase text-slate-500">
          Trader Ecosystem
        </p>
        {memberNav.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={() => setSidebarOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all ${
                  isActive
                    ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30 shadow-[0_0_15px_-5px_rgba(29,116,245,0.4)]'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50 border border-transparent'
                }`
              }
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}

        {currentUser?.role === 'admin' && (
          <div className="pt-4 mt-4 border-t border-slate-800/80">
            <p className="px-3 pb-1.5 text-[10px] font-semibold tracking-widest uppercase text-violet-400">
              Owner Controls
            </p>
            <NavLink
              to="/admin"
              onClick={() => setSidebarOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all ${
                  isActive
                    ? 'bg-violet-500/15 text-violet-300 border border-violet-500/30'
                    : 'text-slate-300 hover:text-white hover:bg-slate-800/60 border border-transparent'
                }`
              }
            >
              <ShieldCheck className="w-4 h-4 shrink-0 text-violet-400" />
              <span>Admin Control Center</span>
            </NavLink>
          </div>
        )}
      </div>

      {/* Demo Role Quick Switcher */}
      <div className="p-3 border-t border-slate-800/80 space-y-2.5 bg-[#080B12]/70">
        <div className="px-2 py-2 rounded-xl bg-[#0D111B] border border-slate-800">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-sky-400 flex items-center gap-1">
              <Sparkles className="w-3 h-3" /> Demo Role Switch
            </span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
              {currentUser?.tier ?? 'Visitor'}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              onClick={() => {
                loginAsDemoRole('member');
                navigate('/app');
              }}
              className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold transition ${
                currentUser?.role === 'member'
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                  : 'bg-slate-800/70 text-slate-400 hover:text-white'
              }`}
            >
              Member
            </button>
            <button
              onClick={() => {
                loginAsDemoRole('admin');
                navigate('/admin');
              }}
              className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold transition ${
                currentUser?.role === 'admin'
                  ? 'bg-violet-500/20 text-violet-300 border border-violet-500/40'
                  : 'bg-slate-800/70 text-slate-400 hover:text-white'
              }`}
            >
              Admin
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between px-1">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-white truncate">{currentUser?.name}</p>
            <p className="text-[11px] text-slate-500 truncate">{currentUser?.email}</p>
          </div>
          <button
            onClick={handleLogout}
            className="p-2 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition"
            title="Sign out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#080B12] text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-800/80 bg-[#0D111B]/95 sticky top-0 h-screen">
        <SidebarContent />
      </aside>

      {/* Mobile Drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => setSidebarOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-[#0D111B] border-r border-slate-800 h-full z-10">
            <button
              onClick={() => setSidebarOpen(false)}
              className="absolute top-4 right-3 p-1.5 rounded-lg text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
            <SidebarContent />
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-16 border-b border-slate-800/80 bg-[#080B12]/85 backdrop-blur-xl px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 rounded-xl border border-slate-800 text-slate-300 hover:text-white"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold text-white truncate">{title}</h1>
              {subtitle && (
                <p className="text-xs text-slate-400 truncate hidden sm:block">{subtitle}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <Link
              to="/"
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 bg-[#0D111B] border border-slate-800 hover:border-sky-500/40 hover:text-white transition"
            >
              Public Site <ExternalLink className="w-3.5 h-3.5" />
            </Link>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              DEMO TERMINAL
            </span>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
};
