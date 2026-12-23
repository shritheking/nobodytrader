"""Nobody Meet — independent live meeting/classroom backend.

This is Shri's own meeting system (not Zoom): scheduled sessions with
meeting codes persisted in SQLite, plus an in-memory WebSocket signaling
room manager (presence, offer/answer/ICE relay, chat, hand raise, host
controls). Media is peer-to-peer WebRTC; the server only relays signaling.

Signaling needs a long-lived process, so it runs on the FastAPI host.
Vercel serverless cannot hold WebSockets — ``api/meet-signaling.js``
provides a polling fallback backed by KV for that deployment shape.
"""

from __future__ import annotations

import secrets
import sqlite3
import string
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from config.settings import settings

MEETING_COLUMNS = [
    "id", "code", "title", "agenda", "host_name", "host_user_id",
    "start_time", "duration", "timezone", "status", "created_at", "updated_at",
]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def generate_meeting_code() -> str:
    alphabet = string.ascii_lowercase
    part = lambda n: "".join(secrets.choice(alphabet) for _ in range(n))  # noqa: E731
    return f"{part(3)}-{part(4)}-{part(3)}"


class MeetStore:
    def __init__(self, db_path: str):
        self.db_path = db_path
        self._lock = threading.Lock()
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock, self._conn:
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS meet_meetings (
                    id TEXT PRIMARY KEY,
                    code TEXT NOT NULL UNIQUE,
                    title TEXT NOT NULL,
                    agenda TEXT NOT NULL DEFAULT '',
                    host_name TEXT NOT NULL DEFAULT '',
                    host_user_id TEXT NOT NULL DEFAULT '',
                    start_time TEXT,
                    duration INTEGER NOT NULL DEFAULT 60,
                    timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
                    status TEXT NOT NULL DEFAULT 'scheduled',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )

    def create_meeting(self, data: dict[str, Any]) -> dict[str, Any]:
        for _ in range(10):
            code = generate_meeting_code()
            if not self.get_by_code(code):
                break
        row = {
            "id": f"meet-{uuid.uuid4().hex[:12]}",
            "code": code,
            "title": data["title"],
            "agenda": data.get("agenda") or "",
            "host_name": data.get("host_name") or "",
            "host_user_id": data.get("host_user_id") or "",
            "start_time": data.get("start_time"),
            "duration": int(data.get("duration") or 60),
            "timezone": data.get("timezone") or "Asia/Kolkata",
            "status": "scheduled",
            "created_at": _now_iso(),
            "updated_at": _now_iso(),
        }
        cols = ", ".join(MEETING_COLUMNS)
        marks = ", ".join("?" for _ in MEETING_COLUMNS)
        with self._lock, self._conn:
            self._conn.execute(
                f"INSERT INTO meet_meetings ({cols}) VALUES ({marks})",
                [row[c] for c in MEETING_COLUMNS],
            )
        return row

    def get_by_code(self, code: str):
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM meet_meetings WHERE code = ?", (code.strip().lower(),)
            ).fetchone()
        return dict(row) if row else None

    def list_meetings(self, upcoming_only: bool = True):
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM meet_meetings ORDER BY COALESCE(start_time, created_at) ASC"
            ).fetchall()
        meetings = [dict(r) for r in rows]
        if upcoming_only:
            meetings = [
                m for m in meetings if m["status"] in ("scheduled", "live")
            ]
        return meetings

    def set_status(self, code: str, status: str):
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE meet_meetings SET status = ?, updated_at = ? WHERE code = ?",
                (status, _now_iso(), code.strip().lower()),
            )
        return self.get_by_code(code)


def public_meeting(meeting: dict[str, Any], include_code: bool = True) -> dict[str, Any]:
    item = {
        "id": meeting["id"],
        "title": meeting["title"],
        "agenda": meeting.get("agenda") or "",
        "hostName": meeting.get("host_name") or "",
        "startTime": meeting.get("start_time"),
        "durationMinutes": meeting.get("duration") or 60,
        "timezone": meeting.get("timezone") or "Asia/Kolkata",
        "status": meeting.get("status") or "scheduled",
        "provider": "nobody-meet",
    }
    if include_code:
        item["code"] = meeting["code"]
        item["joinPath"] = f"/sessions?meet={meeting['code']}"
    return item


