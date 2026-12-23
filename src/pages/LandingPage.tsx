import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BrainCircuit,
  Calculator,
  Check,
  ChevronDown,
  GraduationCap,
  Radio,
  ShieldCheck,
  Sparkles,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { PublicNavbar } from '../components/layout/PublicNavbar';
import { BrandLogo } from '../components/common/BrandLogo';
import { usePlatform } from '../context/PlatformContext';
import { DEMO_TESTIMONIALS, FAQ_ITEMS } from '../data/mockData';
import { initiateCheckout, type CheckoutSessionPreview, type PaymentGateway } from '../services/payments/paymentService';
import type { MembershipPlan } from '../types';

const HERO_CHARTS: Record<string, { label: string; price: string; change: string; bias: string; data: { t: string; p: number }[] }> = {
  'EUR/USD': {
    label: 'EUR/USD • M15 SMC Structure',
    price: '1.0874',
    change: '+0.42%',
    bias: 'Bullish BOS • London FVG Filled',
    data: [
      { t: '08:00', p: 1.0812 },
      { t: '09:30', p: 1.0804 },
      { t: '11:00', p: 1.0825 },
      { t: '12:30', p: 1.0818 },
      { t: '14:00', p: 1.0849 },
      { t: '15:30', p: 1.0841 },
      { t: '17:00', p: 1.0874 },
    ],
  },
  'XAU/USD': {
    label: 'XAU/USD • M15 ICT Silver Bullet',
    price: '2,664.50',
    change: '+0.85%',
    bias: 'NY Killzone • Asian High Swept',
    data: [
      { t: '08:00', p: 2641 },
      { t: '09:30', p: 2638 },
      { t: '11:00', p: 2646 },
      { t: '12:30', p: 2644 },
      { t: '14:00', p: 2655 },
      { t: '15:30', p: 2659 },
      { t: '17:00', p: 2664.5 },
    ],
  },
  'NIFTY 50': {
    label: 'NIFTY 50 • 15m Institutional Flow',
    price: '24,385.00',
    change: '+0.61%',
    bias: 'PDL Liquidity Sweep • VWAP Hold',
    data: [
      { t: '09:15', p: 24210 },
      { t: '10:15', p: 24180 },
      { t: '11:15', p: 24255 },
      { t: '12:15', p: 24290 },
      { t: '13:15', p: 24320 },
      { t: '14:15', p: 24360 },
      { t: '15:15', p: 24385 },
    ],
  },
};

