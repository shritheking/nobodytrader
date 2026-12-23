"""Live HTML sessions view: schedule, reservations, and admin management.

Students must sign in to reserve or cancel. Admins manage sessions and can
list reservations. Public responses never include email addresses.
The x-admin-role header is not accepted.
"""

from __future__ import annotations

import hmac

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field

from config.settings import settings
from services.auth_service import AuthError, rate_limit, rate_limit_exceeded
from services.workspace_seed import MARKET_SESSIONS_SEED, SESSION_CATEGORIES, SESSION_STATUSES
from services.workspace_store import WorkspaceStore, get_workspace_store

router = APIRouter(tags=["Live Sessions Page"])


class SessionCreatePayload(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    day: str = ""
    timeLabel: str = ""
    instructor: str = "Mr Nobody"
    instructorRole: str = "Lead Institutional Mentor"
    category: str = "London Killzone"
    status: str = "UPCOMING"
    scheduledAt: str = ""
    durationMinutes: int = Field(default=90, ge=5, le=1440)
    description: str = ""
    requiredTier: str = "Free"
    seatLimit: int = Field(default=20, ge=1, le=500)
    recordingDuration: str | None = None


class SessionUpdatePayload(BaseModel):
    status: str | None = None
    title: str | None = Field(default=None, max_length=200)
    day: str | None = None
    timeLabel: str | None = None
    seatLimit: int | None = Field(default=None, ge=1, le=500)
    description: str | None = Field(default=None, max_length=2000)


def _optional_user(request: Request):
    try:
        from api.routes.auth import _token_from_request
        from services.auth_service import get_auth_store, verify_token

        token = _token_from_request(request)
        if token:
            return verify_token(get_auth_store(), token)
    except Exception:
        return None
    return None


def _require_user(request: Request) -> dict:
    user = _optional_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="Please sign in to continue.")
    return user


def _usable_admin_key() -> str:
    key = (settings.admin_api_key or "").strip()
    if not key:
        return ""
    if settings.app_env == "production" and len(key) < 16:
        return ""
    return key


def _admin_key_matches(provided: str, expected: str) -> bool:
    if not provided or not expected:
        return False
    if len(provided) != len(expected):
        hmac.compare_digest(expected, expected)
        return False
    return hmac.compare_digest(provided, expected)


def _require_admin(request: Request, x_admin_key: str | None) -> dict | None:
    user = _optional_user(request)
    if user and user.get("role") == "admin":
        return user
    provided = (x_admin_key or "").strip()
    expected = _usable_admin_key()
    if provided:
        ip = request.client.host if request.client else "unknown"
        forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        limit_key = f"admin-key:{forwarded or ip}"
        if rate_limit_exceeded(limit_key, 8, 900):
            raise HTTPException(status_code=429, detail="Too many admin key attempts. Please wait and try again.")
        if expected and _admin_key_matches(provided, expected):
            return None
        try:
            rate_limit(limit_key, limit=8, window=900)
        except AuthError as exc:
            raise HTTPException(status_code=429, detail="Too many admin key attempts. Please wait and try again.") from exc
    raise HTTPException(status_code=403, detail="Administrator role required.")


def _require_staff(request: Request) -> dict:
    user = _require_user(request)
    if user.get("role") not in ("admin", "mentor"):
        raise HTTPException(status_code=403, detail="Mentor or administrator role required.")
    return user


def _public_session(session: dict, store: WorkspaceStore | None = None) -> dict:
    item = {
        "id": session["id"],
        "day": session.get("day") or "",
        "title": session["title"],
        "timeLabel": session.get("timeLabel") or session.get("scheduledAt") or "",
        "instructor": session.get("instructor") or "",
        "instructorRole": session.get("instructorRole") or "",
        "category": session.get("category") or "",
        "status": session.get("status") or "UPCOMING",
        "scheduledAt": session.get("scheduledAt") or "",
        "durationMinutes": session.get("durationMinutes") or 60,
        "description": session.get("description") or "",
        "requiredTier": session.get("requiredTier") or "Free",
        "seatLimit": int(session.get("seatLimit") or settings.session_seat_limit),
    }
    if store is not None:
        taken = store.active_reservation_count(session["id"])
        item["seatsTaken"] = taken
        item["seatsLeft"] = max(0, item["seatLimit"] - taken)
    if session.get("recordingDuration"):
        item["recordingDuration"] = session["recordingDuration"]
    return item


def _can_see_meet_code(user: dict | None, session: dict, store: WorkspaceStore) -> bool:
    if not user:
        return False
    if user.get("role") in ("admin", "mentor"):
        return True
    return any(
        row.get("sessionId") == session.get("id")
        for row in store.list_user_reservations(user["id"])
    )


def _session_for_user(session: dict, store: WorkspaceStore, user: dict | None) -> dict:
    item = _public_session(session, store)
    if _can_see_meet_code(user, session, store) and session.get("meetCode"):
        item["meetCode"] = session["meetCode"]
    return item


