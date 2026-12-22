"""Live sessions page backend: schedule, roster, persisted classroom chat.

Admin create/status updates accept a signed-in admin, ADMIN_API_KEY, or
the existing demo admin header used by the admin dashboard. Classroom
media still uses Nobody Meet signaling at /ws/meet/{code}.
"""

from __future__ import annotations

import hmac

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field

from config.settings import settings
from services.meet_service import room_manager
from services.workspace_seed import MARKET_SESSIONS_SEED, SESSION_CATEGORIES, SESSION_STATUSES
from services.workspace_store import WorkspaceStore, get_workspace_store

router = APIRouter(tags=["Live Sessions Page"])


class SessionCreatePayload(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    instructor: str = "Mr Nobody"
    instructorRole: str = "Lead Institutional Mentor"
    category: str = "London Killzone"
    status: str = "UPCOMING"
    scheduledAt: str = ""
    durationMinutes: int = Field(default=60, ge=5, le=1440)
    description: str = ""
    requiredTier: str = "Premium"
    recordingDuration: str | None = None


class SessionStatusPayload(BaseModel):
    status: str


class ChatPayload(BaseModel):
    user: str = Field(default="Trader", max_length=80)
    text: str = Field(..., min_length=1, max_length=1000)


class ReservationPayload(BaseModel):
    user: str = Field(default="Trader", max_length=80)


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


def _require_admin(
    request: Request,
    x_admin_role: str | None,
    x_admin_key: str | None,
) -> None:
    user = _optional_user(request)
    if user and user.get("role") == "admin":
        return
    if settings.admin_api_key and x_admin_key and hmac.compare_digest(x_admin_key, settings.admin_api_key):
        return
    # Demo admin dashboard still authenticates in PlatformContext, not
    # via /api/auth. Keep that path working with the same header the
    # FYERS admin panel already sends.
    if x_admin_role == "admin":
        return
    raise HTTPException(status_code=403, detail="Administrator role required.")


def _public_session(session: dict) -> dict:
    item = {
        "id": session["id"],
        "day": session.get("day") or "",
        "title": session["title"],
        "timeLabel": session.get("timeLabel") or session.get("scheduledAt") or "",
        "instructor": session["instructor"],
        "instructorRole": session.get("instructorRole") or "",
        "category": session.get("category") or "",
        "status": session.get("status") or "UPCOMING",
        "scheduledAt": session.get("scheduledAt") or "",
        "durationMinutes": session.get("durationMinutes") or 60,
        "description": session.get("description") or "",
        "requiredTier": session.get("requiredTier") or "Free",
        "meetCode": session.get("meetCode"),
    }
    if session.get("recordingDuration"):
        item["recordingDuration"] = session["recordingDuration"]
    return item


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


@router.get("/api/sessions/market")
def market_sessions():
    return {"ok": True, "sessions": _market_sessions_now()}


@router.get("/api/sessions")
def list_sessions(store: WorkspaceStore = Depends(get_workspace_store)):
    sessions = [_public_session(s) for s in store.list_sessions()]
    return {"ok": True, "sessions": sessions, "market": _market_sessions_now()}


@router.post("/api/sessions", status_code=201)
def create_session(
    payload: SessionCreatePayload,
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_role, x_admin_key)
    if payload.status not in SESSION_STATUSES:
        raise HTTPException(status_code=422, detail="Invalid session status.")
    if payload.category not in SESSION_CATEGORIES:
        raise HTTPException(status_code=422, detail="Invalid session category.")
    session = store.add_session(payload.model_dump())
    return {"ok": True, "session": _public_session(session)}


@router.get("/api/sessions/roster")
def sessions_roster(store: WorkspaceStore = Depends(get_workspace_store)):
    return {"ok": True, "users": store.list_users()}


@router.get("/api/sessions/{session_id}")
def get_session(session_id: str, store: WorkspaceStore = Depends(get_workspace_store)):
    session = store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    item = _public_session(session)
    if item.get("meetCode"):
        item["participantCount"] = room_manager.participant_count(item["meetCode"])
    return {"ok": True, "session": item}


@router.patch("/api/sessions/{session_id}")
def patch_session(
    session_id: str,
    payload: SessionStatusPayload,
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_role, x_admin_key)
    if payload.status not in SESSION_STATUSES:
        raise HTTPException(status_code=422, detail="Invalid session status.")
    session = store.update_session_status(session_id, payload.status)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    return {"ok": True, "session": _public_session(session)}


@router.get("/api/sessions/{session_id}/chat")
def get_chat(session_id: str, store: WorkspaceStore = Depends(get_workspace_store)):
    if store.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    return {"ok": True, "messages": store.list_chat(session_id)}


@router.post("/api/sessions/{session_id}/chat", status_code=201)
def post_chat(
    session_id: str,
    payload: ChatPayload,
    store: WorkspaceStore = Depends(get_workspace_store),
):
    if store.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    message = store.add_chat(session_id, payload.user, payload.text)
    return {"ok": True, "message": message}


@router.post("/api/sessions/{session_id}/reserve", status_code=201)
def reserve_session(
    session_id: str,
    payload: ReservationPayload,
    store: WorkspaceStore = Depends(get_workspace_store),
):
    if store.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    reservation = store.add_reservation(session_id, payload.user)
    return {"ok": True, "reservation": reservation}


@router.get("/api/sessions/{session_id}/participants")
def get_participants(session_id: str, store: WorkspaceStore = Depends(get_workspace_store)):
    session = store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    live = []
    code = session.get("meetCode")
    if code:
        room = room_manager.rooms.get(code)
        if room:
            live = room.participants()
    return {
        "ok": True,
        "users": store.list_users(),
        "live": live,
        "meetCode": code,
    }
