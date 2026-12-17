// Nobody Meet client: scheduled sessions + signaling transport.
//
// Signaling transports, in order:
// 1. VITE_SIGNALING_URL (ws/wss base of a FastAPI signaling host), else
//    same-origin /ws/meet (FastAPI serving the app, or Vite dev proxy).
// 2. Polling fallback via api/meet-signaling.js (Vercel + KV) when the
//    WebSocket cannot connect — WebSockets cannot run on Vercel functions.

export interface MeetSession {
  id: string;
  code: string;
  title: string;
  agenda: string;
  hostName: string;
  startTime: string | null;
  durationMinutes: number;
  timezone: string;
  status: string;
  joinPath: string;
  participantCount?: number;
}

export interface MeetPeer {
  peerId: string;
  name: string;
  role: 'host' | 'participant';
  mic: boolean;
  cam: boolean;
  hand: boolean;
  sharing: boolean;
}

export type MeetMessage = {
  type: string;
  [key: string]: unknown;
};

async function jsonFetch(path: string, init?: RequestInit) {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

export async function listMeetSessions(): Promise<{
  ok: boolean;
  meetings: MeetSession[];
  message?: string;
}> {
  // FastAPI shape first, then the serverless polling store.
  try {
    const { status, data } = await jsonFetch('/api/meet/meetings');
    if (status === 200 && Array.isArray(data.meetings)) {
      return { ok: true, meetings: data.meetings };
    }
  } catch { /* fall through */ }
  try {
    const { status, data } = await jsonFetch('/api/meet-signaling?action=list-meetings');
    if (status === 200 && Array.isArray(data.meetings)) {
      return { ok: true, meetings: data.meetings };
    }
    return { ok: false, meetings: [], message: data.message };
  } catch {
    return { ok: false, meetings: [], message: 'Could not reach the Nobody Meet backend.' };
  }
}

export async function createMeetSession(input: {
  title: string;
  agenda: string;
  hostName: string;
  startTime: string | null;
  durationMinutes: number;
}): Promise<{ ok: boolean; meeting?: MeetSession; message?: string }> {
  const body = {
    title: input.title,
    agenda: input.agenda,
    host_name: input.hostName,
    hostName: input.hostName,
    start_time: input.startTime,
    startTime: input.startTime,
    duration: input.durationMinutes,
    durationMinutes: input.durationMinutes,
    timezone: 'Asia/Kolkata',
  };
  try {
    const { status, data } = await jsonFetch('/api/meet/meetings', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if ((status === 200 || status === 201) && data.meeting) {
      return { ok: true, meeting: data.meeting };
    }
    if (status === 401) return { ok: false, message: 'Sign in to schedule a Nobody Meet session.' };
    if (status !== 404) return { ok: false, message: data.message || data.detail || 'Could not create the session.' };
  } catch { /* fall through to serverless */ }
  try {
    const { status, data } = await jsonFetch('/api/meet-signaling?action=create-meeting', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if ((status === 200 || status === 201) && data.meeting) {
      return { ok: true, meeting: data.meeting };
    }
    return { ok: false, message: data.message || 'Could not create the session.' };
  } catch {
    return { ok: false, message: 'Could not reach the Nobody Meet backend.' };
  }
}

export async function cancelMeetSession(code: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const { status, data } = await jsonFetch(`/api/meet/meetings/${encodeURIComponent(code)}`, {
      method: 'DELETE',
    });
    if (status === 200) return { ok: true };
    if (status !== 404) return { ok: false, message: data.detail || data.message };
  } catch { /* fall through */ }
  try {
    const { status, data } = await jsonFetch(
      `/api/meet-signaling?action=cancel-meeting&code=${encodeURIComponent(code)}`,
      { method: 'POST', body: '{}' },
    );
    return status === 200 ? { ok: true } : { ok: false, message: data.message };
  } catch {
    return { ok: false, message: 'Could not reach the Nobody Meet backend.' };
  }
}

// ------------------------------------------------------------ signaling
export interface SignalingTransport {
  mode: 'websocket' | 'polling';
  send: (message: MeetMessage) => void;
  close: () => void;
}

function signalingWsUrl(code: string, name: string): string {
  const configured = (import.meta.env.VITE_SIGNALING_URL as string | undefined)?.trim();
  if (configured) {
    return `${configured.replace(/\/$/, '')}/ws/meet/${encodeURIComponent(code)}?name=${encodeURIComponent(name)}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/meet/${encodeURIComponent(code)}?name=${encodeURIComponent(name)}`;
}

/**
 * Connect signaling. Resolves with the transport after the welcome message
 * is delivered to onMessage. Tries WebSocket first, then polling fallback.
 */
export function connectSignaling(
  code: string,
  name: string,
  onMessage: (message: MeetMessage) => void,
  onClose: (reason: string) => void,
): Promise<SignalingTransport> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(signalingWsUrl(code, name));
    const timer = window.setTimeout(() => {
      if (!settled) {
        try { ws.close(); } catch { /* noop */ }
        startPolling();
      }
    }, 6000);

    const startPolling = () => {
      connectPolling(code, name, onMessage, onClose)
        .then((transport) => {
          if (!settled) { settled = true; resolve(transport); }
        })
        .catch((err) => {
          if (!settled) { settled = true; reject(err); }
        });
    };

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data) as MeetMessage;
        onMessage(message);
        if (!settled && message.type === 'welcome') {
          settled = true;
          window.clearTimeout(timer);
          resolve({
            mode: 'websocket',
            send: (msg) => {
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
            },
            close: () => { try { ws.close(); } catch { /* noop */ } },
          });
        }
      } catch { /* ignore malformed */ }
    };
    ws.onerror = () => {
      if (!settled) {
        window.clearTimeout(timer);
        startPolling();
      }
    };
    ws.onclose = () => {
      if (settled) onClose('connection-closed');
    };
  });
}

