from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel
from config.settings import settings
from integrations.fyers.authentication import (
    exchange_auth_code,
    generate_fyers_auth_url,
    verify_fyers_connection,
)
from integrations.fyers.token_manager import token_manager
from integrations.fyers.websocket import fyers_ws_manager

router = APIRouter(prefix="/api/fyers", tags=["FYERS Auth & Settings"])


def _require_admin(x_admin_role: str | None = Header(default=None), x_admin_key: str | None = Header(default=None)) -> None:
    if settings.admin_api_key and x_admin_key == settings.admin_api_key:
        return
    if x_admin_role == "admin":
        return
    raise HTTPException(status_code=403, detail="Administrator role required for FYERS credential settings.")


class CredentialsPayload(BaseModel):
    app_id: str | None = None
    app_secret: str | None = None
    redirect_uri: str | None = None


class CallbackPayload(BaseModel):
    auth_code: str


@router.get("/status")
def get_fyers_status():
    status = token_manager.get_public_status()
    ws = fyers_ws_manager.get_status()
    return {**status, **ws}


@router.post("/credentials")
def save_fyers_credentials(
    payload: CredentialsPayload,
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
    token_manager.save_credentials(
        app_id=payload.app_id,
        app_secret=payload.app_secret,
        redirect_uri=payload.redirect_uri,
    )
    return {"ok": True, **token_manager.get_public_status()}


@router.get("/auth-url")
def get_auth_url(
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
    return generate_fyers_auth_url()


@router.post("/callback")
def post_oauth_callback(
    payload: CallbackPayload,
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
    res = exchange_auth_code(payload.auth_code)
    if res.get("ok"):
        fyers_ws_manager.start_upstream()
    return {**res, **token_manager.get_public_status()}


@router.get("/callback")
def get_oauth_callback(auth_code: str | None = None, s: str | None = None):
    """Handles direct browser OAuth redirect if FYERS_REDIRECT_URI points to this backend."""
    if not auth_code:
        return {"ok": False, "status": s or "error", "error": "Missing auth_code query parameter."}
    res = exchange_auth_code(auth_code)
    if res.get("ok"):
        fyers_ws_manager.start_upstream()
    return res


@router.post("/verify")
def verify_api():
    res = verify_fyers_connection()
    if res.get("ok"):
        fyers_ws_manager.start_upstream()
    return {**res, **token_manager.get_public_status(), **fyers_ws_manager.get_status()}


@router.post("/reconnect")
def reconnect_fyers(
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
    fyers_ws_manager.stop_upstream()
    res = verify_fyers_connection()
    if res.get("ok"):
        fyers_ws_manager.start_upstream()
    return {**res, **token_manager.get_public_status(), **fyers_ws_manager.get_status()}


@router.post("/disconnect")
def disconnect_fyers(
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
    fyers_ws_manager.stop_upstream()
    token_manager.clear_token()
    return {"ok": True, **token_manager.get_public_status(), **fyers_ws_manager.get_status()}
