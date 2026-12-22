import type { LiveSession, UserProfile } from '../../types';

export interface SessionChatMessage {
  id: string;
  user: string;
  text: string;
}

export interface ClassroomSession extends LiveSession {
  meetCode?: string | null;
}

function adminHeaders(): HeadersInit {
  return {
    'Content-Type': 'application/json',
    'x-admin-role': 'admin',
  };
}

export async function fetchSessions(): Promise<ClassroomSession[] | null> {
  try {
    const res = await fetch('/api/sessions');
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; sessions?: ClassroomSession[] };
    return data.ok && Array.isArray(data.sessions) ? data.sessions : null;
  } catch {
    return null;
  }
}

export async function fetchSessionRoster(): Promise<UserProfile[] | null> {
  try {
    const res = await fetch('/api/sessions/roster');
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; users?: UserProfile[] };
    return data.ok && Array.isArray(data.users) ? data.users : null;
  } catch {
    return null;
  }
}

export async function fetchSessionChat(sessionId: string): Promise<SessionChatMessage[] | null> {
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/chat`);
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; messages?: SessionChatMessage[] };
    return data.ok && Array.isArray(data.messages) ? data.messages : null;
  } catch {
    return null;
  }
}

export async function postSessionChat(
  sessionId: string,
  user: string,
  text: string
): Promise<SessionChatMessage | null> {
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user, text }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; message?: SessionChatMessage };
    return data.ok && data.message ? data.message : null;
  } catch {
    return null;
  }
}

export async function persistAdminSession(session: Omit<LiveSession, 'id'>): Promise<void> {
  try {
    await fetch('/api/sessions', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(session),
    });
  } catch {
    /* Admin dashboard keeps working from PlatformContext if the API is down. */
  }
}

export async function persistAdminSessionStatus(
  sessionId: string,
  status: LiveSession['status']
): Promise<void> {
  try {
    await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      headers: adminHeaders(),
      body: JSON.stringify({ status }),
    });
  } catch {
    /* Admin dashboard keeps working from PlatformContext if the API is down. */
  }
}

export function meetSignalingUrl(code: string, name: string): string {
  const configured = (import.meta.env.VITE_SIGNALING_URL as string | undefined)?.replace(/\/$/, '');
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const base = configured || `${proto}//${window.location.host}`;
  return `${base}/ws/meet/${encodeURIComponent(code)}?name=${encodeURIComponent(name)}`;
}
