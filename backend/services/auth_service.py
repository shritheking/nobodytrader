"""Real user authentication backend (signup/login/sessions).

- Passwords: bcrypt (cost 12). Legacy PBKDF2 hashes still verify and are
  upgraded to bcrypt on the next successful login.
- Sessions: HMAC-SHA256 signed, expiring tokens (``AUTH_SECRET`` env) backed
  by a server-side session table so logout / password change can revoke.
- Storage: SQLite at ``AUTH_DB_PATH`` (default ``backend/auth.db``,
  git-ignored). SQLite is fine for a single FastAPI host; it is NOT durable
  on Vercel serverless — the serverless equivalent (``api/auth.js``) uses
  Upstash/Vercel KV instead.
- Roles: ``member`` by default. ``admin`` only for emails listed in the
  ``ADMIN_EMAILS`` env allowlist (checked at signup, login and /me, so
  adding an email there promotes that account on next login).
- If ``AUTH_SECRET`` is unset and the app runs in production
  (``APP_ENV=production``), token issuing is refused with a clear
  not-configured error instead of silently using a weak secret. In local
  development an ephemeral per-process secret is generated (sessions do not
  survive a restart) so the app can be tried without setup.
"""

from __future__ import annotations

import base64
import hashlib
import hmac

import bcrypt
import json
import os
import re
import secrets
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from config.settings import settings

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PBKDF2_ITERATIONS = 310_000
TOKEN_TTL_SECONDS = 7 * 24 * 3600
COOKIE_NAME = "nt_session"


class AuthError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def _now() -> int:
    return int(time.time())


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


# ---------------------------------------------------------------- passwords
def hash_password(password: str) -> str:
    digest = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=12))
    return digest.decode("ascii")


def verify_password(password: str, stored: str) -> bool:
    try:
        raw = password.encode("utf-8")
        if stored.startswith("$2a$") or stored.startswith("$2b$") or stored.startswith("$2y$"):
            return bcrypt.checkpw(raw, stored.encode("ascii"))
        scheme, iterations, salt_b64, digest_b64 = stored.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256",
            raw,
            _b64url_decode(salt_b64),
            int(iterations),
        )
        return hmac.compare_digest(_b64url(digest), digest_b64)
    except Exception:
        return False


def password_needs_rehash(stored: str) -> bool:
    return not str(stored).startswith("$2")


def email_delivery_configured() -> bool:
    return bool(
        os.getenv("RESEND_API_KEY", "").strip()
        and os.getenv("EMAIL_FROM", "").strip()
        and os.getenv("APP_BASE_URL", "").strip()
    )


def reset_link(email: str, token: str) -> str:
    base = os.getenv("APP_BASE_URL", "").strip().rstrip("/")
    from urllib.parse import quote

    return f"{base}/#reset-password?email={quote(email)}&token={quote(token)}"