def _public_reservation(row: dict) -> dict:
    return {
        "id": row["id"],
        "sessionId": row.get("sessionId"),
        "user": row.get("user") or "Trader",
        "status": row.get("status") or "active",
        "createdAt": row.get("createdAt"),
        "title": row.get("title") or "",
        "day": row.get("day") or "",
        "timeLabel": row.get("timeLabel") or "",
    }


def _market_sessions_now() -> list[dict]:
    from datetime import datetime, timezone

    hour = datetime.now(timezone.utc).hour
    rows = []
    for item in MARKET_SESSIONS_SEED:
        start, end = item["openHour"], item["closeHour"]
        opened = start <= hour < end if start < end else hour >= start or hour < end
        rows.append({
            "name": item["name"],
            "openHour": start,
            "closeHour": end,
            "hours": f"{start:02d}:00–{end:02d}:00 UTC",
            "open": opened,
            "status": "Open" if opened else "Closed",
        })
    return rows


def _reserve_error(code: str) -> HTTPException:
    mapping = {
        "not_found": (404, "Session not found."),
        "completed": (409, "This session is completed and cannot be reserved."),
        "duplicate": (409, "You already reserved a seat for this session."),
        "full": (409, "This session is full."),
    }
    status, message = mapping.get(code, (400, "Reservation could not be completed."))
    return HTTPException(status_code=status, detail=message)


@router.get("/api/sessions/market")
def market_sessions():
    return {"ok": True, "sessions": _market_sessions_now()}


@router.get("/api/sessions/reservations")
def my_reservations(request: Request, store: WorkspaceStore = Depends(get_workspace_store)):
    user = _require_user(request)
    rows = []
    for row in store.list_user_reservations(user["id"]):
        item = _public_reservation(row)
        session = store.get_session(row.get("sessionId") or "")
        if session and session.get("meetCode"):
            item["meetCode"] = session["meetCode"]
        rows.append(item)
    return {"ok": True, "reservations": rows}


@router.get("/api/sessions")
def list_sessions(request: Request, store: WorkspaceStore = Depends(get_workspace_store)):
    user = _optional_user(request)
    sessions = [_session_for_user(s, store, user) for s in store.list_sessions()]
    return {"ok": True, "sessions": sessions, "market": _market_sessions_now()}


@router.post("/api/sessions", status_code=201)
def create_session(
    payload: SessionCreatePayload,
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    if payload.status not in SESSION_STATUSES:
        raise HTTPException(status_code=422, detail="Invalid session status.")
    if payload.category not in SESSION_CATEGORIES:
        raise HTTPException(status_code=422, detail="Invalid session category.")
    session = store.add_session(payload.model_dump())
    item = _public_session(session, store)
    if session.get("meetCode"):
        item["meetCode"] = session["meetCode"]
    return {"ok": True, "session": item}


@router.get("/api/sessions/{session_id}")
def get_session(
    session_id: str,
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
):
    session = store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    return {"ok": True, "session": _session_for_user(session, store, _optional_user(request))}


@router.patch("/api/sessions/{session_id}")
def patch_session(
    session_id: str,
    payload: SessionUpdatePayload,
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    updates = {k: v for k, v in payload.model_dump().items() if v is not None}
    if "status" in updates and updates["status"] not in SESSION_STATUSES:
        raise HTTPException(status_code=422, detail="Invalid session status.")
    session = store.update_session(session_id, updates)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    item = _public_session(session, store)
    if session.get("meetCode"):
        item["meetCode"] = session["meetCode"]
    return {"ok": True, "session": item}


@router.post("/api/sessions/{session_id}/reserve", status_code=201)
def reserve_session(
    session_id: str,
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
):
    user = _require_user(request)
    if not session_id or len(session_id) > 64:
        raise HTTPException(status_code=422, detail="Invalid session id.")
    try:
        rate_limit(f"reserve:{user['id']}", limit=20, window=900)
    except AuthError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc
    try:
        reservation = store.reserve_seat(session_id, user["id"], user.get("name") or "Trader")
    except ValueError as exc:
        raise _reserve_error(str(exc)) from exc
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Reservation could not be saved. Please try again.",
        ) from None
    return {"ok": True, "reservation": _public_reservation(reservation)}


@router.delete("/api/sessions/{session_id}/reserve")
def cancel_reservation(
    session_id: str,
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
):
    user = _require_user(request)
    if not session_id or len(session_id) > 64:
        raise HTTPException(status_code=422, detail="Invalid session id.")
    try:
        rate_limit(f"cancel:{user['id']}", limit=20, window=900)
    except AuthError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc
    if store.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    cancelled = store.cancel_reservation(session_id, user["id"])
    if cancelled is None:
        raise HTTPException(status_code=404, detail="No active reservation to cancel.")
    return {"ok": True, "reservation": _public_reservation(cancelled)}


@router.get("/api/sessions/{session_id}/reservations")
def session_reservations(
    session_id: str,
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
):
    _require_staff(request)
    if store.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    rows = [_public_reservation(row) for row in store.list_reservations(session_id)]
    return {"ok": True, "reservations": rows}
