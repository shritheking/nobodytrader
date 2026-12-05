import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, KeyRound, ShieldCheck, UserCheck } from 'lucide-react';
import { BrandLogo } from '../components/common/BrandLogo';
import { usePlatform } from '../context/PlatformContext';
import { DEMO_CREDENTIALS } from '../data/mockData';

export const LoginPage: React.FC = () => {
  const { loginWithCredentials, loginAsDemoRole } = usePlatform();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const res = loginWithCredentials(email, password);
    if (!res.ok) {
      setError(res.error ?? 'Authentication failed');
      return;
    }
    navigate(email.trim().toLowerCase() === DEMO_CREDENTIALS.admin.email ? '/admin' : '/app');
  };

  const quickLogin = (role: 'member' | 'admin') => {
    loginAsDemoRole(role);
    navigate(role === 'admin' ? '/admin' : '/app');
  };

  return (
    <div className="min-h-screen bg-[#101318] text-[#E6EAF0] flex flex-col justify-center items-center p-4">
      <div className="w-full max-w-md space-y-3">
        <div className="flex items-center justify-between text-xs">
          <Link to="/" className="inline-flex items-center gap-1.5 text-[#929BA8] hover:text-[#E6EAF0]">
            <ArrowLeft className="w-3.5 h-3.5" /> Return to Terminal
          </Link>
          <span className="font-mono text-[11px] text-[#929BA8]">AUTH GATEWAY</span>
        </div>

        <div className="term-panel p-6 space-y-5">
          <div className="flex items-center gap-3 pb-4 border-b border-[#303743]">
            <BrandLogo size="md" showText={false} to="" />
            <div>
              <h1 className="text-base font-bold tracking-wider text-[#E6EAF0]">
                MR <span className="text-[#2585D6]">NOBODY</span> TRADER
              </h1>
              <p className="text-[10px] font-mono tracking-[0.2em] text-[#929BA8] uppercase">
                OWN YOUR TOMORROW
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            {error && (
              <div className="p-2.5 bg-[#EF5350]/10 border border-[#EF5350]/40 rounded-[3px] text-xs text-[#EF5350]">
                {error}
              </div>
            )}
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="trader@mrnobodytrader.com"
                className="term-input"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                className="term-input"
              />
            </div>
            <button type="submit" className="term-btn-primary w-full py-2">
              <KeyRound className="w-3.5 h-3.5" /> Sign In
            </button>
          </form>

          <div className="pt-4 border-t border-[#303743] space-y-2.5">
            <p className="text-[10px] font-mono uppercase tracking-wider text-[#929BA8]">
              Demo Credentials (Local Simulation)
            </p>

            <div className="p-2.5 bg-[#101318] border border-[#303743] rounded-[3px] flex items-center justify-between gap-2">
              <div className="text-[11px] font-mono">
                <p className="text-[#E6EAF0] font-semibold flex items-center gap-1 font-sans">
                  <UserCheck className="w-3.5 h-3.5 text-[#2585D6]" /> Member (Premium)
                </p>
                <p className="text-[#929BA8]">{DEMO_CREDENTIALS.member.email}</p>
                <p className="text-[#929BA8]">Pass: {DEMO_CREDENTIALS.member.password}</p>
              </div>
              <button type="button" onClick={() => quickLogin('member')} className="term-btn-primary text-[11px]">
                Sign In
              </button>
            </div>

            <div className="p-2.5 bg-[#101318] border border-[#303743] rounded-[3px] flex items-center justify-between gap-2">
              <div className="text-[11px] font-mono">
                <p className="text-[#E6EAF0] font-semibold flex items-center gap-1 font-sans">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#26A69A]" /> Administrator
                </p>
                <p className="text-[#929BA8]">{DEMO_CREDENTIALS.admin.email}</p>
                <p className="text-[#929BA8]">Pass: {DEMO_CREDENTIALS.admin.password}</p>
              </div>
              <button type="button" onClick={() => quickLogin('admin')} className="term-btn-secondary text-[11px]">
                Sign In
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