def send_reset_email(email: str, token: str) -> bool:
    """Send a reset link through Resend. Never raises and never returns secrets."""
    if not email_delivery_configured():
        return False
    import json
    import urllib.error
    import urllib.request

    payload = json.dumps({
        "from": os.getenv("EMAIL_FROM", "").strip(),
        "to": [email],
        "subject": "Reset your NobodyTrader password",
        "text": (
            "Use this link to choose a new password. It expires in 30 minutes.\n\n"
            f"{reset_link(email, token)}\n"
        ),
    }).encode("utf-8")
    request = urllib.request.Request(
        "https://api.resend.com/emails",
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {os.getenv('RESEND_API_KEY', '').strip()}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return 200 <= int(response.status) < 300
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return False


# ------------------------------------------------------------------- secret
_dev_secret: str | None = None


def auth_secret() -> str:
    """Return the signing secret or raise a clear not-configured error."""
    global _dev_secret
    configured = settings.auth_secret
    if configured:
        return configured
    if settings.app_env == "production":
        raise AuthError(
            503,
            "not_configured",
            "AUTH_SECRET is not set on the server. Set AUTH_SECRET in the "
            "server environment to enable login/signup.",
        )
    if _dev_secret is None:
        _dev_secret = secrets.token_hex(32)
    return _dev_secret


def auth_configured() -> bool:
    return bool(settings.auth_secret) or settings.app_env != "production"


# -------------------------------------------------------------------- store
class AuthStore:
    def __init__(self, db_path: str):
        self.db_path = db_path
        self._lock = threading.Lock()
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock, self._conn:
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    email TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL,
                    handle TEXT NOT NULL DEFAULT '',
                    role TEXT NOT NULL DEFAULT 'member',
                    tier TEXT NOT NULL DEFAULT 'Free',
                    status TEXT NOT NULL DEFAULT 'active',
                    password_hash TEXT NOT NULL,
                    token_version INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    jti TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    expires_at INTEGER NOT NULL,
                    revoked INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS password_resets (
                    token_hash TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    expires_at INTEGER NOT NULL,
                    used INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );
                """
            )

    def create_user(self, email: str, name: str, password_hash: str, role: str):
        user = {
            "id": f"usr-{uuid.uuid4().hex[:16]}",
            "email": email,
            "name": name,
            "handle": "@" + re.sub(r"[^a-z0-9_]+", "_", email.split("@")[0].lower()),
            "role": role,
            "tier": "Free",
            "status": "active",
            "password_hash": password_hash,
            "token_version": 1,
            "created_at": _now_iso(),
            "updated_at": _now_iso(),
        }
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT INTO users (id,email,name,handle,role,tier,status,"
                "password_hash,token_version,created_at,updated_at) "
                "VALUES (:id,:email,:name,:handle,:role,:tier,:status,"
                ":password_hash,:token_version,:created_at,:updated_at)",
                user,
            )
        return user

    def get_by_email(self, email: str):
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM users WHERE email = ?", (email,)
            ).fetchone()
        return dict(row) if row else None

    def get_by_id(self, user_id: str):
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM users WHERE id = ?", (user_id,)
            ).fetchone()
        return dict(row) if row else None

    def update_user(self, user_id: str, **fields):
        allowed = {"name", "handle", "role", "tier", "status", "password_hash",
                   "token_version"}
        updates = {k: v for k, v in fields.items() if k in allowed}
        if not updates:
            return self.get_by_id(user_id)
        updates["updated_at"] = _now_iso()
        assignments = ", ".join(f"{k} = ?" for k in updates)
        with self._lock, self._conn:
            self._conn.execute(
                f"UPDATE users SET {assignments} WHERE id = ?",
                [*updates.values(), user_id],
            )
        return self.get_by_id(user_id)

    def create_session(self, jti: str, user_id: str, expires_at: int):
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT INTO sessions (jti,user_id,expires_at,revoked,created_at)"
                " VALUES (?,?,?,0,?)",
                (jti, user_id, expires_at, _now_iso()),
            )

    def get_session(self, jti: str):
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM sessions WHERE jti = ?", (jti,)
            ).fetchone()
        return dict(row) if row else None

    def revoke_session(self, jti: str):
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE sessions SET revoked = 1 WHERE jti = ?", (jti,)
            )

    def create_password_reset(self, user_id: str, token_hash: str, expires_at: int):
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0",
                (user_id,),
            )
            self._conn.execute(
                """
                INSERT INTO password_resets (token_hash, user_id, expires_at, used, created_at)
                VALUES (?, ?, ?, 0, ?)
                """,
                (token_hash, user_id, expires_at, _now_iso()),
            )

    def consume_password_reset(self, token_hash: str):
        with self._lock, self._conn:
            row = self._conn.execute(
                "SELECT * FROM password_resets WHERE token_hash = ?", (token_hash,)
            ).fetchone()
            if not row or row["used"] or row["expires_at"] <= _now():
                return None
            self._conn.execute(
                "UPDATE password_resets SET used = 1 WHERE token_hash = ?",
                (token_hash,),
            )
        return dict(row)

    def revoke_user_sessions(self, user_id: str, except_jti: str | None = None):
        with self._lock, self._conn:
            if except_jti:
                self._conn.execute(
                    "UPDATE sessions SET revoked = 1 WHERE user_id = ? AND jti != ?",
                    (user_id, except_jti),
                )
            else:
                self._conn.execute(
                    "UPDATE sessions SET revoked = 1 WHERE user_id = ?", (user_id,)
                )


# ------------------------------------------------------------------- tokens
def issue_token(store: AuthStore, user: dict[str, Any]) -> tuple[str, int]:
    secret = auth_secret()  # raises 503 in production when unset
    jti = uuid.uuid4().hex
    expires_at = _now() + TOKEN_TTL_SECONDS
    payload = {
        "sub": user["id"],
        "email": user["email"],
        "role": user["role"],
        "jti": jti,
        "tv": user["token_version"],
        "iat": _now(),
        "exp": expires_at,
    }
    body = _b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signature = hmac.new(
        secret.encode("utf-8"), f"v1.{body}".encode("ascii"), hashlib.sha256
    ).digest()
    store.create_session(jti, user["id"], expires_at)
    return f"v1.{body}.{_b64url(signature)}", expires_at


def verify_token(store: AuthStore, token: str) -> dict[str, Any]:
    """Return the authenticated user or raise AuthError(401)."""
    invalid = AuthError(401, "unauthorized", "Session is invalid or expired. Please sign in again.")
    try:
        version, body, signature = token.split(".", 2)
        if version != "v1":
            raise ValueError("bad version")
        expected = hmac.new(
            auth_secret().encode("utf-8"),
            f"v1.{body}".encode("ascii"),
            hashlib.sha256,
        ).digest()
        if not hmac.compare_digest(_b64url(expected), signature):
            raise ValueError("bad signature")
        payload = json.loads(_b64url_decode(body))
    except AuthError:
        raise
    except Exception:
        raise invalid from None
    if int(payload.get("exp") or 0) <= _now():
        raise invalid
    session = store.get_session(str(payload.get("jti") or ""))
    if not session or session["revoked"] or session["expires_at"] <= _now():
        raise invalid
    user = store.get_by_id(str(payload.get("sub") or ""))
    if not user or user["status"] == "suspended":
        raise invalid
    if int(payload.get("tv") or 0) != int(user["token_version"]):
        raise invalid
    return sync_role(store, user)


# --------------------------------------------------------------------- roles
def role_for_email(email: str) -> str:
    normalized = email.lower()
    if normalized in settings.admin_emails:
        return "admin"
    if normalized in settings.mentor_emails:
        return "mentor"
    return "member"


def sync_role(store: AuthStore, user: dict[str, Any]) -> dict[str, Any]:
    """ADMIN_EMAILS and MENTOR_EMAILS allowlists are authoritative for roles."""
    wanted = role_for_email(user["email"])
    if user["role"] != wanted:
        updated = store.update_user(user["id"], role=wanted)
        if updated:
            return updated
    return user


def public_user(user: dict[str, Any]) -> dict[str, Any]:
    initials = "".join(part[0] for part in user["name"].split()[:2]).upper() or "NT"
    return {
        "id": user["id"],
        "name": user["name"],
        "handle": user.get("handle") or "",
        "email": user["email"],
        "role": user["role"],
        "tier": user.get("tier") or "Free",
        "status": user.get("status") or "active",
        "online": True,
        "joinedAt": (user.get("created_at") or "")[:10],
        "avatarInitials": initials,
        "bio": "",
        "specialty": "",
        "country": "India",
        "preferredLanguage": "English",
        "experience": "",
    }


# ---------------------------------------------------------------- validation
def validate_signup(email: str, name: str, password: str) -> tuple[str, str]:
    email = (email or "").strip().lower()
    name = (name or "").strip()
    if not EMAIL_RE.match(email) or len(email) > 254:
        raise AuthError(422, "invalid_email", "Enter a valid email address.")
    if len(name) < 2 or len(name) > 80:
        raise AuthError(422, "invalid_name", "Enter your name (2-80 characters).")
    validate_password(password)
    return email, name


def validate_password(password: str) -> None:
    if not password or len(password) < 8 or len(password) > 72:
        raise AuthError(
            422, "weak_password", "Password must be 8 to 72 characters."
        )


# --------------------------------------------------------------- rate limiting
_attempts: dict[str, list[int]] = {}
_attempts_lock = threading.Lock()


def rate_limit_exceeded(key: str, limit: int, window: int = 900) -> bool:
    now = _now()
    with _attempts_lock:
        recent = [t for t in _attempts.get(key, []) if now - t < window]
        _attempts[key] = recent
        return len(recent) >= limit


def rate_limit(key: str, limit: int | None = None, window: int = 900) -> None:
    max_attempts = limit or int(os.getenv("AUTH_RATE_LIMIT", "20"))
    now = _now()
    with _attempts_lock:
        recent = [t for t in _attempts.get(key, []) if now - t < window]
        if len(recent) >= max_attempts:
            raise AuthError(
                429, "rate_limited",
                "Too many attempts. Please wait a few minutes and try again.",
            )
        recent.append(now)
        _attempts[key] = recent


_store: AuthStore | None = None
_store_path: str | None = None


def get_auth_store() -> AuthStore:
    global _store, _store_path
    path = settings.auth_db_path
    if _store is None or _store_path != path:
        _store = AuthStore(path)
        _store_path = path
    return _store
