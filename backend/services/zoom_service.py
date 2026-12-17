"""Zoom meeting backend service: local persistence + Zoom sync.

Local SQLite records are the source of truth for listing. When Zoom
Server-to-Server OAuth credentials are not configured, meetings are still
stored locally with ``sync_status="not_configured"`` (explicit, never a
fake Zoom success). ``start_url`` (host link) is stored but only ever
returned to authenticated admin callers, never in list/public responses.
"""

from __future__ import annotations

import hashlib
import hmac
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

from config.settings import settings
from integrations.zoom.client import ZoomAPIError, ZoomClient, ZoomNotConfigured

DEFAULT_TIMEZONE = "Asia/Kolkata"

_MEETING_COLUMNS = [
    "id", "zoom_meeting_id", "topic", "agenda", "host", "start_time",
    "duration", "timezone", "join_url", "start_url", "status",
    "sync_status", "sync_error", "created_at", "updated_at",
]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class MeetingStore:
    """Stdlib sqlite3 persistence for meetings and registrants."""

    def __init__(self, db_path: str) -> None:
        self.db_path = db_path
        self._lock = threading.Lock()
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS meetings (
                    id TEXT PRIMARY KEY,
                    zoom_meeting_id TEXT,
                    topic TEXT NOT NULL,
                    agenda TEXT DEFAULT '',
                    host TEXT DEFAULT '',
                    start_time TEXT,
                    duration INTEGER DEFAULT 60,
                    timezone TEXT DEFAULT 'Asia/Kolkata',
                    join_url TEXT,
                    start_url TEXT,
                    status TEXT DEFAULT 'scheduled',
                    sync_status TEXT DEFAULT 'not_configured',
                    sync_error TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS registrants (
                    id TEXT PRIMARY KEY,
                    meeting_id TEXT NOT NULL REFERENCES meetings(id),
                    zoom_registrant_id TEXT,
                    email TEXT NOT NULL,
                    first_name TEXT DEFAULT '',
                    last_name TEXT DEFAULT '',
                    join_url TEXT,
                    status TEXT DEFAULT 'approved',
                    created_at TEXT NOT NULL
                )
                """
            )

    def insert_meeting(self, meeting: dict[str, Any]) -> dict[str, Any]:
        now = _now_iso()
        row = {
            "id": meeting.get("id") or uuid.uuid4().hex,
            "zoom_meeting_id": meeting.get("zoom_meeting_id"),
            "topic": meeting["topic"],
            "agenda": meeting.get("agenda") or "",
            "host": meeting.get("host") or "",
            "start_time": meeting.get("start_time"),
            "duration": int(meeting.get("duration") or 60),
            "timezone": meeting.get("timezone") or DEFAULT_TIMEZONE,
            "join_url": meeting.get("join_url"),
            "start_url": meeting.get("start_url"),
            "status": meeting.get("status") or "scheduled",
            "sync_status": meeting.get("sync_status") or "not_configured",
            "sync_error": meeting.get("sync_error"),
            "created_at": now,
            "updated_at": now,
        }
        cols = ", ".join(_MEETING_COLUMNS)
        marks = ", ".join("?" for _ in _MEETING_COLUMNS)
        with self._lock, self._conn:
            self._conn.execute(
                f"INSERT INTO meetings ({cols}) VALUES ({marks})",
                [row[c] for c in _MEETING_COLUMNS],
            )
        return row

    def update_meeting(self, meeting_id: str, fields: dict[str, Any]) -> dict[str, Any] | None:
        allowed = {k: v for k, v in fields.items() if k in _MEETING_COLUMNS and k != "id"}
        if not allowed:
            return self.get_meeting(meeting_id)
        allowed["updated_at"] = _now_iso()
        assignments = ", ".join(f"{k} = ?" for k in allowed)
        with self._lock, self._conn:
            self._conn.execute(
                f"UPDATE meetings SET {assignments} WHERE id = ?",
                [*allowed.values(), meeting_id],
            )
        return self.get_meeting(meeting_id)

    def get_meeting(self, meeting_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM meetings WHERE id = ?", (meeting_id,)
            ).fetchone()
            if row is None:  # also allow lookup by Zoom meeting id
                row = self._conn.execute(
                    "SELECT * FROM meetings WHERE zoom_meeting_id = ?", (str(meeting_id),)
                ).fetchone()
        return dict(row) if row else None

    def list_meetings(self, status: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
        query = "SELECT * FROM meetings"
        params: list[Any] = []
        if status:
            query += " WHERE status = ?"
            params.append(status)
        query += " ORDER BY COALESCE(start_time, created_at) DESC LIMIT ?"
        params.append(max(1, min(limit, 500)))
        with self._lock:
            rows = self._conn.execute(query, params).fetchall()
        return [dict(r) for r in rows]

    def insert_registrant(self, meeting_id: str, data: dict[str, Any]) -> dict[str, Any]:
        row = {
            "id": uuid.uuid4().hex,
            "meeting_id": meeting_id,
            "zoom_registrant_id": data.get("zoom_registrant_id"),
            "email": data["email"],
            "first_name": data.get("first_name") or "",
            "last_name": data.get("last_name") or "",
            "join_url": data.get("join_url"),
            "status": data.get("status") or "approved",
            "created_at": _now_iso(),
        }
        cols = ", ".join(row.keys())
        marks = ", ".join("?" for _ in row)
        with self._lock, self._conn:
            self._conn.execute(
                f"INSERT INTO registrants ({cols}) VALUES ({marks})", list(row.values())
            )
        return row

    def list_registrants(self, meeting_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM registrants WHERE meeting_id = ? ORDER BY created_at",
                (meeting_id,),
            ).fetchall()
        return [dict(r) for r in rows]


def public_meeting(meeting: dict[str, Any], *, admin: bool = False) -> dict[str, Any]:
    """Serialize a meeting; start_url only for admin callers."""
    out = {k: meeting.get(k) for k in _MEETING_COLUMNS if k != "start_url"}
    if admin:
        out["start_url"] = meeting.get("start_url")
    return out


class ZoomSyncError(Exception):
    def __init__(self, message: str, meeting: dict[str, Any]) -> None:
        super().__init__(message)
        self.meeting = meeting


class ZoomService:
    def __init__(self, store: MeetingStore, client: ZoomClient | None) -> None:
        self.store = store
        self.client = client

    @property
    def configured(self) -> bool:
        return self.client is not None

    def _zoom_payload(self, data: dict[str, Any]) -> dict[str, Any]:
        scheduled = bool(data.get("start_time"))
        payload: dict[str, Any] = {
            "topic": data["topic"],
            "type": 2 if scheduled else 1,  # 2=scheduled, 1=instant
            "duration": int(data.get("duration") or 60),
            "timezone": data.get("timezone") or DEFAULT_TIMEZONE,
            "agenda": data.get("agenda") or "",
            "settings": {
                "join_before_host": False,
                "waiting_room": True,
                "approval_type": 2,
            },
        }
        if scheduled:
            payload["start_time"] = data["start_time"]
        if data.get("password"):
            payload["password"] = data["password"]
        return payload

    def create_meeting(self, data: dict[str, Any]) -> dict[str, Any]:
        meeting = self.store.insert_meeting({
            **{k: data.get(k) for k in
               ("topic", "agenda", "host", "start_time", "duration", "timezone")},
            "status": "scheduled" if data.get("start_time") else "instant",
            "sync_status": "pending" if self.configured else "not_configured",
        })
        if not self.configured:
            return meeting
        try:
            zoom = self.client.create_meeting(self._zoom_payload(data))
        except ZoomAPIError as exc:
            failed = self.store.update_meeting(meeting["id"], {
                "sync_status": "error", "sync_error": exc.message,
            })
            raise ZoomSyncError(exc.message, failed or meeting) from exc
        updated = self.store.update_meeting(meeting["id"], {
            "zoom_meeting_id": str(zoom.get("id")) if zoom.get("id") else None,
            "join_url": zoom.get("join_url"),
            "start_url": zoom.get("start_url"),
            "sync_status": "synced",
            "sync_error": None,
        })
        return updated or meeting

    def update_meeting(self, meeting_id: str, data: dict[str, Any]) -> dict[str, Any] | None:
        meeting = self.store.get_meeting(meeting_id)
        if meeting is None:
            return None
        local_fields = {k: data[k] for k in
                        ("topic", "agenda", "host", "start_time", "duration", "timezone")
                        if data.get(k) is not None}
        merged = {**meeting, **local_fields}
        if meeting.get("zoom_meeting_id"):
            if not self.configured:
                local_fields["sync_status"] = "not_configured"
            else:
                try:
                    self.client.update_meeting(
                        meeting["zoom_meeting_id"], self._zoom_payload(merged)
                    )
                    local_fields["sync_status"] = "synced"
                    local_fields["sync_error"] = None
                except ZoomAPIError as exc:
                    failed = self.store.update_meeting(meeting["id"], {
                        **local_fields, "sync_status": "error", "sync_error": exc.message,
                    })
                    raise ZoomSyncError(exc.message, failed or meeting) from exc
        return self.store.update_meeting(meeting["id"], local_fields)

    def cancel_meeting(self, meeting_id: str) -> dict[str, Any] | None:
        meeting = self.store.get_meeting(meeting_id)
        if meeting is None:
            return None
        sync_status = meeting.get("sync_status")
        if meeting.get("zoom_meeting_id"):
            if not self.configured:
                sync_status = "not_configured"
            else:
                try:
                    self.client.delete_meeting(meeting["zoom_meeting_id"])
                    sync_status = "synced"
                except ZoomAPIError as exc:
                    if exc.status_code != 404:  # already gone on Zoom = cancelled
                        failed = self.store.update_meeting(meeting["id"], {
                            "sync_status": "error", "sync_error": exc.message,
                        })
                        raise ZoomSyncError(exc.message, failed or meeting) from exc
                    sync_status = "synced"
        return self.store.update_meeting(meeting["id"], {
            "status": "cancelled", "sync_status": sync_status,
        })

    def add_registrant(self, meeting_id: str, data: dict[str, Any]) -> dict[str, Any]:
        meeting = self.store.get_meeting(meeting_id)
        if meeting is None:
            raise KeyError(meeting_id)
        if not meeting.get("zoom_meeting_id") or not self.configured:
            raise ZoomNotConfigured(
                "Registrants need a Zoom-synced meeting; Zoom is not configured "
                "or this meeting has no Zoom meeting id yet."
            )
        zoom = self.client.add_registrant(meeting["zoom_meeting_id"], {
            "email": data["email"],
            "first_name": data.get("first_name") or "",
            "last_name": data.get("last_name") or "",
        })
        return self.store.insert_registrant(meeting["id"], {
            **data,
            "zoom_registrant_id": zoom.get("registrant_id"),
            "join_url": zoom.get("join_url"),
        })

    def apply_webhook_event(self, event: str, obj: dict[str, Any]) -> dict[str, Any] | None:
        zoom_id = str(obj.get("id") or "")
        if not zoom_id:
            return None
        meeting = self.store.get_meeting(zoom_id)
        if meeting is None:
            return None
        status_by_event = {
            "meeting.started": "live",
            "meeting.ended": "ended",
            "meeting.deleted": "cancelled",
            "meeting.updated": "scheduled",
        }
        status = status_by_event.get(event)
        if status is None:
            return meeting
        return self.store.update_meeting(meeting["id"], {"status": status})


# --- Webhook signature helpers ------------------------------------------------

def verify_webhook_signature(
    secret_token: str, timestamp: str, raw_body: bytes, signature: str
) -> bool:
    """Zoom: x-zm-signature = 'v0=' + HMAC_SHA256(secret, 'v0:{ts}:{body}')."""
    if not (secret_token and timestamp and signature):
        return False
    message = f"v0:{timestamp}:".encode("utf-8") + raw_body
    expected = "v0=" + hmac.new(
        secret_token.encode("utf-8"), message, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(expected, signature.strip())


def webhook_url_validation_response(secret_token: str, plain_token: str) -> dict[str, str]:
    encrypted = hmac.new(
        secret_token.encode("utf-8"), plain_token.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return {"plainToken": plain_token, "encryptedToken": encrypted}


# --- Factory (reads env each call so config changes/tests apply) --------------

_stores: dict[str, MeetingStore] = {}
_clients: dict[tuple[str, str], ZoomClient] = {}


def build_zoom_service(
    *, transport: httpx.BaseTransport | None = None, db_path: str | None = None
) -> ZoomService:
    path = db_path or settings.zoom_db_path
    store = _stores.get(path)
    if store is None:
        store = MeetingStore(path)
        _stores[path] = store
    client: ZoomClient | None = None
    if settings.zoom_configured:
        cache_key = (settings.zoom_account_id, settings.zoom_client_id)
        if transport is not None:
            client = ZoomClient(
                settings.zoom_account_id, settings.zoom_client_id,
                settings.zoom_client_secret, transport=transport,
            )
        else:
            client = _clients.get(cache_key)
            if client is None:
                client = ZoomClient(
                    settings.zoom_account_id, settings.zoom_client_id,
                    settings.zoom_client_secret,
                )
                _clients[cache_key] = client
    return ZoomService(store=store, client=client)


def zoom_status() -> dict[str, Any]:
    return {
        "ok": True,
        "provider": "Zoom Server-to-Server OAuth",
        "configured": settings.zoom_configured,
        "webhook_configured": bool(settings.zoom_webhook_secret_token),
        "sync_status": "ready" if settings.zoom_configured else "not_configured",
        "db_path_env": "ZOOM_DB_PATH",
        "default_timezone": DEFAULT_TIMEZONE,
    }
