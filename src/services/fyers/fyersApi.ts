export interface FyersStatusResponse {
  provider: string;
  configured: boolean;
  has_access_token: boolean;
  status: 'connected' | 'disconnected' | 'expired' | 'error';
  app_id_masked: string;
  app_secret_set: boolean;
  redirect_uri: string;
  profile_name: string | null;
  last_verified_at: string | null;
  error_logs: { timestamp: string; message: string }[];
  ws_status: string;
  connected_clients: number;
  active_subscriptions: string[];
  last_tick_at: string | null;
  ok?: boolean;
  error?: string;
  message?: string;
}

export interface FyersCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface FyersSymbolItem {
  symbol: string;
  fyers_symbol: string;
  name: string;
  exchange: string;
  category: string;
  precision: number;
  supported: boolean;
}

function jsonHeaders(): HeadersInit {
  return {
    'Content-Type': 'application/json',
  };
}

export async function getFyersStatus(): Promise<FyersStatusResponse | null> {
  try {
    const res = await fetch('/api/fyers/status');
    if (!res.ok) return null;
    return (await res.json()) as FyersStatusResponse;
  } catch {
    return null;
  }
}

export async function saveFyersCredentials(payload: {
  app_id?: string;
  app_secret?: string;
  redirect_uri?: string;
}): Promise<FyersStatusResponse> {
  const res = await fetch('/api/fyers/credentials', {
    method: 'POST',
    credentials: 'include',
    headers: jsonHeaders(),
    body: JSON.stringify(payload),
  });
  return (await res.json()) as FyersStatusResponse;
}

export async function getFyersAuthUrl(): Promise<{ ok: boolean; auth_url?: string; state?: string; error?: string }> {
  const res = await fetch('/api/fyers/auth-url', { credentials: 'include' });
  return (await res.json()) as { ok: boolean; auth_url?: string; state?: string; error?: string };
}

export async function exchangeFyersAuthCode(
  auth_code: string,
  state?: string
): Promise<FyersStatusResponse> {
  const res = await fetch('/api/fyers/callback', {
    method: 'POST',
    credentials: 'include',
    headers: jsonHeaders(),
    body: JSON.stringify(state ? { auth_code, state } : { auth_code }),
  });
  return (await res.json()) as FyersStatusResponse;
}

export async function verifyFyersApi(): Promise<FyersStatusResponse> {
  const res = await fetch('/api/fyers/verify', {
    method: 'POST',
    credentials: 'include',
  });
  return (await res.json()) as FyersStatusResponse;
}

export async function reconnectFyersApi(): Promise<FyersStatusResponse> {
  const res = await fetch('/api/fyers/reconnect', {
    method: 'POST',
    credentials: 'include',
  });
  return (await res.json()) as FyersStatusResponse;
}

export async function disconnectFyersApi(): Promise<FyersStatusResponse> {
  const res = await fetch('/api/fyers/disconnect', {
    method: 'POST',
    credentials: 'include',
  });
  return (await res.json()) as FyersStatusResponse;
}

export async function fetchFyersCandles(
  symbol: string,
  timeframe: string,
  days = 30
): Promise<{ ok: boolean; candles?: FyersCandle[]; error?: string; fyers_symbol?: string }> {
  try {
    const params = new URLSearchParams({ symbol, timeframe, days: String(days) });
    const res = await fetch(`/api/market/candles?${params.toString()}`);
    return (await res.json()) as {
      ok: boolean;
      candles?: FyersCandle[];
      error?: string;
      fyers_symbol?: string;
    };
  } catch {
    return { ok: false, error: 'Backend API unreachable' };
  }
}

export async function fetchFyersQuotes(
  symbols: string[]
): Promise<{ ok: boolean; quotes?: unknown[]; error?: string }> {
  try {
    const params = new URLSearchParams({ symbols: symbols.join(',') });
    const res = await fetch(`/api/market/quotes?${params.toString()}`);
    return (await res.json()) as { ok: boolean; quotes?: unknown[]; error?: string };
  } catch {
    return { ok: false, error: 'Backend API unreachable' };
  }
}

export function createMarketWebSocketUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/market-data`;
}
