import hashlib
import hmac
import secrets
import threading
import time
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from fyers_apiv3 import fyersModel

from integrations.fyers.token_manager import token_manager

OAUTH_STATE_TTL_SECONDS = 600
_MAX_OAUTH_STATES = 256
_OAUTH_STATES_LOCK = threading.Lock()
_OAUTH_STATES: dict[str, dict[str, Any]] = {}


def _hash_state(state: str) -> str:
    return hashlib.sha256(state.encode("utf-8")).hexdigest()


def _purge_expired_states_locked(now: float) -> None:
    expired = [key for key, entry in _OAUTH_STATES.items() if entry["expires_at"] <= now]
    for key in expired:
        _OAUTH_STATES.pop(key, None)


def clear_oauth_states() -> None:
    """Clear pending OAuth states (used by tests)."""
    with _OAUTH_STATES_LOCK:
        _OAUTH_STATES.clear()


def issue_oauth_state(actor_id: str = "") -> str:
    """Create a single-use, expiring, actor-bound CSPRNG OAuth state token."""
    raw_state = secrets.token_urlsafe(32)
    digest = _hash_state(raw_state)
    now = time.time()
    with _OAUTH_STATES_LOCK:
        _purge_expired_states_locked(now)
        if len(_OAUTH_STATES) >= _MAX_OAUTH_STATES:
            oldest_key = min(_OAUTH_STATES, key=lambda k: _OAUTH_STATES[k]["expires_at"])
            _OAUTH_STATES.pop(oldest_key, None)
        _OAUTH_STATES[digest] = {
            "digest": digest,
            "actor_id": actor_id or "",
            "expires_at": now + OAUTH_STATE_TTL_SECONDS,
        }
    return raw_state


def consume_oauth_state(state: str | None, actor_id: str = "") -> bool:
    """Validate and atomically consume an OAuth state token."""
    if not state or not isinstance(state, str):
        return False
    cleaned = state.strip()
    if not cleaned:
        return False
    candidate_digest = _hash_state(cleaned)
    now = time.time()
    with _OAUTH_STATES_LOCK:
        _purge_expired_states_locked(now)
        matched_key: str | None = None
        for key in list(_OAUTH_STATES.keys()):
            if hmac.compare_digest(key, candidate_digest):
                matched_key = key
        if matched_key is None:
            return False
        entry = _OAUTH_STATES.get(matched_key)
        if not entry or entry["expires_at"] <= now:
            _OAUTH_STATES.pop(matched_key, None)
            return False
        expected_actor = entry.get("actor_id") or ""
        if expected_actor and not hmac.compare_digest(expected_actor, actor_id or ""):
            return False
        _OAUTH_STATES.pop(matched_key, None)
        return True


def _ensure_state_param(auth_url: str, state: str) -> str:
    """Ensure the generated authorization URL carries the exact state token."""
    parsed = urlparse(auth_url)
    params = [(k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True) if k != "state"]
    params.append(("state", state))
    return urlunparse(parsed._replace(query=urlencode(params)))


def generate_fyers_auth_url(actor_id: str = "") -> dict[str, Any]:
    """Generate the official FYERS API v3 OAuth authorization URL with CSRF state."""
    creds = token_manager.get_credentials()
    app_id = creds.get("app_id", "")
    app_secret = creds.get("app_secret", "")
    redirect_uri = creds.get("redirect_uri", "")

    if not (app_id and app_secret and redirect_uri):
        return {
            "ok": False,
            "error": "FYERS_APP_ID, FYERS_APP_SECRET, and FYERS_REDIRECT_URI must be configured first.",
        }

    state = issue_oauth_state(actor_id=actor_id)
    try:
        session = fyersModel.SessionModel(
            client_id=app_id,
            secret_key=app_secret,
            redirect_uri=redirect_uri,
            response_type="code",
            grant_type="authorization_code",
            state=state,
        )
    except TypeError:
        session = fyersModel.SessionModel(
            client_id=app_id,
            secret_key=app_secret,
            redirect_uri=redirect_uri,
            response_type="code",
            grant_type="authorization_code",
        )
    auth_url = _ensure_state_param(session.generate_authcode(), state)
    return {"ok": True, "auth_url": auth_url, "state": state}


