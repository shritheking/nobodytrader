import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Bell,
  BrainCircuit,
  CreditCard,
  GraduationCap,
  HelpCircle,
  MessageSquare,
  Plus,
  Radio,
  Receipt,
  Search,
  Trash2,
  Trophy,
  Users,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { TerminalShell } from '../components/layout/TerminalShell';
import { FyersSettingsPanel } from '../components/admin/FyersSettingsPanel';
import { usePlatform } from '../context/PlatformContext';
import { generateSimulatedAIReport } from '../services/ai/analystService';
import { paymentGatewayStatus } from '../services/payments/paymentService';
import type { Course, LiveSession, MembershipTier } from '../types';

type AdminTab =
  | 'overview'
  | 'fyers'
  | 'members'
  | 'plans'
  | 'payments'
  | 'community'
  | 'sessions'
  | 'courses'
  | 'challenges'
  | 'ai'
  | 'announcements'
  | 'support';

const SAMPLE_PAYMENT_HISTORY = [
  { id: 'PAY-9041', user: 'Karthik Selvam', tier: 'Premium', gateway: 'Razorpay', amount: '₹3,999', status: 'Demo Paid', date: '2026-12-01' },
  { id: 'PAY-9040', user: 'Arjun Menon', tier: 'VIP', gateway: 'Stripe', amount: '$149', status: 'Demo Paid', date: '2026-11-28' },
  { id: 'PAY-9039', user: 'Priya Dharshini', tier: 'Premium', gateway: 'Razorpay', amount: '₹3,999', status: 'Demo Paid', date: '2026-11-25' },
];

