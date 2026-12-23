import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, CreditCard, KeyRound, LogOut, Shield } from 'lucide-react';
import { TerminalShell } from '../components/layout/TerminalShell';
import { usePlatform } from '../context/PlatformContext';
import { generateSimulatedAIReport } from '../services/ai/analystService';
import { initiateCheckout, type CheckoutSessionPreview, type PaymentGateway } from '../services/payments/paymentService';
import type { MembershipPlan } from '../types';

export const ProfilePage: React.FC = () => {
  const {
    currentUser,
    updateCurrentProfile,
    notifications,
    toggleNotification,
    plans,
    challenges,
    activeChallengeId,
    trades,
    loginAsDemoRole,
    logout,
  } = usePlatform();

  const navigate = useNavigate();

  const [name, setName] = useState(currentUser?.name ?? 'Karthik Selvam');
  const [handle, setHandle] = useState(currentUser?.handle ?? '@karthik_fx');
  const [email, setEmail] = useState(currentUser?.email ?? 'trader@mrnobodytrader.com');
  const [experience, setExperience] = useState(currentUser?.experience ?? '1–3 Years');
  const [specialty, setSpecialty] = useState(currentUser?.specialty ?? 'EUR/USD, XAU/USD, NIFTY');
  const [country, setCountry] = useState(currentUser?.country ?? 'India');
  const [lang, setLang] = useState<'English' | 'Tamil' | 'English / Tamil'>(
    currentUser?.preferredLanguage ?? 'English / Tamil'
  );
  const [bio, setBio] = useState(currentUser?.bio ?? '');
  const [formError, setFormError] = useState('');
  const [savedToast, setSavedToast] = useState(false);

  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdMsg, setPwdMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [checkoutPlan, setCheckoutPlan] = useState<MembershipPlan | null>(null);
  const [checkoutPreview, setCheckoutPreview] = useState<CheckoutSessionPreview | null>(null);

  const activeChallenge =
    challenges.find((c) => c.id === activeChallengeId) ?? challenges[0];
  const challengeTrades = useMemo(
    () => trades.filter((t) => t.challengeId === activeChallenge.id),
    [trades, activeChallenge.id]
  );

  const wins = challengeTrades.filter((t) => t.pnl > 0);
  const winRate = challengeTrades.length ? (wins.length / challengeTrades.length) * 100 : 0;
  const netPnl = challengeTrades.reduce((s, t) => s + t.pnl, 0);
  const aiReport = useMemo(
    () => generateSimulatedAIReport(challengeTrades, activeChallenge),
    [challengeTrades, activeChallenge]
  );

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !handle.trim() || !email.includes('@')) {
      setFormError('Valid full name, username, and email are required.');
      return;
    }
    setFormError('');
    updateCurrentProfile({
      name: name.trim(),
      handle: handle.trim(),
      email: email.trim(),
      experience,
      specialty,
      country,
      preferredLanguage: lang,
      bio,
    });
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 2500);
  };

  const handlePasswordUpdate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPwd || newPwd.length < 8) {
      setPwdMsg({ ok: false, text: 'New password must be at least 8 characters.' });
      return;
    }
    if (newPwd !== confirmPwd) {
      setPwdMsg({ ok: false, text: 'Password confirmation does not match.' });
      return;
    }
    setPwdMsg({
      ok: true,
      text: 'Demo password validation passed. Connect Supabase Auth to persist live password changes.',
    });
    setCurrentPwd('');
    setNewPwd('');
    setConfirmPwd('');
  };

  const handleCheckout = async (gw: PaymentGateway) => {
    if (!checkoutPlan) return;
    const res = await initiateCheckout(
      gw,
      checkoutPlan.tier,
      checkoutPlan.monthlyUSD,
      checkoutPlan.monthlyINR
    );
    setCheckoutPreview(res);
  };

  if (!currentUser) {
    return (
      <TerminalShell>
        <div className="term-panel p-6 max-w-md mx-auto space-y-3 text-center">
          <p className="text-sm font-bold text-[#E6EAF0]">Sign in to manage your trader profile</p>
          <div className="flex justify-center gap-2">
            {import.meta.env.DEV && (
              <button onClick={() => loginAsDemoRole('member')} className="term-btn-primary">
                Demo Member
              </button>
            )}
            <Link to="/login" className="term-btn-secondary">
              Login Page
            </Link>
          </div>
        </div>
      </TerminalShell>
    );
  }

  return (
    <TerminalShell>
      <div className="space-y-3">
        {/* Profile Header with Avatar */}
        <div className="term-surface px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-[3px] bg-[#2585D6]/20 border border-[#2585D6] flex items-center justify-center font-mono font-bold text-xs text-[#E6EAF0]">
              {currentUser.avatarInitials}
            </div>
            <div>
              <p className="text-xs font-bold text-[#E6EAF0]">{currentUser.name}</p>
              <p className="text-[10px] font-mono text-[#929BA8]">
                {currentUser.handle} • {currentUser.role.toUpperCase()} • {currentUser.tier}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {currentUser.role === 'admin' ? (
              <Link to="/admin" className="term-btn-primary text-[11px]">
                <Shield className="w-3.5 h-3.5" /> Admin Console
              </Link>
            ) : import.meta.env.DEV ? (
              <button
                onClick={() => {
                  loginAsDemoRole('admin');
                  navigate('/admin');
                }}
                className="term-btn-secondary text-[11px]"
              >
                <Shield className="w-3.5 h-3.5" /> Switch to Admin Demo
              </button>
            ) : null}
            <button
              onClick={() => {
                logout();
                navigate('/login');
              }}
              className="term-btn-secondary text-[11px] text-[#EF5350]"
            >
              <LogOut className="w-3.5 h-3.5" /> Sign Out
            </button>
          </div>
        </div>

        {/* Performance History Summary */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="term-panel p-2.5">
            <span className="text-[10px] uppercase text-[#929BA8] block">Simulated Trades</span>
            <span className="text-base font-mono font-bold text-[#E6EAF0]">{challengeTrades.length}</span>
          </div>
          <div className="term-panel p-2.5">
            <span className="text-[10px] uppercase text-[#929BA8] block">Win Rate (Sim)</span>
            <span className="text-base font-mono font-bold text-[#E6EAF0]">{winRate.toFixed(1)}%</span>
          </div>
          <div className="term-panel p-2.5">
            <span className="text-[10px] uppercase text-[#929BA8] block">Net P&amp;L (Sim)</span>
            <span className={`text-base font-mono font-bold ${netPnl >= 0 ? 'text-[#26A69A]' : 'text-[#EF5350]'}`}>
              {netPnl >= 0 ? `+$${netPnl}` : `-$${Math.abs(netPnl)}`}
            </span>
          </div>
          <div className="term-panel p-2.5">
            <span className="text-[10px] uppercase text-[#929BA8] block">AI Score (Sim)</span>
            <span className="text-base font-mono font-bold text-[#2585D6]">{aiReport.overallScore} / 100</span>
          </div>
        </div>

        <div className="grid lg:grid-cols-12 gap-3">
          {/* Personal & Trader Information */}
          <form onSubmit={handleSave} className="lg:col-span-7 term-surface p-3 space-y-2.5">
            <div className="flex items-center justify-between border-b border-[#303743] pb-2">
              <span className="text-xs font-bold uppercase tracking-wider">Personal &amp; Trader Information</span>
              {savedToast && <span className="text-[11px] font-mono text-[#26A69A]">Profile Saved</span>}
            </div>
            {formError && (
              <p className="text-xs text-[#EF5350] font-mono">{formError}</p>
            )}
            <div className="grid sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Full Name</label>
                <input value={name} onChange={(e) => setName(e.target.value)} className="term-input" />
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Username</label>
                <input value={handle} onChange={(e) => setHandle(e.target.value)} className="term-input font-mono" />
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Email</label>
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="term-input" />
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Country</label>
                <input value={country} onChange={(e) => setCountry(e.target.value)} className="term-input" />
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Preferred Language</label>
                <select
                  value={lang}
                  onChange={(e) => setLang(e.target.value as typeof lang)}
                  className="term-input"
                >
                  <option value="English">English</option>
                  <option value="Tamil">Tamil</option>
                  <option value="English / Tamil">English / Tamil</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-[#929BA8] mb-0.5">Trading Experience</label>
                <select
                  value={experience}
                  onChange={(e) => setExperience(e.target.value)}
                  className="term-input"
                >
                  <option value="< 1 Year">&lt; 1 Year</option>
                  <option value="1–3 Years">1–3 Years</option>
                  <option value="3–5 Years">3–5 Years</option>
                  <option value="5+ Years">5+ Years</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[10px] text-[#929BA8] mb-0.5">Trading Instruments</label>
              <input value={specialty} onChange={(e) => setSpecialty(e.target.value)} className="term-input" />
            </div>
            <div>
              <label className="block text-[10px] text-[#929BA8] mb-0.5">Trader Biography</label>
              <textarea rows={2} value={bio} onChange={(e) => setBio(e.target.value)} className="term-input" />
            </div>
            <button type="submit" className="term-btn-primary">
              Save Profile Changes
            </button>
          </form>

          {/* Notification & Security Settings */}
          <div className="lg:col-span-5 space-y-3">
            <div className="term-surface p-3 space-y-2">
              <div className="border-b border-[#303743] pb-2 flex items-center gap-2">
                <Bell className="w-3.5 h-3.5 text-[#2585D6]" />
                <span className="text-xs font-bold uppercase tracking-wider">Notification Settings</span>
              </div>
              {[
                { key: 'sessionAlerts' as const, label: 'Live Trading Session Alerts (IST)' },
                { key: 'killzoneAlerts' as const, label: 'London & NY Killzone Alerts' },
                { key: 'communityMentions' as const, label: 'Community & DM Mentions' },
                { key: 'riskRuleAlerts' as const, label: 'Practice Arena Rule Alerts' },
              ].map((item) => {
                const enabled = notifications[item.key];
                return (
                  <div
                    key={item.key}
                    className="px-2.5 py-1.5 bg-[#101318] border border-[#303743] rounded-[3px] flex items-center justify-between text-xs"
                  >
                    <span>{item.label}</span>
                    <button
                      type="button"
                      onClick={() => toggleNotification(item.key)}
                      className={`px-2 py-0.5 rounded-[2px] text-[10px] font-mono font-bold border ${
                        enabled
                          ? 'bg-[#26A69A]/20 border-[#26A69A] text-[#26A69A]'
                          : 'bg-[#1D222B] border-[#303743] text-[#929BA8]'
                      }`}
                    >
                      {enabled ? 'ON' : 'OFF'}
                    </button>
                  </div>
                );
              })}
            </div>

            <form onSubmit={handlePasswordUpdate} className="term-surface p-3 space-y-2">
              <div className="border-b border-[#303743] pb-2 flex items-center gap-2">
                <KeyRound className="w-3.5 h-3.5 text-[#2585D6]" />
                <span className="text-xs font-bold uppercase tracking-wider">Security &amp; Password</span>
              </div>
              {pwdMsg && (
                <p className={`text-[11px] font-mono ${pwdMsg.ok ? 'text-[#26A69A]' : 'text-[#EF5350]'}`}>
                  {pwdMsg.text}
                </p>
              )}
              <input
                type="password"
                placeholder="Current Password"
                value={currentPwd}
                onChange={(e) => setCurrentPwd(e.target.value)}
                className="term-input"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="password"
                  placeholder="New Password"
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  className="term-input"
                />
                <input
                  type="password"
                  placeholder="Confirm Password"
                  value={confirmPwd}
                  onChange={(e) => setConfirmPwd(e.target.value)}
                  className="term-input"
                />
              </div>
              <button type="submit" className="term-btn-secondary w-full">
                Update Password
              </button>
            </form>
          </div>
        </div>

        {/* Membership & Subscription History */}
        <div className="term-surface p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#303743] pb-2">
            <span className="text-xs font-bold uppercase tracking-wider flex items-center gap-1.5">
              <CreditCard className="w-3.5 h-3.5 text-[#2585D6]" /> Membership &amp; Subscription History
            </span>
            <span className="text-[10px] font-mono text-[#929BA8]">
              Active Plan: <strong className="text-[#E6EAF0]">{currentUser.tier}</strong>
            </span>
          </div>
          <div className="grid md:grid-cols-3 gap-3">
            {plans.map((p) => (
              <div key={p.id} className="term-panel p-3 flex flex-col justify-between gap-2">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold">{p.tier}</span>
                    <span className="text-xs font-mono text-[#2585D6]">
                      ${p.monthlyUSD}/mo • ₹{p.monthlyINR.toLocaleString('en-IN')}/mo
                    </span>
                  </div>
                  <p className="text-[11px] text-[#929BA8] mt-1">{p.tagline}</p>
                </div>
                <button
                  onClick={() => {
                    setCheckoutPlan(p);
                    setCheckoutPreview(null);
                  }}
                  className={p.tier === currentUser.tier ? 'term-btn-secondary w-full' : 'term-btn-primary w-full'}
                >
                  {p.tier === currentUser.tier ? 'Current Plan' : `Preview ${p.tier} Upgrade`}
                </button>
              </div>
            ))}
          </div>

          <div className="overflow-x-auto pt-2">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr>
                  <th className="term-table-th">Invoice (Demo)</th>
                  <th className="term-table-th">Plan</th>
                  <th className="term-table-th">Gateway</th>
                  <th className="term-table-th">Amount</th>
                  <th className="term-table-th">Date</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="term-table-td font-mono">INV-DEMO-2026-12</td>
                  <td className="term-table-td font-mono">{currentUser.tier}</td>
                  <td className="term-table-td font-mono">Razorpay / Stripe (Stub)</td>
                  <td className="term-table-td font-mono">Demo Active</td>
                  <td className="term-table-td font-mono text-[#929BA8]">{currentUser.joinedAt}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {checkoutPlan && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="term-panel max-w-md w-full p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-[#303743] pb-2">
              <span className="text-xs font-bold uppercase">
                {checkoutPlan.tier} — Payment Gateway Preview
              </span>
              <button onClick={() => setCheckoutPlan(null)} className="text-xs text-[#929BA8]">
                Close
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => handleCheckout('razorpay')} className="term-btn-secondary">
                Razorpay (₹{checkoutPlan.monthlyINR.toLocaleString('en-IN')})
              </button>
              <button onClick={() => handleCheckout('stripe')} className="term-btn-primary">
                Stripe (${checkoutPlan.monthlyUSD})
              </button>
            </div>
            {checkoutPreview && (
              <div className="p-2.5 bg-[#101318] border border-[#303743] rounded-[3px] text-[11px] space-y-1">
                <p className="font-mono text-[#2585D6]">
                  {checkoutPreview.gateway.toUpperCase()} • {checkoutPreview.orderId}
                </p>
                <p>{checkoutPreview.message}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </TerminalShell>
  );
};