export const LandingPage: React.FC = () => {
  const { plans, submitTicket, loginAsDemoRole } = usePlatform();
  const navigate = useNavigate();

  const [heroPair, setHeroPair] = useState<'EUR/USD' | 'XAU/USD' | 'NIFTY 50'>('EUR/USD');
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [checkoutPlan, setCheckoutPlan] = useState<MembershipPlan | null>(null);
  const [checkoutPreview, setCheckoutPreview] = useState<CheckoutSessionPreview | null>(null);
  const [billingCurrency, setBillingCurrency] = useState<'USD' | 'INR'>('USD');

  const [contactForm, setContactForm] = useState({
    userName: '',
    userEmail: '',
    subject: '',
    message: '',
  });
  const [contactSent, setContactSent] = useState(false);

  const activeChart = HERO_CHARTS[heroPair];

  const handleCheckout = async (gateway: PaymentGateway) => {
    if (!checkoutPlan) return;
    const res = await initiateCheckout(
      gateway,
      checkoutPlan.tier,
      checkoutPlan.monthlyUSD,
      checkoutPlan.monthlyINR
    );
    setCheckoutPreview(res);
  };

  const handleContactSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactForm.userName || !contactForm.userEmail || !contactForm.message) return;
    submitTicket({
      userName: contactForm.userName,
      userEmail: contactForm.userEmail,
      subject: contactForm.subject || 'General Platform Inquiry',
      message: contactForm.message,
    });
    setContactSent(true);
    setContactForm({ userName: '', userEmail: '', subject: '', message: '' });
  };

  return (
    <div className="min-h-screen bg-[#080B12] text-slate-100">
      <PublicNavbar />

      {/* HERO SECTION */}
      <section className="relative overflow-hidden terminal-grid border-b border-slate-800/80">
        <div className="absolute -top-32 left-1/4 w-[520px] h-[520px] bg-[#1D74F5]/15 rounded-full blur-[120px] pointer-events-none" />
        <div className="absolute bottom-0 right-1/5 w-[420px] h-[420px] bg-cyan-500/10 rounded-full blur-[120px] pointer-events-none" />

        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 lg:py-20 grid lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-6 space-y-6">
            <div className="inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-[#0D111B] border border-sky-500/30 text-xs font-semibold text-sky-300">
              <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
              <span>FOREX • SMC • ICT • INDIAN MARKETS (ENGLISH &amp; TAMIL)</span>
            </div>

            <div className="flex items-center gap-4">
              <div className="h-20 w-20 sm:h-24 sm:w-24 rounded-2xl overflow-hidden bg-black border border-sky-500/50 shadow-[0_0_30px_-5px_rgba(29,116,245,0.65)] shrink-0">
                <img
                  src="/logo.jpg"
                  alt="MR NOBODY TRADER Logo"
                  className="h-full w-full object-contain"
                />
              </div>
              <div>
                <p className="text-xs font-mono tracking-[0.28em] text-sky-400 uppercase">
                  OWN YOUR TOMORROW
                </p>
                <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-white leading-[1.1] mt-1">
                  MR <span className="text-[#1D74F5]">NOBODY</span> TRADER
                </h1>
              </div>
            </div>

            <p className="text-base sm:text-lg text-slate-300 leading-relaxed max-w-xl">
              <span className="text-white font-semibold">
                Trade Smart. Master Your Risk. Build Consistency.
              </span>{' '}
              An institutional-grade Forex, Smart Money Concepts, ICT, and Indian Markets ecosystem
              combining structured education, live killzone breakdowns, a simulated funded challenge
              arena, and AI performance analytics.
            </p>

            <div className="flex flex-wrap gap-3 pt-1">
              <Link to="/login?mode=join" className="btn-primary px-6 py-3">
                Join Community <ArrowRight className="w-4 h-4" />
              </Link>
              <Link to="/login" className="btn-secondary px-6 py-3">
                Member &amp; Admin Login
              </Link>
              <Link
                to="/tools"
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl text-sm font-semibold text-cyan-300 bg-cyan-500/10 border border-cyan-500/30 hover:bg-cyan-500/20 transition"
              >
                <Calculator className="w-4 h-4" /> Free Trading Tools
              </Link>
            </div>

            {import.meta.env.DEV && (
              <div className="pt-2 flex flex-wrap items-center gap-3 text-xs text-slate-400">
                <span>Quick Demo Preview (Dev Only):</span>
                <button
                  onClick={() => {
                    loginAsDemoRole('member');
                    navigate('/app');
                  }}
                  className="px-3 py-1 rounded-lg bg-[#0D111B] border border-slate-700 hover:border-sky-500/50 text-sky-300 font-medium transition"
                >
                  Launch Member Terminal
                </button>
                <button
                  onClick={() => {
                    loginAsDemoRole('admin');
                    navigate('/admin');
                  }}
                  className="px-3 py-1 rounded-lg bg-[#0D111B] border border-slate-700 hover:border-violet-500/50 text-violet-300 font-medium transition"
                >
                  Launch Admin Console
                </button>
              </div>
            )}
          </div>

          {/* TradingView-Inspired Hero Terminal Card */}
          <div className="lg:col-span-6">
            <div className="glass-card p-4 sm:p-5 border-sky-500/30 shadow-glow-blue bg-[#0D111B]/90">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800">
                <div className="flex items-center gap-2">
                  {(['EUR/USD', 'XAU/USD', 'NIFTY 50'] as const).map((pair) => (
                    <button
                      key={pair}
                      onClick={() => setHeroPair(pair)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold transition ${
                        heroPair === pair
                          ? 'bg-[#1D74F5] text-white'
                          : 'bg-[#080B12] text-slate-400 hover:text-white border border-slate-800'
                      }`}
                    >
                      {pair}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] font-mono text-slate-400">
                  SAMPLE TERMINAL VIEW
                </span>
              </div>

              <div className="py-4 flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <p className="text-xs font-mono text-slate-400">{activeChart.label}</p>
                  <div className="flex items-baseline gap-3 mt-1">
                    <span className="text-2xl sm:text-3xl font-extrabold font-mono text-white">
                      {activeChart.price}
                    </span>
                    <span className="text-xs font-mono font-semibold text-emerald-400">
                      {activeChart.change}
                    </span>
                  </div>
                </div>
                <span className="px-3 py-1 rounded-lg text-xs font-mono bg-sky-500/15 text-sky-300 border border-sky-500/30">
                  {activeChart.bias}
                </span>
              </div>

              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={activeChart.data}>
                    <defs>
                      <linearGradient id="heroChartGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#1D74F5" stopOpacity={0.5} />
                        <stop offset="95%" stopColor="#06B6D4" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                    <XAxis dataKey="t" stroke="#64748B" fontSize={11} />
                    <YAxis domain={['auto', 'auto']} stroke="#64748B" fontSize={11} width={58} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#080B12',
                        borderColor: '#1E293B',
                        borderRadius: '10px',
                        fontSize: '12px',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="p"
                      stroke="#22D3EE"
                      strokeWidth={2.5}
                      fill="url(#heroChartGrad)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>

              <div className="grid grid-cols-3 gap-3 pt-4 mt-2 border-t border-slate-800 text-xs">
                <div className="p-2.5 rounded-xl bg-[#080B12] border border-slate-800/80">
                  <span className="text-slate-400 block">Risk Protocol</span>
                  <span className="font-mono font-bold text-white">0.5% – 1.0%</span>
                </div>
                <div className="p-2.5 rounded-xl bg-[#080B12] border border-slate-800/80">
                  <span className="text-slate-400 block">Killzones</span>
                  <span className="font-mono font-bold text-sky-400">LDN &amp; NY</span>
                </div>
                <div className="p-2.5 rounded-xl bg-[#080B12] border border-slate-800/80">
                  <span className="text-slate-400 block">Min Target R:R</span>
                  <span className="font-mono font-bold text-emerald-400">1 : 2.0+</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ABOUT & EDUCATION */}
      <section id="education" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 space-y-10">
        <div className="max-w-2xl">
          <span className="text-xs font-mono uppercase tracking-widest text-sky-400">
            About MR NOBODY TRADER
          </span>
          <h2 className="text-2xl sm:text-4xl font-extrabold text-white mt-2">
            Built for Disciplined Forex, SMC, ICT &amp; Tamil Traders
          </h2>
          <p className="text-sm sm:text-base text-slate-400 mt-3">
            No hype signals or reckless over-leveraging. We train traders to read institutional
            liquidity, execute structured Smart Money &amp; ICT models, and master risk management
            across global Forex and Indian markets.
          </p>
        </div>

        <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-5">
          {[
            {
              title: 'Forex Fundamentals',
              desc: 'Macro drivers, DXY correlation, spread mechanics, and institutional session timing.',
              icon: GraduationCap,
            },
            {
              title: 'Smart Money Concepts',
              desc: 'BOS, CHoCH, Inducement, Order Blocks, and multi-timeframe POI refinement.',
              icon: LayersIcon,
            },
            {
              title: 'ICT Precision Models',
              desc: 'Killzones, Fair Value Gaps, Silver Bullet, Judas Swing, and Power of Three.',
              icon: BrainCircuit,
            },
            {
              title: 'Indian Markets & Tamil Desk',
              desc: 'Dedicated NIFTY, BANKNIFTY & MCX institutional analysis in Tamil & English.',
              icon: Users,
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="glass-card-hover p-6 space-y-3">
                <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
                  <Icon className="w-5 h-5" />
                </div>
                <h3 className="text-lg font-bold text-white">{item.title}</h3>
                <p className="text-sm text-slate-400 leading-relaxed">{item.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* LIVE SESSIONS + TOOLS + FUNDED ARENA SHOWCASE */}
      <section id="sessions" className="border-y border-slate-800/80 bg-[#0D111B]/50 py-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid lg:grid-cols-3 gap-6">
          <div className="glass-card p-6 space-y-4">
            <div className="inline-flex items-center gap-2 text-xs font-mono text-sky-400">
              <Radio className="w-4 h-4" /> DAILY LIVE SESSIONS
            </div>
            <h3 className="text-xl font-bold text-white">London &amp; NY Killzone Breakdowns</h3>
            <p className="text-sm text-slate-400">
              Join scheduled market structure markups, live Q&amp;A, and an organized recorded
              session library for working professionals.
            </p>
            <Link to="/login" className="inline-flex items-center gap-1.5 text-sm font-semibold text-sky-400 hover:text-sky-300">
              View Session Schedule <ArrowRight className="w-4 h-4" />
            </Link>
          </div>

          <div className="glass-card p-6 space-y-4">
            <div className="inline-flex items-center gap-2 text-xs font-mono text-cyan-400">
              <Calculator className="w-4 h-4" /> RISK &amp; EXECUTION TOOLS
            </div>
            <h3 className="text-xl font-bold text-white">6 Calculators + Session Clock</h3>
            <p className="text-sm text-slate-400">
              Lot Size, Pip Value, Margin, Risk/Reward, Position Size, Compounding simulator, and
              live Asia/London/NY clocks.
            </p>
            <Link to="/tools" className="inline-flex items-center gap-1.5 text-sm font-semibold text-cyan-400 hover:text-cyan-300">
              Open Trading Tools <ArrowRight className="w-4 h-4" />
            </Link>
          </div>

          <div id="arena" className="glass-card p-6 space-y-4 border-sky-500/30">
            <div className="inline-flex items-center gap-2 text-xs font-mono text-violet-400">
              <Trophy className="w-4 h-4" /> SIMULATION ARENA
            </div>
            <h3 className="text-xl font-bold text-white">Funded Challenge Practice Arena</h3>
            <p className="text-sm text-slate-400">
              Simulate $10K–$100K funded evaluations with daily drawdown tracking, equity curves,
              trade journaling, and AI performance scoring.
            </p>
            <span className="inline-block text-[11px] font-mono px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
              SIMULATION ONLY — NOT A PROP FIRM
            </span>
          </div>
        </div>
      </section>

      {/* MEMBERSHIP PLANS */}
      <section id="plans" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 space-y-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <span className="text-xs font-mono uppercase tracking-widest text-sky-400">
              Memberships
            </span>
            <h2 className="text-2xl sm:text-4xl font-extrabold text-white mt-1">
              Choose Your Trading Tier
            </h2>
          </div>
          <div className="inline-flex p-1 rounded-xl bg-[#0D111B] border border-slate-800">
            <button
              onClick={() => setBillingCurrency('USD')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                billingCurrency === 'USD' ? 'bg-[#1D74F5] text-white' : 'text-slate-400'
              }`}
            >
              USD (Stripe Ready)
            </button>
            <button
              onClick={() => setBillingCurrency('INR')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                billingCurrency === 'INR' ? 'bg-[#1D74F5] text-white' : 'text-slate-400'
              }`}
            >
              INR (Razorpay Ready)
            </button>
          </div>
        </div>

        <div className="grid md:grid-cols-3 gap-6">
          {plans.map((plan) => (
            <div
              key={plan.id}
              className={`glass-card p-6 flex flex-col justify-between ${
                plan.highlighted
                  ? 'border-sky-500/60 shadow-glow-blue bg-gradient-to-b from-[#0F172A] to-[#0D111B]'
                  : ''
              }`}
            >
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-xl font-bold text-white">{plan.tier}</h3>
                  {plan.badge && (
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-sky-500/20 text-sky-300 border border-sky-500/40">
                      {plan.badge}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-2">{plan.tagline}</p>

                <div className="mt-5 pb-5 border-b border-slate-800">
                  <span className="text-3xl font-extrabold font-mono text-white">
                    {billingCurrency === 'USD'
                      ? `$${plan.monthlyUSD}`
                      : `₹${plan.monthlyINR.toLocaleString('en-IN')}`}
                  </span>
                  <span className="text-xs text-slate-400"> / month</span>
                </div>

                <ul className="mt-5 space-y-2.5">
                  {plan.features.map((f) => (
                    <li key={f} className="flex items-start gap-2.5 text-sm text-slate-300">
                      <Check className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                onClick={() => {
                  setCheckoutPlan(plan);
                  setCheckoutPreview(null);
                }}
                className={`mt-6 w-full ${plan.highlighted ? 'btn-primary' : 'btn-secondary'}`}
              >
                {plan.monthlyUSD === 0 ? 'Start Free Demo' : `Select ${plan.tier}`}
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* TESTIMONIALS (CLEARLY MARKED DEMO PLACEHOLDERS) */}
      <section className="border-t border-slate-800/80 bg-[#0D111B]/40 py-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-xs font-mono uppercase tracking-widest text-amber-400">
                Demo Placeholders
              </span>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-white mt-1">
                Community Feedback Preview
              </h2>
            </div>
            <span className="px-3 py-1 rounded-lg text-xs font-mono bg-amber-500/10 text-amber-300 border border-amber-500/30">
              DEMO TESTIMONIALS — REPLACE WITH VERIFIED MEMBER REVIEWS
            </span>
          </div>

          <div className="grid md:grid-cols-3 gap-6">
            {DEMO_TESTIMONIALS.map((t) => (
              <div key={t.id} className="glass-card p-6 space-y-3">
                <p className="text-sm text-slate-300 italic">"{t.quote}"</p>
                <div className="pt-3 border-t border-slate-800">
                  <p className="text-sm font-bold text-white">{t.name}</p>
                  <p className="text-xs text-slate-500">{t.role}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* FAQ + CONTACT */}
      <section id="faq" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 grid lg:grid-cols-2 gap-10">
        <div className="space-y-4">
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white">
            Frequently Asked Questions
          </h2>
          <div className="space-y-3">
            {FAQ_ITEMS.map((item, idx) => {
              const open = openFaq === idx;
              return (
                <div key={item.q} className="glass-card overflow-hidden">
                  <button
                    onClick={() => setOpenFaq(open ? null : idx)}
                    className="w-full px-5 py-4 text-left flex items-center justify-between gap-4 font-semibold text-sm text-white"
                  >
                    <span>{item.q}</span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
                    />
                  </button>
                  {open && (
                    <div className="px-5 pb-4 text-sm text-slate-400 border-t border-slate-800/70 pt-3">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div id="contact" className="glass-card p-6 space-y-4">
          <h2 className="text-2xl font-extrabold text-white">Contact &amp; Support Desk</h2>
          <p className="text-xs text-slate-400">
            Messages submitted here appear live inside the Admin Dashboard Support Queue.
          </p>
          {contactSent ? (
            <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-sm text-emerald-300">
              Support ticket received! You can view and manage it in the Admin Console.
            </div>
          ) : (
            <form onSubmit={handleContactSubmit} className="space-y-3">
              <div className="grid sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  placeholder="Your Name"
                  value={contactForm.userName}
                  onChange={(e) => setContactForm({ ...contactForm, userName: e.target.value })}
                  className="input-terminal"
                />
                <input
                  type="email"
                  required
                  placeholder="Email Address"
                  value={contactForm.userEmail}
                  onChange={(e) => setContactForm({ ...contactForm, userEmail: e.target.value })}
                  className="input-terminal"
                />
              </div>
              <input
                type="text"
                placeholder="Subject (e.g., VIP Mentorship / Tamil Batch)"
                value={contactForm.subject}
                onChange={(e) => setContactForm({ ...contactForm, subject: e.target.value })}
                className="input-terminal"
              />
              <textarea
                required
                rows={3}
                placeholder="How can our desk help you?"
                value={contactForm.message}
                onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })}
                className="input-terminal"
              />
              <button type="submit" className="btn-primary w-full">
                Send to Support Desk
              </button>
            </form>
          )}
        </div>
      </section>

      {/* FOOTER */}
      <footer className="border-t border-slate-800/80 bg-[#05070C] py-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <BrandLogo size="md" showTagline />
          <div className="flex flex-wrap gap-5 text-xs text-slate-400">
            <Link to="/tools" className="hover:text-white">Trading Tools</Link>
            <Link to="/login" className="hover:text-white">Member Login</Link>
            <a href="#plans" className="hover:text-white">Memberships</a>
            <a href="#faq" className="hover:text-white">FAQ</a>
            <a href="#contact" className="hover:text-white">Contact</a>
          </div>
          <p className="text-[11px] text-slate-500 max-w-sm">
            Educational &amp; Simulation Platform Only. Trading Forex &amp; derivatives involves
            substantial risk. © {new Date().getFullYear()} MR NOBODY TRADER.
          </p>
        </div>
      </footer>

      {/* RAZORPAY / STRIPE ARCHITECTURE MODAL */}
      {checkoutPlan && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-card max-w-md w-full p-6 space-y-4 border-sky-500/40">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-white">
                {checkoutPlan.tier} Plan — Checkout Architecture
              </h3>
              <button
                onClick={() => setCheckoutPlan(null)}
                className="p-1 text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-400">
              Select a payment provider to preview the integration flow. Real payments remain
              disabled until live merchant credentials are configured.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => handleCheckout('razorpay')}
                className="btn-secondary text-xs py-3"
              >
                Razorpay (₹{checkoutPlan.monthlyINR.toLocaleString('en-IN')})
              </button>
              <button
                onClick={() => handleCheckout('stripe')}
                className="btn-primary text-xs py-3"
              >
                Stripe (${checkoutPlan.monthlyUSD})
              </button>
            </div>

            {checkoutPreview && (
              <div className="p-3.5 rounded-xl bg-[#080B12] border border-sky-500/30 text-xs space-y-1.5">
                <div className="flex items-center justify-between font-mono text-sky-300">
                  <span>{checkoutPreview.gateway.toUpperCase()} PREVIEW</span>
                  <span>{checkoutPreview.orderId}</span>
                </div>
                <p className="text-slate-300">{checkoutPreview.message}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

function LayersIcon(props: React.SVGProps<SVGSVGElement>) {
  return <ShieldCheck {...props} />;
}
