"""Nobody Meet routes: scheduled sessions + WebSocket signaling.

REST:  /api/meet/meetings (create/list/get/end), /api/meet/ice-config
WS:    /ws/meet/{code}?name=<display name>
       Host role is granted when the signed-in user created the meeting or
       is an admin (auth cookie / bearer token). Guests join as participants.
"""

from __future__ import annotations

import asyncio
import hmac
import json
import secrets
import threading
import time
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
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


def _has_host_role(user: dict | None) -> bool:
    return bool(user and user.get("role") in ("admin", "mentor"))


def _revalidate_ws_user(token: str) -> dict | None:
    if not token:
        return None
    try:
        from services.auth_service import get_auth_store, verify_token

        return verify_token(get_auth_store(), token)
    except Exception:
        return None


def _can_access_meeting(user: dict | None, meeting: dict) -> bool:
    if not user:
        return False
    if _has_host_role(user):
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
    is_host = bool(
        user and user.get("role") == "mentor" and meeting["host_user_id"] == user["id"]
    )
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

    token = websocket.cookies.get("nt_session", "")
    user = _revalidate_ws_user(token)
    if user is None:
        await websocket.close(code=4401)
        return
    if not _can_access_meeting(user, meeting):
        await websocket.close(code=4403)
        return
    is_host = _has_host_role(user)

    await websocket.accept()
    room = room_manager.room(code)
    peer_id = secrets.token_hex(16)

    loop = asyncio.get_running_loop()

    async def send(message: dict):
        payload = json.dumps(message)
        try:
            if asyncio.get_running_loop() is loop:
                await websocket.send_text(payload)
            else:
                future = asyncio.run_coroutine_threadsafe(websocket.send_text(payload), loop)
                await asyncio.wrap_future(future)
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
                fresh_user = _revalidate_ws_user(token)
                if fresh_user is None:
                    await send({"type": "error", "message": "Session expired or revoked."})
                    await websocket.close(code=4401)
                    break
                live_is_host = _has_host_role(fresh_user)
                await room.handle(peer_id, message, is_host_fn=lambda: live_is_host)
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


# Polling signaling for the live HTML classroom. Vercel uses the same
# /api/meet-signaling contract; the local FastAPI host serves it here.
_POLL_LOCK = threading.Lock()
_POLL_PEERS: dict[str, dict[str, dict]] = {}
_POLL_MAIL: dict[tuple[str, str], list[dict]] = {}
_POLL_REMOVED: set[tuple[str, str]] = set()
_POLL_TTL = 20.0


def _meet_fail(status: int, error: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"ok": False, "error": error, "message": message})


def _public_poll_peer(peer: dict) -> dict:
    return {k: peer[k] for k in ("peerId", "name", "role", "mic", "cam", "hand", "sharing") if k in peer}


def _poll_participants(code: str) -> list[dict]:
    now = time.time()
    room = _POLL_PEERS.get(code) or {}
    live = []
    for peer_id, peer in list(room.items()):
        if now - float(peer.get("ts") or 0) > _POLL_TTL:
            room.pop(peer_id, None)
            continue
        live.append(_public_poll_peer(peer))
    return live


def _deliver_poll(code: str, peer_id: str, message: dict) -> None:
    _POLL_MAIL.setdefault((code, peer_id), []).append(message)


async def _meet_body(request: Request) -> dict:
    try:
        data = await request.json()
    except Exception:
        return {}
    return data if isinstance(data, dict) else {}


def _require_poll_access(request: Request, code: str, store: MeetStore):
    user = _optional_user(request)
    if not user:
        return None, _meet_fail(401, "unauthorized", "Please sign in to continue.")
    meeting = store.get_by_code(code)
    if meeting is None or meeting.get("status") in ("cancelled", "ended"):
        return None, _meet_fail(404, "not_found", "Meeting not found or already ended.")
    if not _can_access_meeting(user, meeting):
        return None, _meet_fail(403, "forbidden", "Reservation or mentor/admin access required.")
    return (user, meeting), None


def _owned_poll_peer(code: str, peer_id: str, user_id: str):
    peer = (_POLL_PEERS.get(code) or {}).get(peer_id)
    if not peer or peer.get("userId") != user_id:
        return None
    return peer


def _sync_poll_peer_role(code: str, peer: dict, user: dict) -> None:
    expected_role = "host" if _has_host_role(user) else "participant"
    if peer.get("role") != expected_role:
        peer["role"] = expected_role
        for other in _poll_participants(code):
            if other["peerId"] != peer.get("peerId"):
                _deliver_poll(code, other["peerId"], {"type": "presence", "peer": _public_poll_peer(peer)})


