import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, KeyRound, ShieldCheck, UserPlus } from 'lucide-react';
import { BrandLogo } from '../components/common/BrandLogo';
import { usePlatform } from '../context/PlatformContext';

export const LoginPage: React.FC = () => {
  const { login, signup } = usePlatform();
  const navigate = useNavigate();

  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    const res =
      mode === 'login'
        ? await login(email, password)
        : await signup(name, email, password);
    setBusy(false);
    if (!res.ok || !res.user) {
      setError(res.message ?? 'Authentication failed. Please try again.');
      return;
    }
    navigate(res.user.role === 'admin' ? '/admin' : '/app');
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

          <div className="grid grid-cols-2 gap-1 p-1 bg-[#101318] border border-[#303743] rounded-lg">
            {(['login', 'signup'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => { setMode(m); setError(''); }}
                className={`py-2 rounded-md text-xs font-bold ${
                  mode === m ? 'bg-[#2585D6] text-white' : 'text-[#929BA8] hover:text-[#E6EAF0]'
                }`}
              >
                {m === 'login' ? 'Sign In' : 'Create Account'}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            {error && (
              <div className="p-2.5 bg-[#EF5350]/10 border border-[#EF5350]/40 rounded-[3px] text-xs text-[#EF5350]">
                {error}
              </div>
            )}
            {mode === 'signup' && (
              <div>
                <label className="block text-[11px] text-[#929BA8] mb-1">Full name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                  autoComplete="name"
                  className="term-input"
                />
              </div>
            )}
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                className="term-input"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                className="term-input"
              />
            </div>
            <button type="submit" disabled={busy} className="term-btn-primary w-full py-2 disabled:opacity-60">
              {mode === 'login' ? <KeyRound className="w-3.5 h-3.5" /> : <UserPlus className="w-3.5 h-3.5" />}
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign In' : 'Create Account'}
            </button>
          </form>

          <p className="flex items-start gap-2 text-[11px] leading-relaxed text-[#929BA8] pt-1">
            <ShieldCheck className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[#26A69A]" />
            Accounts are stored on the Nobody Trader backend with hashed passwords.
            Admin access is granted only to allowlisted admin emails configured on the server.
          </p>
        </div>
      </div>
    </div>
  );
};
