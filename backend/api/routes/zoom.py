"""Zoom live-session meeting backend routes. No UI is served from here.

Client-supplied ``X-Admin-Role`` headers are NOT accepted. All write and
administrative endpoints require either a verified administrator session
(``nt_session`` cookie or bearer token) or a valid ``X-Admin-Key`` matching
``ADMIN_API_KEY`` using constant-time comparison with brute-force rate
limiting.

List and single-meeting responses never include ``start_url`` for non-admins,
and only include ``join_url`` for authenticated users or administrators.
"""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from api.routes.sessions import _optional_user, _require_admin
from config.settings import settings
from integrations.zoom.client import ZoomNotConfigured
from services.zoom_service import (
    ZoomService,
    ZoomSyncError,
    build_zoom_service,
    public_meeting,
    verify_webhook_signature,
    webhook_url_validation_response,
    zoom_status,
)

router = APIRouter(prefix="/api/zoom", tags=["Zoom Meetings"])


def get_zoom_service() -> ZoomService:
    return build_zoom_service()


def _is_admin(request: Request, x_admin_key: str | None) -> bool:
    try:
        _require_admin(request, x_admin_key)
        return True
    except HTTPException as exc:
        if exc.status_code == 429:
            raise
        return False


def _can_view_join_url(request: Request, x_admin_key: str | None) -> tuple[bool, bool]:
    """Return (is_admin, can_join)."""
    admin = _is_admin(request, x_admin_key)
    if admin:
        return True, True
    return False, _optional_user(request) is not None


class MeetingPayload(BaseModel):
    topic: str = Field(..., min_length=1, max_length=200)
    agenda: str = Field(default="", max_length=2000)
    host: str = Field(default="", max_length=120)
    start_time: str | None = Field(
        default=None, description="ISO 8601 start time; omit for an instant meeting"
    )
    duration: int = Field(default=60, ge=1, le=1440)
    timezone: str = Field(default="Asia/Kolkata", max_length=64)
    password: str | None = Field(
        default=None, description="Optional Zoom passcode; forwarded to Zoom, not stored"
    )


class MeetingUpdatePayload(BaseModel):
    topic: str | None = Field(default=None, max_length=200)
    agenda: str | None = Field(default=None, max_length=2000)
    host: str | None = Field(default=None, max_length=120)
    start_time: str | None = None
    duration: int | None = Field(default=None, ge=1, le=1440)
    timezone: str | None = Field(default=None, max_length=64)


class RegistrantPayload(BaseModel):
    email: str = Field(..., min_length=3, max_length=254)
    first_name: str = Field(default="", max_length=100)
    last_name: str = Field(default="", max_length=100)


@router.get("/status")
def get_zoom_status():
    return zoom_status()