export const AdminDashboard: React.FC = () => {
  const {
    users,
    updateUserRoleOrTier,
    rooms,
    createRoom,
    deleteRoom,
    messages,
    deleteMessage,
    sessions,
    addSession,
    updateSessionStatus,
    courses,
    addCourse,
    deleteCourse,
    plans,
    updatePlanPrice,
    announcements,
    addAnnouncement,
    deleteAnnouncement,
    challenges,
    addChallengeConfig,
    trades,
    tickets,
    updateTicketStatus,
  } = usePlatform();

  const [tab, setTab] = useState<AdminTab>('overview');
  const [memberSearch, setMemberSearch] = useState('');

  const [roomName, setRoomName] = useState('');
  const [roomCat, setRoomCat] = useState<'Forex' | 'SMC' | 'ICT' | 'Indian Markets' | 'General'>('SMC');
  const [sesTitle, setSesTitle] = useState('');
  const [sesWhen, setSesWhen] = useState('Saturday • 14:00 IST');
  const [crsTitle, setCrsTitle] = useState('');
  const [crsCat, setCrsCat] = useState<Course['category']>('Smart Money Concepts');
  const [crsTier, setCrsTier] = useState<MembershipTier>('Premium');
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [chgName, setChgName] = useState('');
  const [chgSize, setChgSize] = useState(25000);
  const [chgTarget, setChgTarget] = useState(8);

  const analyticsSeries = [
    { month: 'Jul', members: 140, paid: 48 },
    { month: 'Aug', members: 210, paid: 76 },
    { month: 'Sep', members: 295, paid: 112 },
    { month: 'Oct', members: 380, paid: 158 },
    { month: 'Nov', members: 470, paid: 205 },
    { month: 'Dec', members: 560, paid: 248 },
  ];

  const aiSummary = useMemo(
    () => generateSimulatedAIReport(trades, challenges[0]),
    [trades, challenges]
  );

  const filteredUsers = users.filter((u) =>
    memberSearch.trim()
      ? u.name.toLowerCase().includes(memberSearch.toLowerCase()) ||
        u.email.toLowerCase().includes(memberSearch.toLowerCase())
      : true
  );

  const navTabs: { id: AdminTab; label: string; icon: React.ElementType }[] = [
    { id: 'overview', label: 'Analytics', icon: BarChart3 },
    { id: 'fyers', label: 'FYERS API', icon: Radio },
    { id: 'members', label: 'Members', icon: Users },
    { id: 'plans', label: 'Subscriptions', icon: CreditCard },
    { id: 'payments', label: 'Payment History', icon: Receipt },
    { id: 'community', label: 'Groups & Chat', icon: MessageSquare },
    { id: 'sessions', label: 'Live Sessions', icon: Radio },
    { id: 'courses', label: 'Courses', icon: GraduationCap },
    { id: 'challenges', label: 'Challenges', icon: Trophy },
    { id: 'ai', label: 'AI Reports', icon: BrainCircuit },
    { id: 'announcements', label: 'Announcements', icon: Bell },
    { id: 'support', label: 'Support', icon: HelpCircle },
  ];

  return (
    <TerminalShell>
      <div className="space-y-3">
        {/* Institutional Admin Header & Tabs */}
        <div className="term-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
            Admin Control Console
          </span>
          <span className="text-[10px] font-mono text-[#929BA8]">
            OWNER GOVERNANCE • ROLE-BASED ACCESS
          </span>
        </div>

        <div className="flex flex-wrap gap-1 border-b border-[#303743] pb-2">
          {navTabs.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[3px] text-xs font-medium border ${
                  tab === t.id
                    ? 'bg-[#2585D6] border-[#2585D6] text-white'
                    : 'bg-[#171B22] border-[#303743] text-[#929BA8] hover:text-[#E6EAF0]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* TAB CONTENT */}
        {tab === 'overview' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="term-panel p-3">
                <span className="text-[10px] uppercase text-[#929BA8]">Total Users</span>
                <p className="text-xl font-mono font-bold text-[#E6EAF0] mt-1">{users.length}</p>
              </div>
              <div className="term-panel p-3">
                <span className="text-[10px] uppercase text-[#929BA8]">Channels</span>
                <p className="text-xl font-mono font-bold text-[#2585D6] mt-1">{rooms.length}</p>
              </div>
              <div className="term-panel p-3">
                <span className="text-[10px] uppercase text-[#929BA8]">Simulated Trades</span>
                <p className="text-xl font-mono font-bold text-[#26A69A] mt-1">{trades.length}</p>
              </div>
              <div className="term-panel p-3">
                <span className="text-[10px] uppercase text-[#929BA8]">Open Tickets</span>
                <p className="text-xl font-mono font-bold text-[#EF5350] mt-1">
                  {tickets.filter((t) => t.status !== 'Resolved').length}
                </p>
              </div>
            </div>

            <div className="term-surface p-3 space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
                Platform Growth (Sample Analytics)
              </p>
              <div className="h-60">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={analyticsSeries}>
                    <CartesianGrid stroke="#1D222B" />
                    <XAxis dataKey="month" stroke="#929BA8" fontSize={11} />
                    <YAxis stroke="#929BA8" fontSize={11} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#101318',
                        borderColor: '#303743',
                        borderRadius: '3px',
                        fontSize: '11px',
                      }}
                    />
                    <Bar dataKey="members" name="Members" fill="#2585D6" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="paid" name="Paid Tiers" fill="#26A69A" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        )}

        {tab === 'fyers' && <FyersSettingsPanel />}

        {tab === 'members' && (
          <div className="term-surface p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider">Member Directory</span>
              <div className="relative w-56">
                <Search className="w-3.5 h-3.5 text-[#929BA8] absolute left-2 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  placeholder="Filter name or email..."
                  className="term-input pl-7"
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th className="term-table-th">Member</th>
                    <th className="term-table-th">Role</th>
                    <th className="term-table-th">Tier</th>
                    <th className="term-table-th">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUsers.map((u) => (
                    <tr key={u.id} className="hover:bg-[#1D222B]">
                      <td className="term-table-td">
                        <p className="font-semibold">{u.name}</p>
                        <p className="text-[11px] font-mono text-[#929BA8]">{u.email}</p>
                      </td>
                      <td className="term-table-td">
                        <select
                          value={u.role}
                          onChange={(e) =>
                            updateUserRoleOrTier(u.id, { role: e.target.value as 'member' | 'admin' })
                          }
                          className="term-input w-24"
                        >
                          <option value="member">member</option>
                          <option value="admin">admin</option>
                        </select>
                      </td>
                      <td className="term-table-td">
                        <select
                          value={u.tier}
                          onChange={(e) =>
                            updateUserRoleOrTier(u.id, { tier: e.target.value as MembershipTier })
                          }
                          className="term-input w-28"
                        >
                          <option value="Free">Free</option>
                          <option value="Premium">Premium</option>
                          <option value="VIP">VIP</option>
                        </select>
                      </td>
                      <td className="term-table-td">
                        <select
                          value={u.status}
                          onChange={(e) =>
                            updateUserRoleOrTier(u.id, {
                              status: e.target.value as 'active' | 'muted' | 'suspended',
                            })
                          }
                          className="term-input w-28"
                        >
                          <option value="active">active</option>
                          <option value="muted">muted</option>
                          <option value="suspended">suspended</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'plans' && (
          <div className="term-surface p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold uppercase tracking-wider">Subscription Tiers</span>
              <span className="font-mono text-[#EAB308]">
                Razorpay: {paymentGatewayStatus.razorpayConfigured ? 'Live' : 'Demo Stub'} • Stripe:{' '}
                {paymentGatewayStatus.stripeConfigured ? 'Live' : 'Demo Stub'}
              </span>
            </div>
            <div className="grid md:grid-cols-3 gap-3">
              {plans.map((p) => (
                <div key={p.id} className="term-panel p-3 space-y-2">
                  <p className="text-xs font-bold">{p.tier}</p>
                  <div>
                    <label className="block text-[10px] text-[#929BA8]">USD / mo</label>
                    <input
                      type="number"
                      value={p.monthlyUSD}
                      onChange={(e) =>
                        updatePlanPrice(p.tier, Number(e.target.value) || 0, p.monthlyINR)
                      }
                      className="term-input font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#929BA8]">INR / mo</label>
                    <input
                      type="number"
                      value={p.monthlyINR}
                      onChange={(e) =>
                        updatePlanPrice(p.tier, p.monthlyUSD, Number(e.target.value) || 0)
                      }
                      className="term-input font-mono"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'payments' && (
          <div className="term-surface overflow-x-auto">
            <div className="px-3 py-2 border-b border-[#303743] flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider">
                Payment History (Sample Demo Ledger)
              </span>
              <span className="text-[10px] font-mono text-[#EAB308]">NO LIVE CHARGES</span>
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr>
                  <th className="term-table-th">ID</th>
                  <th className="term-table-th">Member</th>
                  <th className="term-table-th">Tier</th>
                  <th className="term-table-th">Gateway</th>
                  <th className="term-table-th">Amount</th>
                  <th className="term-table-th">Status</th>
                  <th className="term-table-th">Date</th>
                </tr>
              </thead>
              <tbody>
                {SAMPLE_PAYMENT_HISTORY.map((p) => (
                  <tr key={p.id} className="hover:bg-[#1D222B]">
                    <td className="term-table-td font-mono">{p.id}</td>
                    <td className="term-table-td">{p.user}</td>
                    <td className="term-table-td font-mono">{p.tier}</td>
                    <td className="term-table-td font-mono">{p.gateway}</td>
                    <td className="term-table-td font-mono">{p.amount}</td>
                    <td className="term-table-td font-mono text-[#26A69A]">{p.status}</td>
                    <td className="term-table-td font-mono text-[#929BA8]">{p.date}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'community' && (
          <div className="space-y-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!roomName.trim()) return;
                createRoom({
                  name: roomName.trim(),
                  slug: roomName.trim().toLowerCase().replace(/\s+/g, '-'),
                  description: `${roomCat} group`,
                  category: roomCat,
                });
                setRoomName('');
              }}
              className="term-surface p-3 flex flex-wrap gap-2 items-end"
            >
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[10px] text-[#929BA8] mb-1">New Group Name</label>
                <input
                  type="text"
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  placeholder="e.g., XAU/USD Tamil Desk"
                  className="term-input"
                />
              </div>
              <select
                value={roomCat}
                onChange={(e) => setRoomCat(e.target.value as typeof roomCat)}
                className="term-input w-40"
              >
                <option value="Forex">Forex</option>
                <option value="SMC">SMC</option>
                <option value="ICT">ICT</option>
                <option value="Indian Markets">Indian Markets</option>
                <option value="General">General</option>
              </select>
              <button type="submit" className="term-btn-primary">
                <Plus className="w-3.5 h-3.5" /> Create Group
              </button>
            </form>

            <div className="term-surface overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th className="term-table-th">Channel</th>
                    <th className="term-table-th">Category</th>
                    <th className="term-table-th">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {rooms.map((r) => (
                    <tr key={r.id}>
                      <td className="term-table-td font-semibold">{r.name}</td>
                      <td className="term-table-td font-mono">{r.category}</td>
                      <td className="term-table-td">
                        <button onClick={() => deleteRoom(r.id)} className="text-[#EF5350]">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="term-surface overflow-x-auto">
              <div className="px-3 py-2 border-b border-[#303743] text-xs font-bold uppercase">
                Message Moderation ({messages.length})
              </div>
              <table className="w-full text-left border-collapse">
                <tbody>
                  {messages.map((m) => (
                    <tr key={m.id}>
                      <td className="term-table-td font-semibold whitespace-nowrap">{m.senderName}</td>
                      <td className="term-table-td text-[#929BA8]">{m.content}</td>
                      <td className="term-table-td text-right">
                        <button onClick={() => deleteMessage(m.id)} className="text-[#EF5350]">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'sessions' && (
          <div className="space-y-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!sesTitle.trim()) return;
                addSession({
                  title: sesTitle.trim(),
                  instructor: 'Mr Nobody',
                  instructorRole: 'Lead Institutional Mentor',
                  category: 'London Killzone',
                  status: 'UPCOMING',
                  scheduledAt: sesWhen,
                  durationMinutes: 60,
                  description: 'Scheduled via Admin Console.',
                  requiredTier: 'Premium',
                });
                setSesTitle('');
              }}
              className="term-surface p-3 flex flex-wrap gap-2 items-end"
            >
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[10px] text-[#929BA8] mb-1">Session Title</label>
                <input
                  type="text"
                  value={sesTitle}
                  onChange={(e) => setSesTitle(e.target.value)}
                  className="term-input"
                />
              </div>
              <input
                type="text"
                value={sesWhen}
                onChange={(e) => setSesWhen(e.target.value)}
                className="term-input w-48"
              />
              <button type="submit" className="term-btn-primary">Schedule</button>
            </form>

            <div className="term-surface overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <tbody>
                  {sessions.map((s) => (
                    <tr key={s.id}>
                      <td className="term-table-td font-semibold">{s.title}</td>
                      <td className="term-table-td font-mono text-[#929BA8]">{s.scheduledAt}</td>
                      <td className="term-table-td">
                        <select
                          value={s.status}
                          onChange={(e) =>
                            updateSessionStatus(s.id, e.target.value as LiveSession['status'])
                          }
                          className="term-input w-36"
                        >
                          <option value="DEMO_STREAM">DEMO_STREAM</option>
                          <option value="UPCOMING">UPCOMING</option>
                          <option value="COMPLETED">COMPLETED</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'courses' && (
          <div className="space-y-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!crsTitle.trim()) return;
                addCourse({
                  title: crsTitle.trim(),
                  category: crsCat,
                  level: 'Intermediate',
                  instructor: 'Mr Nobody',
                  requiredTier: crsTier,
                  totalDuration: '3h 30m',
                  description: 'Created via Admin Console.',
                  lessons: [
                    { id: `l-${Date.now()}`, title: 'Module 1', duration: '30m', completed: false, type: 'video' },
                  ],
                });
                setCrsTitle('');
              }}
              className="term-surface p-3 flex flex-wrap gap-2 items-end"
            >
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[10px] text-[#929BA8] mb-1">Course Title</label>
                <input
                  type="text"
                  value={crsTitle}
                  onChange={(e) => setCrsTitle(e.target.value)}
                  className="term-input"
                />
              </div>
              <select
                value={crsCat}
                onChange={(e) => setCrsCat(e.target.value as Course['category'])}
                className="term-input w-48"
              >
                <option>Forex Fundamentals</option>
                <option>Smart Money Concepts</option>
                <option>ICT Concepts</option>
                <option>Technical Analysis</option>
                <option>Risk Management</option>
              </select>
              <select
                value={crsTier}
                onChange={(e) => setCrsTier(e.target.value as MembershipTier)}
                className="term-input w-28"
              >
                <option value="Free">Free</option>
                <option value="Premium">Premium</option>
                <option value="VIP">VIP</option>
              </select>
              <button type="submit" className="term-btn-primary">Add Course</button>
            </form>

            <div className="term-surface overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <tbody>
                  {courses.map((c) => (
                    <tr key={c.id}>
                      <td className="term-table-td font-semibold">{c.title}</td>
                      <td className="term-table-td font-mono">{c.category}</td>
                      <td className="term-table-td font-mono">{c.requiredTier}</td>
                      <td className="term-table-td text-right">
                        <button onClick={() => deleteCourse(c.id)} className="text-[#EF5350]">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'challenges' && (
          <div className="space-y-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!chgName.trim()) return;
                addChallengeConfig({
                  name: `${chgName.trim()} (SIMULATION)`,
                  accountSize: chgSize,
                  profitTargetPct: chgTarget,
                  maxDailyDrawdownPct: 5,
                  maxOverallDrawdownPct: 10,
                  minTradingDays: 5,
                  maxRiskPerTradePct: 1.0,
                });
                setChgName('');
              }}
              className="term-surface p-3 flex flex-wrap gap-2 items-end"
            >
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[10px] text-[#929BA8] mb-1">Challenge Name</label>
                <input
                  type="text"
                  value={chgName}
                  onChange={(e) => setChgName(e.target.value)}
                  className="term-input"
                />
              </div>
              <input
                type="number"
                value={chgSize}
                onChange={(e) => setChgSize(Number(e.target.value) || 10000)}
                className="term-input w-28 font-mono"
              />
              <input
                type="number"
                value={chgTarget}
                onChange={(e) => setChgTarget(Number(e.target.value) || 8)}
                className="term-input w-20 font-mono"
              />
              <button type="submit" className="term-btn-primary">Create Config</button>
            </form>

            <div className="term-surface overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <tbody>
                  {challenges.map((c) => (
                    <tr key={c.id}>
                      <td className="term-table-td font-semibold">{c.name}</td>
                      <td className="term-table-td font-mono">${c.accountSize.toLocaleString()}</td>
                      <td className="term-table-td font-mono">Target {c.profitTargetPct}%</td>
                      <td className="term-table-td font-mono">Max DD {c.maxOverallDrawdownPct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'ai' && (
          <div className="term-surface p-4 space-y-2 text-xs">
            <p className="font-bold uppercase tracking-wider">Aggregate AI Report (Simulated)</p>
            <p className="font-mono text-[#2585D6]">Score: {aiSummary.overallScore} / 100</p>
            <p className="text-[#E6EAF0]">{aiSummary.weeklySummary}</p>
            <p className="text-[#929BA8]">{aiSummary.riskAssessment}</p>
          </div>
        )}

        {tab === 'announcements' && (
          <div className="space-y-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!annTitle.trim() || !annBody.trim()) return;
                addAnnouncement({
                  title: annTitle.trim(),
                  body: annBody.trim(),
                  category: 'Platform',
                  author: 'Mr Nobody',
                });
                setAnnTitle('');
                setAnnBody('');
              }}
              className="term-surface p-3 space-y-2"
            >
              <input
                type="text"
                value={annTitle}
                onChange={(e) => setAnnTitle(e.target.value)}
                placeholder="Announcement Title"
                className="term-input"
              />
              <input
                type="text"
                value={annBody}
                onChange={(e) => setAnnBody(e.target.value)}
                placeholder="Announcement Body"
                className="term-input"
              />
              <button type="submit" className="term-btn-primary">Publish</button>
            </form>

            <div className="term-surface overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <tbody>
                  {announcements.map((a) => (
                    <tr key={a.id}>
                      <td className="term-table-td font-semibold">{a.title}</td>
                      <td className="term-table-td text-[#929BA8]">{a.body}</td>
                      <td className="term-table-td text-right">
                        <button onClick={() => deleteAnnouncement(a.id)} className="text-[#EF5350]">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'support' && (
          <div className="term-surface overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr>
                  <th className="term-table-th">ID</th>
                  <th className="term-table-th">Subject</th>
                  <th className="term-table-th">From</th>
                  <th className="term-table-th">Status</th>
                </tr>
              </thead>
              <tbody>
                {tickets.map((t) => (
                  <tr key={t.id}>
                    <td className="term-table-td font-mono">{t.id}</td>
                    <td className="term-table-td">
                      <p className="font-semibold">{t.subject}</p>
                      <p className="text-[11px] text-[#929BA8]">{t.message}</p>
                    </td>
                    <td className="term-table-td font-mono text-[#929BA8]">{t.userEmail}</td>
                    <td className="term-table-td">
                      <select
                        value={t.status}
                        onChange={(e) =>
                          updateTicketStatus(t.id, e.target.value as typeof t.status)
                        }
                        className="term-input w-28"
                      >
                        <option value="Open">Open</option>
                        <option value="In Review">In Review</option>
                        <option value="Resolved">Resolved</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </TerminalShell>
  );
};