def ice_servers() -> list[dict[str, Any]]:
    """Public STUN by default; TURN only when configured via env.

    TURN credentials are necessarily visible to meeting clients; prefer
    short-lived/ephemeral TURN credentials from your TURN provider.
    """
    servers: list[dict[str, Any]] = [
        {"urls": ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"]}
    ]
    if settings.turn_urls:
        turn: dict[str, Any] = {"urls": settings.turn_urls}
        if settings.turn_username:
            turn["username"] = settings.turn_username
        if settings.turn_credential:
            turn["credential"] = settings.turn_credential
        servers.append(turn)
    return servers


# ------------------------------------------------------------ signaling rooms
class Peer:
    def __init__(self, peer_id: str, name: str, role: str, send, user_id: str = ""):
        self.peer_id = peer_id
        self.user_id = user_id
        self.name = name or "Trader"
        self.role = role  # 'host' | 'participant'
        self.send = send  # async callable(dict)
        self.mic = False
        self.cam = False
        self.hand = False
        self.sharing = False

    def presence(self) -> dict[str, Any]:
        return {
            "peerId": self.peer_id,
            "name": self.name,
            "role": self.role,
            "mic": self.mic,
            "cam": self.cam,
            "hand": self.hand,
            "sharing": self.sharing,
        }


class MeetRoom:
    """Pure room logic (transport-agnostic, unit-testable)."""

    RELAY_TYPES = {"offer", "answer", "ice"}
    HOST_ONLY = {"mute-request", "remove", "end"}

    def __init__(self, code: str):
        self.code = code
        self.peers: dict[str, Peer] = {}
        self.ended = False

    def participants(self):
        return [p.presence() for p in self.peers.values()]

    async def _broadcast(self, message: dict, exclude: str | None = None):
        for peer in list(self.peers.values()):
            if peer.peer_id != exclude:
                await peer.send(message)

    async def join(self, peer: Peer) -> dict:
        """Add peer; return the welcome payload for the joining peer."""
        existing = self.participants()
        self.peers[peer.peer_id] = peer
        await self._broadcast(
            {"type": "peer-joined", "peer": peer.presence()},
            exclude=peer.peer_id,
        )
        return {
            "type": "welcome",
            "code": self.code,
            "peerId": peer.peer_id,
            "role": peer.role,
            "participants": existing,
            "iceServers": ice_servers(),
        }

    async def leave(self, peer_id: str):
        if self.peers.pop(peer_id, None) is not None:
            await self._broadcast({"type": "peer-left", "peerId": peer_id})

    async def handle(self, peer_id: str, message: dict, is_host_fn=None) -> None:
        peer = self.peers.get(peer_id)
        if peer is None or self.ended:
            return
        for claimed in (message.get("peerId"), message.get("from")):
            claimed_id = str(claimed or "")
            if claimed_id and claimed_id != peer_id:
                await peer.send({"type": "error", "message": "That meeting peer does not belong to you."})
                return
        msg_type = str(message.get("type") or "")

        if is_host_fn is not None:
            is_host = bool(is_host_fn())
            expected_role = "host" if is_host else "participant"
            if peer.role != expected_role:
                peer.role = expected_role
                await self._broadcast(
                    {"type": "presence", "peer": peer.presence()}, exclude=peer_id
                )
        else:
            is_host = peer.role == "host"

        if msg_type in self.HOST_ONLY and not is_host:
            await peer.send({
                "type": "error",
                "message": "Only the host can do that.",
            })
            return

        if msg_type in self.RELAY_TYPES:
            target = self.peers.get(str(message.get("to") or ""))
            if target is None:
                return
            await target.send({
                "type": msg_type,
                "from": peer_id,
                "payload": message.get("payload"),
            })
        elif msg_type == "chat":
            text = str(message.get("text") or "").strip()[:1000]
            if text:
                # Sender appends locally; broadcast to everyone else.
                await self._broadcast({
                    "type": "chat",
                    "from": peer_id,
                    "name": peer.name,
                    "text": text,
                    "at": _now_iso(),
                }, exclude=peer_id)
        elif msg_type == "presence":
            peer.mic = bool(message.get("mic"))
            peer.cam = bool(message.get("cam"))
            peer.hand = bool(message.get("hand"))
            peer.sharing = bool(message.get("sharing"))
            await self._broadcast(
                {"type": "presence", "peer": peer.presence()}, exclude=peer_id
            )
        elif msg_type == "mute-request":
            target_id = str(message.get("to") or "")
            if not target_id or target_id == peer_id:
                await peer.send({"type": "error", "message": "Choose another participant."})
                return
            target = self.peers.get(target_id)
            if target is not None:
                await target.send({"type": "mute-request", "from": peer_id})
        elif msg_type == "remove":
            target_id = str(message.get("to") or "")
            if not target_id or target_id == peer_id:
                await peer.send({"type": "error", "message": "Choose another participant."})
                return
            target = self.peers.get(target_id)
            if target is None:
                await peer.send({"type": "error", "message": "Participant not found."})
                return
            if target.role == "host":
                await peer.send({"type": "error", "message": "Cannot remove another host."})
                return
            await target.send({"type": "removed", "from": peer_id})
            await self.leave(target_id)
        elif msg_type == "end":
            self.ended = True
            await self._broadcast({"type": "ended", "from": peer_id})
            self.peers.clear()


class MeetRoomManager:
    def __init__(self):
        self.rooms: dict[str, MeetRoom] = {}
        self._lock = threading.Lock()

    def room(self, code: str) -> MeetRoom:
        key = code.strip().lower()
        with self._lock:
            if key not in self.rooms or self.rooms[key].ended:
                self.rooms[key] = MeetRoom(key)
            return self.rooms[key]

    def participant_count(self, code: str) -> int:
        room = self.rooms.get(code.strip().lower())
        return len(room.peers) if room else 0


room_manager = MeetRoomManager()

_store: MeetStore | None = None
_store_path: str | None = None


def get_meet_store() -> MeetStore:
    global _store, _store_path
    path = settings.meet_db_path
    if _store is None or _store_path != path:
        _store = MeetStore(path)
        _store_path = path
    return _store
