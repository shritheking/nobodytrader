import type { UserProfile } from '../../types';

// Same /api/auth/* paths on FastAPI (local/hosted) and Vercel serverless
// (vercel.json rewrites /api/auth/:action -> api/auth.js). Session lives in
// an httpOnly cookie; the frontend never stores the token.
export interface AuthResult {
  ok: boolean;
  user?: UserProfile;
  error?: string;
  message?: string;
  missing?: string[];
}

async function authFetch(path: string, init?: RequestInit): Promise<AuthResult> {
  try {
    const res = await fetch(path, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ...init,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      return {
        ok: false,
        error: data.error,
        message:
          data.message ||
          (res.status === 503
            ? 'Login backend is not configured yet on the server.'
            : 'Something went wrong. Please try again.'),
        missing: data.missing,
      };
    }
    return { ok: true, user: data.user as UserProfile };
  } catch {
    return {
      ok: false,
      message: 'Could not reach the login backend. Check your connection and try again.',
    };
  }
}

export function signup(name: string, email: string, password: string) {
  return authFetch('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ name, email, password }),
  });
}

export function login(email: string, password: string) {
  return authFetch('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export function fetchMe() {
  return authFetch('/api/auth/me');
}

export function logoutRequest() {
  return authFetch('/api/auth/logout', { method: 'POST', body: '{}' });
}

export function changePassword(currentPassword: string, newPassword: string) {
  return authFetch('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({
      current_password: currentPassword,
      new_password: newPassword,
    }),
  });
}
