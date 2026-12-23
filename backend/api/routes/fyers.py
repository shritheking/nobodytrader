"""FYERS API v3 credential, OAuth, and connection management routes.

Client-supplied ``X-Admin-Role`` headers are NOT accepted. All credential,
OAuth, verification, reconnect, and disconnect operations require a verified
administrator session or a valid ``X-Admin-Key`` matching ``ADMIN_API_KEY``
(constant-time comparison with brute-force rate limiting).

OAuth authorization URLs embed a single-use, expiring, actor-bound CSRF
``state`` token that must match on callback before exchanging ``auth_code``.
"""

from __future__ import annotations

from urllib.parse import urlparse

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, Field

from api.routes.sessions import _require_admin
from integrations.fyers.authentication import (
    consume_oauth_state,
    exchange_auth_code,
    extract_auth_code_and_state,
    generate_fyers_auth_url,
    verify_fyers_connection,
)
from integrations.fyers.token_manager import token_manager
from integrations.fyers.websocket import fyers_ws_manager

router = APIRouter(prefix="/api/fyers", tags=["FYERS Auth & Settings"])


def _actor_id(admin_user: dict | None) -> str:
    if admin_user and admin_user.get("id"):
        return f"user:{admin_user['id']}"
    return "admin-key"


def _validate_redirect_uri(uri: str | None) -> str | None:
    if uri is None:
        return None
    cleaned = uri.strip()
    if not cleaned:
        return cleaned
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(
            status_code=422,
            detail="redirect_uri must be a valid http:// or https:// URL.",
        )
    return cleaned


class CredentialsPayload(BaseModel):
    app_id: str | None = Field(default=None, max_length=128)
    app_secret: str | None = Field(default=None, max_length=256)
    redirect_uri: str | None = Field(default=None, max_length=512)


class CallbackPayload(BaseModel):
    auth_code: str = Field(..., min_length=1, max_length=2048)
    state: str | None = Field(default=None, max_length=512)


@router.get("/status")
def get_fyers_status():
    status = token_manager.get_public_status()
    ws = fyers_ws_manager.get_status()
    return {**status, **ws}


@router.post("/credentials")
def save_fyers_credentials(
    payload: CredentialsPayload,
    request: Request,
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    redirect_uri = _validate_redirect_uri(payload.redirect_uri)
    token_manager.save_credentials(
        app_id=payload.app_id,
        app_secret=payload.app_secret,
        redirect_uri=redirect_uri,
    )
    return {"ok": True, **token_manager.get_public_status()}


@router.get("/auth-url")
def get_auth_url(
    request: Request,
    x_admin_key: str | None = Header(default=None),
):
    admin_user = _require_admin(request, x_admin_key)
    return generate_fyers_auth_url(actor_id=_actor_id(admin_user))


@router.post("/callback")
def post_oauth_callback(
    payload: CallbackPayload,
    request: Request,
    x_admin_key: str | None = Header(default=None),
):
    admin_user = _require_admin(request, x_admin_key)
    auth_code, embedded_state = extract_auth_code_and_state(payload.auth_code)
    state = (payload.state or embedded_state or "").strip()
    if not consume_oauth_state(state, actor_id=_actor_id(admin_user)):
        raise HTTPException(
            status_code=400,
            detail="Invalid, expired, or missing OAuth state parameter.",
        )
    res = exchange_auth_code(auth_code)
    if res.get("ok"):
        fyers_ws_manager.start_upstream()
    return {**res, **token_manager.get_public_status()}


@router.get("/callback")
def get_oauth_callback(
    request: Request,
    auth_code: str | None = None,
    state: str | None = None,
    s: str | None = None,
    x_admin_key: str | None = Header(default=None),
):
    """Handles direct browser OAuth redirect with admin auth and CSRF state check."""
    admin_user = _require_admin(request, x_admin_key)
    if not auth_code:
        raise HTTPException(
            status_code=400,
            detail=f"Missing auth_code query parameter ({s or 'error'}).",
        )
    if not consume_oauth_state(state, actor_id=_actor_id(admin_user)):
        raise HTTPException(
            status_code=400,
            detail="Invalid, expired, or missing OAuth state parameter.",
        )
    res = exchange_auth_code(auth_code)
    if res.get("ok"):
        fyers_ws_manager.start_upstream()
    return res


@router.post("/verify")
def verify_api(
    request: Request,
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    res = verify_fyers_connection()
    if res.get("ok"):
        fyers_ws_manager.start_upstream()
    return {**res, **token_manager.get_public_status(), **fyers_ws_manager.get_status()}


@router.post("/reconnect")
def reconnect_fyers(
    request: Request,
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    fyers_ws_manager.stop_upstream()
    res = verify_fyers_connection()
    if res.get("ok"):
        fyers_ws_manager.start_upstream()
    return {**res, **token_manager.get_public_status(), **fyers_ws_manager.get_status()}


@router.post("/disconnect")
def disconnect_fyers(
    request: Request,
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    fyers_ws_manager.stop_upstream()
    token_manager.clear_token()
    return {"ok": True, **token_manager.get_public_status(), **fyers_ws_manager.get_status()}