async function connectPolling(
  code: string,
  name: string,
  onMessage: (message: MeetMessage) => void,
  onClose: (reason: string) => void,
): Promise<SignalingTransport> {
  const peerId = Math.random().toString(36).slice(2, 14);
  const { status, data } = await jsonFetch('/api/meet-signaling?action=join', {
    method: 'POST',
    body: JSON.stringify({ code, peerId, name }),
  });
  if (status !== 200) {
    throw new Error(
      data.message ||
        'Nobody Meet signaling is not configured. Deploy the FastAPI signaling host (VITE_SIGNALING_URL) or configure KV for polling signaling.',
    );
  }
  onMessage(data as MeetMessage);

  let closed = false;
  const poll = async () => {
    while (!closed) {
      try {
        const res = await jsonFetch(
          `/api/meet-signaling?action=poll&code=${encodeURIComponent(code)}&peerId=${encodeURIComponent(peerId)}`,
        );
        if (res.status === 200) {
          for (const message of res.data.messages || []) onMessage(message);
          if (Array.isArray(res.data.participants)) {
            onMessage({ type: 'participants', participants: res.data.participants });
          }
        }
      } catch { /* keep polling */ }
      await new Promise((r) => setTimeout(r, 1200));
    }
  };
  void poll();

  const post = (action: string, body: Record<string, unknown>) =>
    jsonFetch(`/api/meet-signaling?action=${action}`, {
      method: 'POST',
      body: JSON.stringify({ code, peerId, ...body }),
    }).catch(() => undefined);

  return {
    mode: 'polling',
    send: (message) => {
      if (message.type === 'offer' || message.type === 'answer' || message.type === 'ice') {
        void post('signal', { from: peerId, to: message.to, type: message.type, payload: message.payload });
      } else if (message.type === 'chat') {
        void post('chat', { name, text: message.text });
      } else if (message.type === 'presence') {
        void post('presence', {
          mic: message.mic, cam: message.cam, hand: message.hand, sharing: message.sharing,
        });
      } else if (['mute-request', 'remove', 'end'].includes(message.type)) {
        void post('host-control', { control: message.type, to: message.to });
        if (message.type === 'end') onMessage({ type: 'ended', from: peerId });
      }
    },
    close: () => {
      closed = true;
      void post('leave', {});
      onClose('left');
    },
  };
}
