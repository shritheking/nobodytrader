"""Login/signup backend routes: /api/auth/*

Session is delivered as an httpOnly cookie (preferred) and also returned as
a bearer token in the JSON body for non-browser clients. The web frontend
uses the cookie (credentials: 'include') and does not store the token.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from services.auth_service import (
    COOKIE_NAME,
    TOKEN_TTL_SECONDS,
    AuthError,
    AuthStore,
    auth_configured,
    email_delivery_configured,
    get_auth_store,
    hash_password,
    send_reset_email,
    issue_token,
    password_needs_rehash,
    public_user,
    rate_limit,
    role_for_email,
    sync_role,
    validate_password,
    validate_signup,
    verify_password,
    verify_token,
)

router = APIRouter(prefix="/api/auth", tags=["Auth"])


class SignupPayload(BaseModel):
    email: str
    name: str
    password: str


class LoginPayload(BaseModel):
    email: str
    password: str


class ChangePasswordPayload(BaseModel):
    current_password: str
    new_password: str


class ForgotPasswordPayload(BaseModel):
    email: str


class ResetPasswordPayload(BaseModel):
    email: str
    token: str
    new_password: str


def _error(exc: AuthError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status,
        content={"ok": False, "error": exc.code, "message": exc.message},
    )


def _client_key(request: Request, email: str) -> str:
    ip = request.client.host if request.client else "unknown"
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    return f"{forwarded or ip}:{email.lower()}"


def _session_response(request: Request, store: AuthStore, user, status=200):
    token, expires_at = issue_token(store, user)
    response = JSONResponse(
        status_code=status,
        content={
            "ok": True,
            "user": public_user(user),
            "expires_at": expires_at,
        },
    )
    secure = request.url.scheme == "https" or (
        request.headers.get("x-forwarded-proto", "").split(",")[0].strip() == "https"
    )
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=TOKEN_TTL_SECONDS,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )
    return response


def _token_from_request(request: Request) -> str:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return request.cookies.get(COOKIE_NAME, "")


def current_user(request: Request, store: AuthStore = Depends(get_auth_store)):
    token = _token_from_request(request)
    if not token:
        raise AuthError(401, "unauthorized", "Please sign in to continue.")
    return verify_token(store, token)


@router.get("/status")
def auth_status():
    return {
        "ok": True,
        "configured": auth_configured(),
        "provider": "fastapi-sqlite",
        "message": (
            "Auth backend is ready."
            if auth_configured()
            else "Set AUTH_SECRET in the server environment to enable login/signup."
        ),
    }


@router.post("/signup", status_code=201)
def signup(
    payload: SignupPayload,
    request: Request,
    store: AuthStore = Depends(get_auth_store),
):
    try:
        email, name = validate_signup(payload.email, payload.name, payload.password)
        rate_limit(f"signup:{_client_key(request, email)}")
        if store.get_by_email(email):
            raise AuthError(
                409, "email_exists",
                "An account with this email already exists. Please sign in.",
            )
        user = store.create_user(
            email, name, hash_password(payload.password), role_for_email(email)
        )
        return _session_response(request, store, user, status=201)
    except AuthError as exc:
        return _error(exc)


@router.post("/login")
def login(
    payload: LoginPayload,
    request: Request,
    store: AuthStore = Depends(get_auth_store),
):
    try:
        email = (payload.email or "").strip().lower()
        rate_limit(f"login:{_client_key(request, email)}")
        user = store.get_by_email(email)
        # Generic error either way: never reveal whether the email exists.
        if not user or not verify_password(payload.password or "", user["password_hash"]):
            raise AuthError(401, "invalid_credentials", "Invalid email or password.")
        if user["status"] == "suspended":
            raise AuthError(403, "suspended", "This account is suspended.")
        user = sync_role(store, user)
        if password_needs_rehash(user["password_hash"]):
            user = store.update_user(user["id"], password_hash=hash_password(payload.password))
        return _session_response(request, store, user)
    except AuthError as exc:
        return _error(exc)


@router.get("/me")
def me(request: Request, store: AuthStore = Depends(get_auth_store)):
    try:
        user = current_user(request, store)
        return {"ok": True, "user": public_user(user)}
    except AuthError as exc:
        return _error(exc)


@router.post("/logout")
def logout(request: Request, store: AuthStore = Depends(get_auth_store)):
    token = _token_from_request(request)
    if token:
        try:
            parts = token.split(".")
            if len(parts) == 3:
                import base64
                import json

                body = parts[1] + "=" * (-len(parts[1]) % 4)
                payload = json.loads(base64.urlsafe_b64decode(body))
                if payload.get("jti"):
                    store.revoke_session(str(payload["jti"]))
        except Exception:
            pass
    response = JSONResponse(content={"ok": True, "message": "Signed out."})
    secure = request.url.scheme == "https" or (
        request.headers.get("x-forwarded-proto", "").split(",")[0].strip() == "https"
    )
    response.set_cookie(
        COOKIE_NAME,
        "",
        max_age=0,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )
    return response


@router.post("/change-password")
def change_password(
    payload: ChangePasswordPayload,
    request: Request,
    store: AuthStore = Depends(get_auth_store),
):
    try:
        user = current_user(request, store)
        if not verify_password(payload.current_password or "", user["password_hash"]):
            raise AuthError(401, "invalid_credentials", "Current password is incorrect.")
        validate_password(payload.new_password)
        updated = store.update_user(
            user["id"],
            password_hash=hash_password(payload.new_password),
            token_version=int(user["token_version"]) + 1,
        )
        store.revoke_user_sessions(user["id"])
        return _session_response(request, store, updated)
    except AuthError as exc:
        return _error(exc)


def _hash_reset_token(token: str) -> str:
    import hashlib
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


@router.post("/forgot-password")
def forgot_password(
    payload: ForgotPasswordPayload,
    request: Request,
    store: AuthStore = Depends(get_auth_store),
):
    try:
        email = (payload.email or "").strip().lower()
        rate_limit(f"reset:{_client_key(request, email)}", limit=5)
        user = store.get_by_email(email) if email else None
        if user:
            import secrets
            import time

            token = secrets.token_urlsafe(32)
            store.create_password_reset(user["id"], _hash_reset_token(token), int(time.time()) + 1800)
            if email_delivery_configured():
                send_reset_email(email, token)
        configured = email_delivery_configured()
        return {
            "ok": True,
            "delivery": "email" if configured else "pending",
            "message": (
                "If that account exists, a reset link has been sent."
                if configured
                else "If that account exists, a reset link will be sent when email delivery is configured."
            ),
        }
    except AuthError as exc:
        return _error(exc)


@router.post("/reset-password")
def reset_password(
    payload: ResetPasswordPayload,
    request: Request,
    store: AuthStore = Depends(get_auth_store),
):
    try:
        email = (payload.email or "").strip().lower()
        rate_limit(f"reset-confirm:{_client_key(request, email)}", limit=8)
        validate_password(payload.new_password)
        user = store.get_by_email(email)
        consumed = store.consume_password_reset(_hash_reset_token(payload.token or ""))
        if not user or not consumed or consumed["user_id"] != user["id"]:
            raise AuthError(400, "invalid_reset", "This reset link is invalid or has expired.")
        updated = store.update_user(
            user["id"],
            password_hash=hash_password(payload.new_password),
            token_version=int(user["token_version"]) + 1,
        )
        store.revoke_user_sessions(user["id"])
        return _session_response(request, store, updated)
    except AuthError as exc:
        return _error(exc)
