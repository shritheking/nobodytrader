import React, { useEffect, useState } from 'react';
import { Activity, CheckCircle2, ExternalLink, KeyRound, RefreshCw, Unplug } from 'lucide-react';
import {
  disconnectFyersApi,
  exchangeFyersAuthCode,
  fetchFyersQuotes,
  getFyersAuthUrl,
  getFyersStatus,
  reconnectFyersApi,
  saveFyersCredentials,
  verifyFyersApi,
  type FyersStatusResponse,
} from '../../services/fyers/fyersApi';

export const FyersSettingsPanel: React.FC = () => {
  const [status, setStatus] = useState<FyersStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState('');
  const [authCodeInput, setAuthCodeInput] = useState('');
  const [authUrl, setAuthUrl] = useState<string | null>(null);

  const [quoteTestSymbol, setQuoteTestSymbol] = useState('NIFTY 50');
  const [quoteTestResult, setQuoteTestResult] = useState<string | null>(null);

  const refreshStatus = async () => {
    setLoading(true);
    const s = await getFyersStatus();
    setStatus(s);
    if (s?.redirect_uri && !redirectUri) setRedirectUri(s.redirect_uri);
    setLoading(false);
  };

  useEffect(() => {
    refreshStatus();
  }, []);

  const handleSaveCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    const res = await saveFyersCredentials({
      app_id: appId || undefined,
      app_secret: appSecret || undefined,
      redirect_uri: redirectUri || undefined,
    });
    setStatus(res);
    setAppSecret('');
    setFeedback({ ok: true, text: 'Credentials encrypted and saved on backend.' });
    setLoading(false);
  };

  const handleConnectFyers = async () => {
    setLoading(true);
    setFeedback(null);
    const res = await getFyersAuthUrl();
    if (res.ok && res.auth_url) {
      setAuthUrl(res.auth_url);
      window.open(res.auth_url, '_blank', 'noopener,noreferrer');
      setFeedback({
        ok: true,
        text: 'FYERS OAuth login opened. After signing in, paste the redirected URL or auth_code below.',
      });
    } else {
      setFeedback({ ok: false, text: res.error ?? 'Failed to generate FYERS auth URL.' });
    }
    setLoading(false);
  };

  const handleExchangeCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authCodeInput.trim()) return;
    setLoading(true);
    const res = await exchangeFyersAuthCode(authCodeInput.trim());
    setStatus(res);
    if (res.ok && res.status === 'connected') {
      setFeedback({ ok: true, text: `Connected to FYERS as ${res.profile_name}.` });
      setAuthCodeInput('');
    } else {
      setFeedback({ ok: false, text: res.error ?? 'Token exchange failed.' });
    }
    setLoading(false);
  };

  const handleTestApi = async () => {
    setLoading(true);
    const res = await verifyFyersApi();
    setStatus(res);
    setFeedback({
      ok: Boolean(res.ok),
      text: res.ok
        ? `Verified live FYERS profile: ${res.profile_name}`
        : res.error ?? 'FYERS API verification failed.',
    });
    setLoading(false);
  };

  const handleReconnect = async () => {
    setLoading(true);
    const res = await reconnectFyersApi();
    setStatus(res);
    setFeedback({
      ok: Boolean(res.ok),
      text: res.ok ? 'Reconnected to FYERS API & WebSocket.' : res.error ?? 'Reconnect failed.',
    });
    setLoading(false);
  };

  const handleDisconnect = async () => {
    setLoading(true);
    const res = await disconnectFyersApi();
    setStatus(res);
    setFeedback({ ok: true, text: 'Disconnected and cleared FYERS access token.' });
    setLoading(false);
  };

  const handleTestQuote = async () => {
    const res = await fetchFyersQuotes([quoteTestSymbol]);
    setQuoteTestResult(JSON.stringify(res, null, 2));
  };

  const statusBadgeColor =
    status?.status === 'connected'
      ? 'bg-[#20B99A]/15 border-[#20B99A]/40 text-[#20B99A]'
      : status?.status === 'expired'
      ? 'bg-[#EAB308]/15 border-[#EAB308]/40 text-[#EAB308]'
      : status?.status === 'error'
      ? 'bg-[#E05D66]/15 border-[#E05D66]/40 text-[#E05D66]'
      : 'bg-[#171A20] border-[#292D35] text-[#9297A1]';

  return (
    <div className="space-y-4">
      {/* Status & Controls Header */}
      <div className="term-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#F5F5F5]">
              Market Data Settings — FYERS API v3 (Non-Trading)
            </h2>
            <p className="text-xs text-[#9297A1]">
              App Secrets and Access Tokens are encrypted on the Python FastAPI backend and never exposed to the browser.
            </p>
          </div>
          <span className={`px-3 py-1 rounded-full text-xs font-mono border uppercase ${statusBadgeColor}`}>
            {status?.status ?? 'backend offline'}
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          <button onClick={handleConnectFyers} disabled={loading} className="term-btn-primary">
            <ExternalLink className="w-3.5 h-3.5" /> Connect FYERS
          </button>
          <button onClick={handleTestApi} disabled={loading} className="term-btn-secondary">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#20B99A]" /> Test API
          </button>
          <button onClick={handleReconnect} disabled={loading} className="term-btn-secondary">
            <RefreshCw className="w-3.5 h-3.5" /> Reconnect
          </button>
          <button onClick={handleDisconnect} disabled={loading} className="term-btn-secondary text-[#E05D66]">
            <Unplug className="w-3.5 h-3.5" /> Disconnect
          </button>
          <button onClick={refreshStatus} disabled={loading} className="term-btn-secondary">
            Refresh Status
          </button>
        </div>

        {feedback && (
          <div
            className={`p-3 rounded-lg text-xs border ${
              feedback.ok
                ? 'bg-[#20B99A]/15 border-[#20B99A]/40 text-[#20B99A]'
                : 'bg-[#E05D66]/15 border-[#E05D66]/40 text-[#E05D66]'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </div>

      {/* Telemetry Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="term-panel p-3">
          <span className="text-[11px] text-[#9297A1] block">Provider</span>
          <span className="text-xs font-bold text-[#F5F5F5]">{status?.provider ?? 'FYERS API v3'}</span>
        </div>
        <div className="term-panel p-3">
          <span className="text-[11px] text-[#9297A1] block">WebSocket Status</span>
          <span className="text-xs font-mono font-bold text-[#3987E8]">{status?.ws_status ?? 'disconnected'}</span>
        </div>
        <div className="term-panel p-3">
          <span className="text-[11px] text-[#9297A1] block">Active Subscriptions</span>
          <span className="text-xs font-mono font-bold text-[#F5F5F5]">
            {status?.active_subscriptions?.length ?? 0}
          </span>
        </div>
        <div className="term-panel p-3">
          <span className="text-[11px] text-[#9297A1] block">Last Update</span>
          <span className="text-xs font-mono text-[#F5F5F5] truncate block">
            {status?.last_tick_at ?? status?.last_verified_at ?? 'Never'}
          </span>
        </div>
      </div>

      {/* OAuth Auth Code Exchange + Credentials Config */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <form onSubmit={handleExchangeCode} className="term-surface p-4 space-y-3">
          <h3 className="text-xs font-bold text-[#F5F5F5] flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-[#3987E8]" /> Complete OAuth Token Exchange
          </h3>
          <p className="text-xs text-[#9297A1]">
            Click <strong>Connect FYERS</strong> above, log in on FYERS, then paste the redirected URL (or <code>auth_code</code>) here:
          </p>
          {authUrl && (
            <a
              href={authUrl}
              target="_blank"
              rel="noreferrer"
              className="block text-[11px] font-mono text-[#3987E8] underline break-all"
            >
              {authUrl}
            </a>
          )}
          <input
            type="text"
            value={authCodeInput}
            onChange={(e) => setAuthCodeInput(e.target.value)}
            placeholder="Paste https://trade.fyers.in/...?auth_code=... or raw auth_code"
            className="term-input font-mono"
          />
          <button type="submit" disabled={loading} className="term-btn-primary w-full">
            Exchange Code &amp; Verify Connection
          </button>
        </form>

        <form onSubmit={handleSaveCredentials} className="term-surface p-4 space-y-3">
          <h3 className="text-xs font-bold text-[#F5F5F5]">
            FYERS App Credentials (Masked: {status?.app_id_masked || 'Not Set'})
          </h3>
          <div className="space-y-2">
            <input
              type="text"
              value={appId}
              onChange={(e) => setAppId(e.target.value)}
              placeholder={`FYERS App ID (${status?.app_id_masked || 'e.g. XXXXX-100'})`}
              className="term-input font-mono"
            />
            <input
              type="password"
              value={appSecret}
              onChange={(e) => setAppSecret(e.target.value)}
              placeholder={status?.app_secret_set ? 'App Secret (Configured — enter to rotate)' : 'FYERS App Secret'}
              className="term-input font-mono"
            />
            <input
              type="text"
              value={redirectUri}
              onChange={(e) => setRedirectUri(e.target.value)}
              placeholder="FYERS Redirect URI"
              className="term-input font-mono"
            />
          </div>
          <button type="submit" disabled={loading} className="term-btn-secondary w-full">
            Save Encrypted Credentials
          </button>
        </form>
      </div>

      {/* Live Quote Test & Error Logs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="term-surface p-4 space-y-2">
          <h3 className="text-xs font-bold text-[#F5F5F5] flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-[#20B99A]" /> Live Quote Verification
          </h3>
          <div className="flex gap-2">
            <select
              value={quoteTestSymbol}
              onChange={(e) => setQuoteTestSymbol(e.target.value)}
              className="term-input flex-1"
            >
              <option value="NIFTY 50">NIFTY 50</option>
              <option value="BANKNIFTY">BANKNIFTY</option>
              <option value="RELIANCE">RELIANCE</option>
              <option value="TCS">TCS</option>
              <option value="USD/INR">USD/INR</option>
              <option value="GOLD">GOLD</option>
            </select>
            <button onClick={handleTestQuote} className="term-btn-secondary shrink-0">
              Fetch Quote
            </button>
          </div>
          {quoteTestResult && (
            <pre className="p-2.5 bg-[#08090B] border border-[#292D35] rounded text-[11px] font-mono overflow-auto max-h-40 text-[#9297A1]">
              {quoteTestResult}
            </pre>
          )}
        </div>

        <div className="term-surface p-4 space-y-2">
          <h3 className="text-xs font-bold text-[#F5F5F5]">API Error Logs</h3>
          {status?.error_logs && status.error_logs.length > 0 ? (
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {status.error_logs.map((log, i) => (
                <div key={i} className="p-2 bg-[#08090B] border border-[#292D35] rounded text-[11px] font-mono">
                  <span className="text-[#9297A1] block">{log.timestamp}</span>
                  <span className="text-[#E05D66]">{log.message}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[#9297A1]">No API errors recorded.</p>
          )}
        </div>
      </div>
    </div>
  );
};
