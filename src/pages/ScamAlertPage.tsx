import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert } from 'lucide-react';
import { TerminalShell } from '../components/layout/TerminalShell';
import { usePlatform } from '../context/PlatformContext';

const OFFICIAL_HANDLES = ['@mrnobody', 'trader@mrnobodytrader.com', 'admin@mrnobodytrader.com'];

export const ScamAlertPage: React.FC = () => {
  const { submitTicket } = usePlatform();
  const [query, setQuery] = useState('');
  const [verifyResult, setVerifyResult] = useState<'idle' | 'official' | 'unverified'>('idle');

  const [reporterEmail, setReporterEmail] = useState('');
  const [suspectHandle, setSuspectHandle] = useState('');
  const [details, setDetails] = useState('');
  const [reported, setReported] = useState(false);

  const handleVerify = (e: React.FormEvent) => {
    e.preventDefault();
    const norm = query.trim().toLowerCase();
    if (!norm) return;
    setVerifyResult(OFFICIAL_HANDLES.includes(norm) ? 'official' : 'unverified');
  };

  const handleReport = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reporterEmail.trim() || !suspectHandle.trim()) return;
    submitTicket({
      userName: reporterEmail.split('@')[0],
      userEmail: reporterEmail.trim(),
      subject: `Scam / Impersonation Report: ${suspectHandle.trim()}`,
      message: details.trim() || `Reported suspicious account: ${suspectHandle.trim()}`,
    });
    setReported(true);
    setSuspectHandle('');
    setDetails('');
  };

  return (
    <TerminalShell>
      <div className="space-y-4" data-enter>
        <div className="term-surface p-4 sm:p-5 border-l-2 border-l-[#E05D66] flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-[#E05D66]">
              <ShieldAlert className="w-5 h-5" />
              <h1 className="fluid-h2 text-[#F5F5F5]">Scam Alert &amp; Official Verification</h1>
            </div>
            <p className="text-xs sm:text-sm text-[#9297A1]">
              MR NOBODY TRADER will never DM you asking for investment deposits, UPI transfers, or guaranteed profits.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Official Rules & Handle Verifier */}
          <div className="lg:col-span-6 space-y-4">
            <form onSubmit={handleVerify} className="term-surface p-4 space-y-3">
              <h2 className="text-sm font-bold text-[#F5F5F5]">Verify Official Handle or Email</h2>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setVerifyResult('idle');
                  }}
                  placeholder="Enter handle (e.g. @mrnobody)..."
                  className="term-input flex-1"
                />
                <button type="submit" className="term-btn-primary shrink-0">
                  Verify
                </button>
              </div>
              {verifyResult === 'official' && (
                <div className="p-3 rounded-lg bg-[#20B99A]/15 border border-[#20B99A]/40 text-xs text-[#20B99A] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Verified Official MR NOBODY TRADER handle.</span>
                </div>
              )}
              {verifyResult === 'unverified' && (
                <div className="p-3 rounded-lg bg-[#E05D66]/15 border border-[#E05D66]/40 text-xs text-[#E05D66] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>Not in our official registry. Do not send funds or credentials.</span>
                </div>
              )}
            </form>

            <div className="term-surface p-4 space-y-2.5">
              <h2 className="text-sm font-bold text-[#F5F5F5]">Zero-Tolerance Security Rules</h2>
              <ul className="space-y-2 text-xs text-[#9297A1]">
                <li className="p-2.5 bg-[#171A20] border border-[#292D35] rounded-lg">
                  1. No account management or "10x profit schemes" on Telegram, WhatsApp, or Instagram.
                </li>
                <li className="p-2.5 bg-[#171A20] border border-[#292D35] rounded-lg">
                  2. Official memberships are managed strictly inside the MR NOBODY TRADER platform.
                </li>
                <li className="p-2.5 bg-[#171A20] border border-[#292D35] rounded-lg">
                  3. Practice Arena challenges are strictly educational simulations, never paid prop payouts.
                </li>
              </ul>
            </div>
          </div>

          {/* Report Impersonator Form */}
          <form onSubmit={handleReport} className="lg:col-span-6 term-surface p-4 space-y-3 h-fit">
            <h2 className="text-sm font-bold text-[#F5F5F5]">Report an Impersonator or Scam</h2>
            <p className="text-xs text-[#9297A1]">
              Reports are routed directly to the Admin Control Center support queue.
            </p>
            {reported ? (
              <div className="p-3 rounded-lg bg-[#20B99A]/15 border border-[#20B99A]/40 text-xs text-[#20B99A]">
                Report submitted to Admin Desk. Thank you for protecting the community.
              </div>
            ) : (
              <>
                <div>
                  <label className="block text-xs text-[#9297A1] mb-1">Your Email</label>
                  <input
                    type="email"
                    required
                    value={reporterEmail}
                    onChange={(e) => setReporterEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="term-input"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#9297A1] mb-1">Suspicious Handle / URL</label>
                  <input
                    type="text"
                    required
                    value={suspectHandle}
                    onChange={(e) => setSuspectHandle(e.target.value)}
                    placeholder="e.g. @mrnobody_vip_signals"
                    className="term-input"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#9297A1] mb-1">Details</label>
                  <textarea
                    rows={3}
                    value={details}
                    onChange={(e) => setDetails(e.target.value)}
                    placeholder="Describe what happened..."
                    className="term-input"
                  />
                </div>
                <button type="submit" className="term-btn-primary w-full">
                  Submit Scam Report
                </button>
              </>
            )}
          </form>
        </div>
      </div>
    </TerminalShell>
  );
};
