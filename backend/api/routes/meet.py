"""Nobody Meet routes: scheduled sessions + WebSocket signaling.

REST:  /api/meet/meetings (create/list/get/end), /api/meet/ice-config
WS:    /ws/meet/{code}?name=<display name>
       Host role is granted when the signed-in user created the meeting or
       is an admin (auth cookie / bearer token). Guests join as participants.
"""

from __future__ import annotations

import hmac
import json
import secrets

from fastapi import APIRouter, Depends, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from config.settings import settings
from services.meet_service import (
    MeetStore,
    Peer,
    get_meet_store,
    ice_servers,
    public_meeting,
    room_manager,
)

router = APIRouter(tags=["Nobody Meet"])


class MeetingPayload(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    agenda: str = Field(default="", max_length=2000)
    host_name: str = Field(default="", max_length=80)
    start_time: str | None = None
    duration: int = Field(default=60, ge=5, le=1440)
    timezone: str = "Asia/Kolkata"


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


def _is_admin_key(x_admin_key: str | None) -> bool:
    return bool(
        settings.admin_api_key
        and x_admin_key
        and hmac.compare_digest(x_admin_key, settings.admin_api_key)
    )


@router.get("/api/meet/ice-config")
def meet_ice_config(request: Request):
    if _optional_user(request) is None:
        raise HTTPException(status_code=401, detail="Please sign in to continue.")
    return {"ok": True, "provider": "nobody-meet", "iceServers": ice_servers()}


@router.post("/api/meet/meetings", status_code=201)
def create_meeting(
    payload: MeetingPayload,
    request: Request,
    store: MeetStore = Depends(get_meet_store),
    x_admin_key: str | None = Header(default=None),
):
    user = _optional_user(request)
    if user is None:
        raise HTTPException(
            status_code=401,
            detail="Sign in to schedule a Nobody Meet session.",
        )
    if user.get("role") not in ("admin", "mentor"):
        raise HTTPException(status_code=403, detail="Mentor or administrator role required.")
    from services.auth_service import AuthError, rate_limit

    try:
        rate_limit(
            f"meet-create:{user['id']}",
            limit=int(__import__("os").getenv("MEET_CREATE_RATE_LIMIT", "10")),
            window=900,
        )
    except AuthError as exc:
        raise HTTPException(status_code=429, detail="Too many meetings created. Please wait and try again.") from exc
    meeting = store.create_meeting({
        "title": payload.title.strip(),
        "agenda": payload.agenda,
        "host_name": payload.host_name or (user["name"] if user else "Host"),
        "host_user_id": user["id"] if user else "",
        "start_time": payload.start_time,
        "duration": payload.duration,
        "timezone": payload.timezone,
    })
    return {"ok": True, "provider": "nobody-meet", "meeting": public_meeting(meeting)}


def _can_access_meeting(user: dict | None, meeting: dict) -> bool:
    if not user:
        return False
    if user.get("role") in ("admin", "mentor"):
        return True
    if meeting.get("host_user_id") and meeting.get("host_user_id") == user.get("id"):
        return True
    from services.workspace_store import get_workspace_store

    store = get_workspace_store()
    for session in store.list_sessions():
        if session.get("meetCode") == meeting.get("code"):
            return any(
                row.get("sessionId") == session.get("id")
                for row in store.list_user_reservations(user["id"])
            )
    return False


@router.get("/api/meet/meetings")
def list_meetings(request: Request, store: MeetStore = Depends(get_meet_store)):
    user = _optional_user(request)
    meetings = []
    for meeting in store.list_meetings(upcoming_only=True):
        allowed = _can_access_meeting(user, meeting)
        item = public_meeting(meeting, include_code=allowed)
        item["participantCount"] = room_manager.participant_count(meeting["code"])
        if item["participantCount"] > 0:
            item["status"] = "live"
        meetings.append(item)
    return {"ok": True, "provider": "nobody-meet", "meetings": meetings}


@router.get("/api/meet/meetings/{code}")
def get_meeting(code: str, request: Request, store: MeetStore = Depends(get_meet_store)):
    user = _optional_user(request)
    if user is None:
        raise HTTPException(status_code=401, detail="Please sign in to continue.")
    meeting = store.get_by_code(code)
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found. Check the code.")
    if not _can_access_meeting(user, meeting):
        raise HTTPException(status_code=403, detail="You do not have access to this meeting.")
    item = public_meeting(meeting)
    item["participantCount"] = room_manager.participant_count(code)
    return {"ok": True, "provider": "nobody-meet", "meeting": item}


@router.delete("/api/meet/meetings/{code}")
def cancel_meeting(
    code: str,
    request: Request,
    store: MeetStore = Depends(get_meet_store),
    x_admin_key: str | None = Header(default=None),
):
    meeting = store.get_by_code(code)
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found.")
    user = _optional_user(request)
    is_host = bool(user and meeting["host_user_id"] == user["id"])
    is_admin = bool(user and user["role"] == "admin")
    if not is_admin and x_admin_key:
        from api.routes.sessions import _require_admin

        try:
            _require_admin(request, x_admin_key)
            is_admin = True
        except HTTPException as exc:
            if exc.status_code == 429:
                raise
            is_admin = False
    if not (is_host or is_admin):
        raise HTTPException(status_code=403, detail="Only the host or an admin can cancel this meeting.")
    updated = store.set_status(code, "cancelled")
    return {"ok": True, "meeting": public_meeting(updated)}


@router.websocket("/ws/meet/{code}")
async def meet_signaling(
    websocket: WebSocket,
    code: str,
    name: str = "Trader",
    store: MeetStore = Depends(get_meet_store),
):
    meeting = store.get_by_code(code)
    if meeting is None or meeting["status"] in ("cancelled", "ended"):
        await websocket.close(code=4404)
        return

    user = None
    try:
        from services.auth_service import get_auth_store, verify_token

        token = websocket.cookies.get("nt_session", "")
        if token:
            user = verify_token(get_auth_store(), token)
    except Exception:
        user = None
    if user is None:
        await websocket.close(code=4401)
        return
    if not _can_access_meeting(user, meeting):
        await websocket.close(code=4403)
        return
    is_host = bool(
        meeting["host_user_id"] == user["id"] or user["role"] in ("admin", "mentor")
    )

    await websocket.accept()
    room = room_manager.room(code)
    peer_id = secrets.token_hex(16)

    async def send(message: dict):
        try:
            await websocket.send_text(json.dumps(message))
        except Exception:
            pass

    peer = Peer(
        peer_id=peer_id,
        name=(user.get("name") or "Trader")[:60],
        role="host" if is_host else "participant",
        send=send,
        user_id=user["id"],
    )
    welcome = await room.join(peer)
    welcome["meeting"] = public_meeting(meeting)
    await send(welcome)
    if is_host:
        store.set_status(code, "live")
    try:
        while True:
            raw = await websocket.receive_text()
            try:
                message = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if isinstance(message, dict):
                await room.handle(peer_id, message)
                if room.ended:
                    store.set_status(code, "ended")
                    break
    except WebSocketDisconnect:
        pass
    finally:
        await room.leave(peer_id)
        try:
            await websocket.close()
        except Exception:
            pass