@router.post("/meetings", status_code=201)
def create_meeting(
    payload: MeetingPayload,
    request: Request,
    service: ZoomService = Depends(get_zoom_service),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    try:
        meeting = service.create_meeting(payload.model_dump())
    except ZoomSyncError as exc:
        return JSONResponse(status_code=502, content={
            "ok": False, "error": str(exc),
            "meeting": public_meeting(exc.meeting, admin=True),
        })
    return {"ok": True, "meeting": public_meeting(meeting, admin=True)}


@router.get("/meetings")
def list_meetings(
    request: Request,
    status: str | None = None,
    service: ZoomService = Depends(get_zoom_service),
    x_admin_key: str | None = Header(default=None),
):
    meetings = service.store.list_meetings(status=status)
    # Join links are member content: only signed-in users (auth cookie /
    # bearer token) or admins receive join_url; start_url is admin-only.
    _admin, can_join = _can_view_join_url(request, x_admin_key)
    serialized = []
    for meeting in meetings:
        item = public_meeting(meeting)  # never start_url
        if not can_join:
            item["join_url"] = None
        serialized.append(item)
    return {
        "ok": True,
        "configured": service.configured,
        "sync_status": "ready" if service.configured else "not_configured",
        "meetings": serialized,
        "sessions": serialized,
    }


@router.get("/meetings/{meeting_id}")
def get_meeting(
    meeting_id: str,
    request: Request,
    service: ZoomService = Depends(get_zoom_service),
    x_admin_key: str | None = Header(default=None),
):
    admin, can_join = _can_view_join_url(request, x_admin_key)
    meeting = service.store.get_meeting(meeting_id)
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")
    item = public_meeting(meeting, admin=admin)
    if not can_join:
        item["join_url"] = None
    return {
        "ok": True,
        "meeting": item,
    }


@router.patch("/meetings/{meeting_id}")
def update_meeting(
    meeting_id: str,
    payload: MeetingUpdatePayload,
    request: Request,
    service: ZoomService = Depends(get_zoom_service),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    try:
        meeting = service.update_meeting(meeting_id, payload.model_dump())
    except ZoomSyncError as exc:
        return JSONResponse(status_code=502, content={
            "ok": False, "error": str(exc),
            "meeting": public_meeting(exc.meeting, admin=True),
        })
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")
    return {"ok": True, "meeting": public_meeting(meeting, admin=True)}


@router.delete("/meetings/{meeting_id}")
def cancel_meeting(
    meeting_id: str,
    request: Request,
    service: ZoomService = Depends(get_zoom_service),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    try:
        meeting = service.cancel_meeting(meeting_id)
    except ZoomSyncError as exc:
        return JSONResponse(status_code=502, content={
            "ok": False, "error": str(exc),
            "meeting": public_meeting(exc.meeting, admin=True),
        })
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")
    return {"ok": True, "meeting": public_meeting(meeting, admin=True)}


@router.post("/meetings/{meeting_id}/registrants", status_code=201)
def add_registrant(
    meeting_id: str,
    payload: RegistrantPayload,
    request: Request,
    service: ZoomService = Depends(get_zoom_service),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    try:
        registrant = service.add_registrant(meeting_id, payload.model_dump())
    except KeyError:
        raise HTTPException(status_code=404, detail="Meeting not found") from None
    except ZoomNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"ok": True, "registrant": registrant}


@router.get("/meetings/{meeting_id}/registrants")
def list_registrants(
    meeting_id: str,
    request: Request,
    service: ZoomService = Depends(get_zoom_service),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    meeting = service.store.get_meeting(meeting_id)
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")
    return {"ok": True, "registrants": service.store.list_registrants(meeting["id"])}


@router.post("/webhook")
async def zoom_webhook(
    request: Request,
    service: ZoomService = Depends(get_zoom_service),
):
    secret = settings.zoom_webhook_secret_token
    if not secret:
        raise HTTPException(
            status_code=503,
            detail="Zoom webhook is not configured: set ZOOM_WEBHOOK_SECRET_TOKEN.",
        )
    raw_body = await request.body()
    try:
        payload: dict[str, Any] = json.loads(raw_body.decode("utf-8") or "{}")
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(status_code=400, detail="Invalid JSON body") from None

    event = str(payload.get("event") or "")
    body = payload.get("payload") or {}
    if event == "endpoint.url_validation":
        plain_token = str(body.get("plainToken") or "")
        if not plain_token:
            raise HTTPException(status_code=400, detail="Missing plainToken")
        return webhook_url_validation_response(secret, plain_token)

    signature = request.headers.get("x-zm-signature", "")
    timestamp = request.headers.get("x-zm-request-timestamp", "")
    if not verify_webhook_signature(secret, timestamp, raw_body, signature):
        raise HTTPException(status_code=401, detail="Invalid Zoom webhook signature")

    obj = body.get("object") or {}
    meeting = service.apply_webhook_event(event, obj)
    return {
        "ok": True,
        "event": event,
        "meeting_id": meeting["id"] if meeting else None,
        "status": meeting["status"] if meeting else None,
    }