@router.api_route("/api/meet-signaling", methods=["GET", "POST"])
async def meet_signaling_poll(request: Request, store: MeetStore = Depends(get_meet_store)):
    action = str(request.query_params.get("action") or "status").lower()
    if action == "status":
        return {"ok": True, "provider": "nobody-meet", "mode": "polling", "configured": True}
    body = await _meet_body(request) if request.method == "POST" else {}
    code = str(body.get("code") or request.query_params.get("code") or "").lower()

    if action == "join" and request.method == "POST":
        access, err = _require_poll_access(request, code, store)
        if err:
            return err
        user, meeting = access
        role = "host" if _has_host_role(user) else "participant"
        peer_id = uuid.uuid4().hex
        peer = {
            "peerId": peer_id,
            "userId": user["id"],
            "name": str(user.get("name") or "Trader")[:60],
            "role": role,
            "mic": False,
            "cam": False,
            "hand": False,
            "sharing": False,
            "ts": time.time(),
        }
        with _POLL_LOCK:
            existing = _poll_participants(code)
            _POLL_PEERS.setdefault(code, {})[peer_id] = peer
            for other in existing:
                _deliver_poll(code, other["peerId"], {"type": "peer-joined", "peer": _public_poll_peer(peer)})
        return {
            "ok": True,
            "type": "welcome",
            "code": code,
            "peerId": peer_id,
            "role": role,
            "participants": existing,
            "meeting": public_meeting(meeting),
        }

    if action == "host-control" and request.method == "POST":
        user = _optional_user(request)
        if not user:
            return _meet_fail(401, "unauthorized", "Please sign in to continue.")
        meeting = store.get_by_code(code)
        if meeting is None or meeting.get("status") in ("cancelled", "ended"):
            return _meet_fail(404, "not_found", "Meeting not found or already ended.")
        peer_id = str(body.get("peerId") or "")
        with _POLL_LOCK:
            peer = _owned_poll_peer(code, peer_id, user["id"])
            if not peer:
                return _meet_fail(403, "forbidden", "That meeting peer does not belong to you.")
            _sync_poll_peer_role(code, peer, user)
            if not _has_host_role(user):
                return _meet_fail(403, "forbidden", "Only the host can do that.")
            control = str(body.get("control") or "")
            target = str(body.get("targetPeerId") or body.get("to") or "")
            peers = _poll_participants(code)
            if control == "end":
                store.set_status(code, "ended")
                for other in peers:
                    if other["peerId"] != peer_id:
                        _deliver_poll(code, other["peerId"], {"type": "ended", "from": peer_id})
            elif control == "mute-all":
                for other in peers:
                    if other["peerId"] != peer_id:
                        _deliver_poll(code, other["peerId"], {"type": "mute-request", "from": peer_id})
            elif control in ("mute-request", "remove"):
                if not target or target == peer_id:
                    return _meet_fail(422, "invalid_target", "Choose another participant.")
                target_peer = (_POLL_PEERS.get(code) or {}).get(target)
                if not target_peer:
                    return _meet_fail(404, "not_found", "Participant not found.")
                if control == "remove" and target_peer.get("role") == "host":
                    return _meet_fail(403, "forbidden", "Cannot remove another host.")
                _deliver_poll(code, target, {
                    "type": "removed" if control == "remove" else "mute-request",
                    "from": peer_id,
                })
                if control == "remove":
                    (_POLL_PEERS.get(code) or {}).pop(target, None)
                    _POLL_REMOVED.add((code, target))
            else:
                return _meet_fail(422, "invalid_control", "Unknown host control.")
            return {"ok": True}

    if action in ("poll", "chat", "leave", "presence") and request.method in ("GET", "POST"):
        if action != "poll" and request.method != "POST":
            return _meet_fail(405, "method_not_allowed", "Method/action not supported.")
        access, err = _require_poll_access(request, code, store)
        if err:
            return err
        user, _meeting = access
        peer_id = str(body.get("peerId") or request.query_params.get("peerId") or "")
        with _POLL_LOCK:
            if action == "poll" and (code, peer_id) in _POLL_REMOVED:
                _POLL_REMOVED.discard((code, peer_id))
                return {"ok": True, "messages": [{"type": "removed"}], "participants": []}
            peer = _owned_poll_peer(code, peer_id, user["id"])
            if not peer:
                return _meet_fail(403, "forbidden", "That meeting peer does not belong to you.")
            if action == "poll":
                _sync_poll_peer_role(code, peer, user)
                peer["ts"] = time.time()
                messages = _POLL_MAIL.pop((code, peer_id), [])
                return {"ok": True, "messages": messages, "participants": _poll_participants(code)}
            if action == "chat":
                text = str(body.get("text") or "").strip()[:1000]
                if not text:
                    return _meet_fail(422, "empty_chat", "Message is empty.")
                for other in _poll_participants(code):
                    if other["peerId"] != peer_id:
                        _deliver_poll(code, other["peerId"], {
                            "type": "chat",
                            "from": peer_id,
                            "name": peer.get("name") or "Trader",
                            "text": text,
                        })
                return {"ok": True}
            if action == "leave":
                (_POLL_PEERS.get(code) or {}).pop(peer_id, None)
                _POLL_MAIL.pop((code, peer_id), None)
                for other in _poll_participants(code):
                    _deliver_poll(code, other["peerId"], {"type": "peer-left", "peerId": peer_id})
                return {"ok": True}
            _sync_poll_peer_role(code, peer, user)
            peer.update({
                "mic": bool(body.get("mic")),
                "cam": bool(body.get("cam")),
                "hand": bool(body.get("hand")),
                "sharing": bool(body.get("sharing")),
                "ts": time.time(),
            })
            return {"ok": True}

    return _meet_fail(405, "method_not_allowed", "Method/action not supported.")
