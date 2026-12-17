"""Zoom live-session meeting backend routes. No UI is served from here.

Write/admin endpoints follow the existing backend admin pattern
(X-Admin-Key matching ADMIN_API_KEY). When ADMIN_API_KEY is set it is
required exactly; the legacy X-Admin-Role: admin header is only accepted
when no ADMIN_API_KEY is configured (set one in production).
List/public responses never contain the host start_url.
"""

from __future__ import annotations

import hmac
import json
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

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


def _is_admin(x_admin_role: str | None, x_admin_key: str | None) -> bool:
    if settings.admin_api_key:
        return bool(x_admin_key) and hmac.compare_digest(
            x_admin_key, settings.admin_api_key
        )
    return x_admin_role == "admin"


def _require_admin(x_admin_role: str | None, x_admin_key: str | None) -> None:
    if not _is_admin(x_admin_role, x_admin_key):
        raise HTTPException(
            status_code=403,
            detail="Administrator key required for Zoom meeting management.",
        )


class MeetingPayload(BaseModel):
    topic: str = Field(..., min_length=1)
    agenda: str = ""
    host: str = ""
    start_time: str | None = Field(
        default=None, description="ISO 8601 start time; omit for an instant meeting"
    )
    duration: int = Field(default=60, ge=1, le=1440)
    timezone: str = "Asia/Kolkata"
    password: str | None = Field(
        default=None, description="Optional Zoom passcode; forwarded to Zoom, not stored"
    )


class MeetingUpdatePayload(BaseModel):
    topic: str | None = None
    agenda: str | None = None
    host: str | None = None
    start_time: str | None = None
    duration: int | None = Field(default=None, ge=1, le=1440)
    timezone: str | None = None


class RegistrantPayload(BaseModel):
    email: str = Field(..., min_length=3)
    first_name: str = ""
    last_name: str = ""


@router.get("/status")
def get_zoom_status():
    return zoom_status()


@router.post("/meetings", status_code=201)
def create_meeting(
    payload: MeetingPayload,
    service: ZoomService = Depends(get_zoom_service),
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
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
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    meetings = service.store.list_meetings(status=status)
    # Join links are member content: only signed-in users (auth cookie /
    # bearer token) or admins receive join_url; start_url is admin-only.
    can_join = _is_admin(x_admin_role, x_admin_key)
    if not can_join:
        try:
            from api.routes.auth import _token_from_request
            from services.auth_service import get_auth_store, verify_token

            token = _token_from_request(request)
            if token:
                verify_token(get_auth_store(), token)
                can_join = True
        except Exception:
            can_join = False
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
    service: ZoomService = Depends(get_zoom_service),
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    meeting = service.store.get_meeting(meeting_id)
    if meeting is None:
        raise HTTPException(status_code=404, detail="Meeting not found")
    return {
        "ok": True,
        "meeting": public_meeting(
            meeting, admin=_is_admin(x_admin_role, x_admin_key)
        ),
    }


@router.patch("/meetings/{meeting_id}")
def update_meeting(
    meeting_id: str,
    payload: MeetingUpdatePayload,
    service: ZoomService = Depends(get_zoom_service),
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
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
    service: ZoomService = Depends(get_zoom_service),
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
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
    service: ZoomService = Depends(get_zoom_service),
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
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
    service: ZoomService = Depends(get_zoom_service),
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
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