def extract_auth_code_and_state(raw_code_or_url: str) -> tuple[str, str]:
    """Extract auth_code and optional OAuth state from a raw code or redirect URL."""
    val = raw_code_or_url.strip()
    if "auth_code=" in val or ("code=" in val and "?" in val):
        parsed = urlparse(val)
        qs = parse_qsl(parsed.query, keep_blank_values=False)
        query_map: dict[str, str] = {}
        for k, v in qs:
            if k not in query_map:
                query_map[k] = v
        code = query_map.get("auth_code") or query_map.get("code") or ""
        state = query_map.get("state") or ""
        return code, state
    return val, ""


def extract_auth_code(raw_code_or_url: str) -> str:
    """Accept either a raw auth_code or the full redirected URL containing ?auth_code=..."""
    code, _state = extract_auth_code_and_state(raw_code_or_url)
    return code


def exchange_auth_code(raw_code_or_url: str) -> dict[str, Any]:
    """Exchange FYERS auth_code for an access_token and verify it via get_profile()."""
    creds = token_manager.get_credentials()
    app_id = creds.get("app_id", "")
    app_secret = creds.get("app_secret", "")
    redirect_uri = creds.get("redirect_uri", "")

    if not (app_id and app_secret and redirect_uri):
        return {"ok": False, "error": "FYERS credentials are not configured."}

    auth_code = extract_auth_code(raw_code_or_url)
    if not auth_code:
        return {"ok": False, "error": "Missing authorization code."}

    try:
        session = fyersModel.SessionModel(
            client_id=app_id,
            secret_key=app_secret,
            redirect_uri=redirect_uri,
            response_type="code",
            grant_type="authorization_code",
        )
        session.set_token(auth_code)
        response = session.generate_token()

        if response.get("s") == "ok" and response.get("access_token"):
            access_token = response["access_token"]
            token_manager.save_credentials(access_token=access_token)
            verify = verify_fyers_connection()
            return verify

        err_msg = response.get("message") or "FYERS token exchange failed."
        token_manager.set_status("error")
        token_manager.log_error("FYERS token exchange failed.")
        return {"ok": False, "error": err_msg}
    except Exception as exc:
        err = f"Token exchange failed ({type(exc).__name__})."
        token_manager.set_status("error")
        token_manager.log_error(err)
        return {"ok": False, "error": err}


def verify_fyers_connection() -> dict[str, Any]:
    """Perform a FYERS API v3 get_profile() call to verify token validity."""
    creds = token_manager.get_credentials()
    app_id = creds.get("app_id", "")
    access_token = creds.get("access_token", "")

    if not app_id:
        token_manager.set_status("disconnected")
        return {"ok": False, "status": "disconnected", "error": "FYERS_APP_ID not configured."}

    if not access_token:
        token_manager.set_status("disconnected")
        return {"ok": False, "status": "disconnected", "error": "No FYERS access token. Click Connect FYERS."}

    try:
        fyers = fyersModel.FyersModel(
            client_id=app_id,
            token=access_token,
            is_async=False,
            log_path="",
        )
        profile = fyers.get_profile()
        if profile.get("s") == "ok":
            name = profile.get("data", {}).get("name") or "FYERS User"
            token_manager.set_status("connected", profile_name=name)
            return {
                "ok": True,
                "status": "connected",
                "profile_name": name,
                "message": "FYERS API v3 verified successfully.",
            }

        msg = profile.get("message") or "FYERS verification failed."
        code = profile.get("code")
        if code in (-15, -16, -17) or "token" in msg.lower() or "expired" in msg.lower():
            token_manager.set_status("expired")
            token_manager.log_error("FYERS token expired or invalid.")
            return {"ok": False, "status": "expired", "error": msg}

        token_manager.set_status("error")
        token_manager.log_error("FYERS verification failed.")
        return {"ok": False, "status": "error", "error": msg}
    except Exception as exc:
        err = f"Verification request failed ({type(exc).__name__})."
        token_manager.set_status("error")
        token_manager.log_error(err)
        return {"ok": False, "status": "error", "error": err}
