"""SQLite persistence for the charts page and live sessions page.

Stores watchlist catalog, simulated trade history / positions / pending
orders, classroom sessions, roster and chat. Seeded once from
workspace_seed so a fresh database matches the existing UI data.

SQLite needs a persistent disk on the FastAPI host. It is not durable on
Vercel; the serverless equivalents use Upstash/Vercel KV instead.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from config.settings import settings
from services.meet_service import generate_meeting_code, get_meet_store
from services.workspace_seed import (
    CHAT_SEED,
    SESSION_STATUSES,
    SESSIONS_SEED,
    TRADES_SEED,
    USERS_SEED,
    WATCHLIST_SEED,
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _json(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"))


class WorkspaceStore:
    def __init__(self, db_path: str):
        self.db_path = db_path
        self._lock = threading.Lock()
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()
        self._migrate_reservations()
        self._seed_if_empty()
        self._ensure_meet_rooms()

    def _migrate_reservations(self) -> None:
        with self._lock, self._conn:
            cols = {
                row["name"]
                for row in self._conn.execute("PRAGMA table_info(session_reservations)")
            }
            if "user_id" not in cols:
                self._conn.execute(
                    "ALTER TABLE session_reservations ADD COLUMN user_id TEXT NOT NULL DEFAULT ''"
                )
            if "status" not in cols:
                self._conn.execute(
                    "ALTER TABLE session_reservations ADD COLUMN status TEXT NOT NULL DEFAULT 'active'"
                )
            self._conn.execute(
                """
                CREATE UNIQUE INDEX IF NOT EXISTS idx_reservation_user_session
                ON session_reservations(session_id, user_id)
                WHERE user_id != '' AND status = 'active'
                """
            )

    def _init_schema(self) -> None:
        with self._lock, self._conn:
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS workspace_meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS chart_watchlist (
                    symbol TEXT PRIMARY KEY,
                    payload TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS chart_trades (
                    id TEXT PRIMARY KEY,
                    payload TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS chart_positions (
                    id TEXT PRIMARY KEY,
                    payload TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS chart_orders (
                    id TEXT PRIMARY KEY,
                    payload TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS live_sessions (
                    id TEXT PRIMARY KEY,
                    payload TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS classroom_users (
                    id TEXT PRIMARY KEY,
                    payload TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS classroom_chat (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    user_name TEXT NOT NULL,
                    text TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS session_reservations (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    user_id TEXT NOT NULL DEFAULT '',
                    user_name TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'active',
                    created_at TEXT NOT NULL
                );
                """
            )

    def _seed_if_empty(self) -> None:
        with self._lock:
            seeded = self._conn.execute(
                "SELECT value FROM workspace_meta WHERE key = 'seeded'"
            ).fetchone()
            version = self._conn.execute(
                "SELECT value FROM workspace_meta WHERE key = 'seed_version'"
            ).fetchone()
        if seeded and version and version["value"] == "html-v7":
            return
        if seeded:
            with self._lock, self._conn:
                self._conn.execute("DELETE FROM live_sessions")
                self._conn.execute("DELETE FROM classroom_chat")
                self._conn.execute("DELETE FROM workspace_meta WHERE key = 'seeded'")
        now = _now_iso()
        with self._lock, self._conn:
            for item in WATCHLIST_SEED:
                self._conn.execute(
                    "INSERT OR REPLACE INTO chart_watchlist (symbol, payload) VALUES (?, ?)",
                    (item["symbol"], _json(item)),
                )
            for trade in TRADES_SEED:
                self._conn.execute(
                    "INSERT OR REPLACE INTO chart_trades (id, payload, created_at) VALUES (?, ?, ?)",
                    (trade["id"], _json(trade), now),
                )
            for session in SESSIONS_SEED:
                row = dict(session)
                row["meetCode"] = generate_meeting_code()
                self._conn.execute(
                    """
                    INSERT OR REPLACE INTO live_sessions (id, payload, created_at, updated_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    (row["id"], _json(row), now, now),
                )
            for user in USERS_SEED:
                self._conn.execute(
                    "INSERT OR REPLACE INTO classroom_users (id, payload) VALUES (?, ?)",
                    (user["id"], _json(user)),
                )
            for session in SESSIONS_SEED:
                for msg in CHAT_SEED:
                    self._conn.execute(
                        """
                        INSERT OR REPLACE INTO classroom_chat
                        (id, session_id, user_name, text, created_at)
                        VALUES (?, ?, ?, ?, ?)
                        """,
                        (f"{session['id']}-{msg['id']}", session["id"], msg["user"], msg["text"], now),
                    )
            self._conn.execute(
                "INSERT OR REPLACE INTO workspace_meta (key, value) VALUES ('seeded', ?)",
                (now,),
            )
            self._conn.execute(
                "INSERT OR REPLACE INTO workspace_meta (key, value) VALUES ('seed_version', ?)",
                ("html-v7",),
            )

    def _ensure_meet_rooms(self) -> None:
        meet = get_meet_store()
        for session in self.list_sessions():
            code = session.get("meetCode")
            if not code:
                continue
            if meet.get_by_code(code) is None:
                meeting = meet.create_meeting({
                    "title": session["title"],
                    "agenda": session.get("description") or "",
                    "host_name": session.get("instructor") or "Host",
                    "host_user_id": "",
                    "start_time": session.get("scheduledAt"),
                    "duration": session.get("durationMinutes") or 60,
                    "timezone": "Asia/Kolkata",
                })
                # Keep the session's stored code stable by rewriting the
                # generated Nobody Meet row onto that code when unused.
                if meeting["code"] != code and meet.get_by_code(code) is None:
                    with meet._lock, meet._conn:
                        meet._conn.execute(
                            "UPDATE meet_meetings SET code = ? WHERE id = ?",
                            (code, meeting["id"]),
                        )

    def list_watchlist(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM chart_watchlist"
            ).fetchall()
        items = [json.loads(r["payload"]) for r in rows]
        order = {item["symbol"]: idx for idx, item in enumerate(WATCHLIST_SEED)}
        items.sort(key=lambda item: order.get(item["symbol"], 999))
        return items

    def list_trades(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM chart_trades ORDER BY created_at DESC, id DESC"
            ).fetchall()
        return [json.loads(r["payload"]) for r in rows]

    def add_trade(self, trade: dict[str, Any]) -> dict[str, Any]:
        row = dict(trade)
        row["id"] = row.get("id") or f"trd-{uuid.uuid4().hex[:10]}"
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT INTO chart_trades (id, payload, created_at) VALUES (?, ?, ?)",
                (row["id"], _json(row), _now_iso()),
            )
        return row

    def list_positions(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM chart_positions ORDER BY created_at DESC"
            ).fetchall()
        return [json.loads(r["payload"]) for r in rows]

    def list_orders(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM chart_orders ORDER BY created_at DESC"
            ).fetchall()
        return [json.loads(r["payload"]) for r in rows]

    def list_sessions(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM live_sessions ORDER BY created_at ASC"
            ).fetchall()
        sessions = [json.loads(r["payload"]) for r in rows]
        seed_ids = [s["id"] for s in SESSIONS_SEED]
        sessions.sort(key=lambda s: (0, seed_ids.index(s["id"])) if s["id"] in seed_ids else (1, s.get("createdAt") or ""))
        # Newest admin-created sessions first after the original seed order,
        # matching the previous in-memory prepend behaviour.
        seeded = [s for s in sessions if s["id"] in seed_ids]
        extra = [s for s in sessions if s["id"] not in seed_ids]
        extra.sort(key=lambda s: s.get("createdAt") or "", reverse=True)
        return extra + seeded

    def get_session(self, session_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT payload FROM live_sessions WHERE id = ?", (session_id,)
            ).fetchone()
        return json.loads(row["payload"]) if row else None

    def add_session(self, data: dict[str, Any]) -> dict[str, Any]:
        now = _now_iso()
        row = {
            "id": data.get("id") or f"ses-{uuid.uuid4().hex[:10]}",
            "day": data.get("day") or "",
            "title": data["title"],
            "timeLabel": data.get("timeLabel") or data.get("scheduledAt") or "",
            "instructor": data.get("instructor") or "Mr Nobody",
            "instructorRole": data.get("instructorRole") or "Lead Institutional Mentor",
            "category": data.get("category") or "London Killzone",
            "status": data.get("status") if data.get("status") in SESSION_STATUSES else "UPCOMING",
            "scheduledAt": data.get("scheduledAt") or "",
            "durationMinutes": int(data.get("durationMinutes") or 60),
            "description": data.get("description") or "",
            "requiredTier": data.get("requiredTier") or "Premium",
            "seatLimit": int(data.get("seatLimit") or settings.session_seat_limit),
            "meetCode": generate_meeting_code(),
            "createdAt": now,
        }
        if data.get("recordingDuration"):
            row["recordingDuration"] = data["recordingDuration"]
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO live_sessions (id, payload, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (row["id"], _json(row), now, now),
            )
        self._ensure_meet_rooms()
        for msg in CHAT_SEED:
            self.add_chat(row["id"], msg["user"], msg["text"], msg_id=f"{row['id']}-{msg['id']}")
        return row

    def update_session_status(self, session_id: str, status: str) -> dict[str, Any] | None:
        if status not in SESSION_STATUSES:
            return None
        session = self.get_session(session_id)
        if session is None:
            return None
        session["status"] = status
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE live_sessions SET payload = ?, updated_at = ? WHERE id = ?",
                (_json(session), _now_iso(), session_id),
            )
        return session

    def list_users(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT payload FROM classroom_users").fetchall()
        users = [json.loads(r["payload"]) for r in rows]
        order = {item["id"]: idx for idx, item in enumerate(USERS_SEED)}
        users.sort(key=lambda u: order.get(u["id"], 999))
        return users

    def list_chat(self, session_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT id, user_name, text, created_at
                FROM classroom_chat WHERE session_id = ?
                ORDER BY created_at ASC, id ASC
                """,
                (session_id,),
            ).fetchall()
        return [
            {"id": r["id"], "user": r["user_name"], "text": r["text"], "createdAt": r["created_at"]}
            for r in rows
        ]

    def add_chat(
        self,
        session_id: str,
        user_name: str,
        text: str,
        msg_id: str | None = None,
    ) -> dict[str, Any]:
        row = {
            "id": msg_id or f"sc-{uuid.uuid4().hex[:12]}",
            "user": (user_name or "Trader")[:80],
            "text": text.strip()[:1000],
            "createdAt": _now_iso(),
        }
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO classroom_chat (id, session_id, user_name, text, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (row["id"], session_id, row["user"], row["text"], row["createdAt"]),
            )
        return row

    def seat_limit(self, session: dict[str, Any]) -> int:
        try:
            limit = int(session.get("seatLimit") or settings.session_seat_limit)
        except (TypeError, ValueError):
            limit = settings.session_seat_limit
        return max(1, limit)

    def reserve_seat(self, session_id: str, user_id: str, user_name: str) -> dict[str, Any]:
        """Atomically reserve one seat. Raises ValueError with a stable code."""
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                session_row = self._conn.execute(
                    "SELECT payload FROM live_sessions WHERE id = ?", (session_id,)
                ).fetchone()
                if session_row is None:
                    raise ValueError("not_found")
                session = json.loads(session_row["payload"])
                if session.get("status") == "COMPLETED":
                    raise ValueError("completed")
                existing = self._conn.execute(
                    """
                    SELECT id FROM session_reservations
                    WHERE session_id = ? AND user_id = ? AND status = 'active'
                    """,
                    (session_id, user_id),
                ).fetchone()
                if existing:
                    raise ValueError("duplicate")
                taken = self._conn.execute(
                    """
                    SELECT COUNT(*) AS n FROM session_reservations
                    WHERE session_id = ? AND status = 'active'
                    """,
                    (session_id,),
                ).fetchone()["n"]
                if taken >= self.seat_limit(session):
                    raise ValueError("full")
                row = {
                    "id": f"rsv-{uuid.uuid4().hex[:12]}",
                    "sessionId": session_id,
                    "userId": user_id,
                    "user": (user_name or "Trader")[:80],
                    "status": "active",
                    "createdAt": _now_iso(),
                }
                self._conn.execute(
                    """
                    INSERT INTO session_reservations
                    (id, session_id, user_id, user_name, status, created_at)
                    VALUES (?, ?, ?, ?, 'active', ?)
                    """,
                    (row["id"], session_id, user_id, row["user"], row["createdAt"]),
                )
                self._conn.execute("COMMIT")
                return row
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

    def cancel_reservation(self, session_id: str, user_id: str) -> dict[str, Any] | None:
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                row = self._conn.execute(
                    """
                    SELECT id, session_id, user_id, user_name, created_at
                    FROM session_reservations
                    WHERE session_id = ? AND user_id = ? AND status = 'active'
                    """,
                    (session_id, user_id),
                ).fetchone()
                if row is None:
                    self._conn.execute("COMMIT")
                    return None
                self._conn.execute(
                    "UPDATE session_reservations SET status = 'cancelled' WHERE id = ?",
                    (row["id"],),
                )
                self._conn.execute("COMMIT")
                return {
                    "id": row["id"],
                    "sessionId": row["session_id"],
                    "userId": row["user_id"],
                    "user": row["user_name"],
                    "status": "cancelled",
                    "createdAt": row["created_at"],
                }
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

    def list_reservations(self, session_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT id, session_id, user_id, user_name, status, created_at
                FROM session_reservations
                WHERE session_id = ? AND status = 'active'
                ORDER BY created_at ASC
                """,
                (session_id,),
            ).fetchall()
        return [
            {
                "id": r["id"],
                "sessionId": r["session_id"],
                "userId": r["user_id"],
                "user": r["user_name"],
                "status": r["status"],
                "createdAt": r["created_at"],
            }
            for r in rows
        ]

    def list_user_reservations(self, user_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT id, session_id, user_id, user_name, status, created_at
                FROM session_reservations
                WHERE user_id = ? AND status = 'active'
                ORDER BY created_at DESC
                """,
                (user_id,),
            ).fetchall()
        out = []
        for r in rows:
            session = self.get_session(r["session_id"]) or {}
            out.append({
                "id": r["id"],
                "sessionId": r["session_id"],
                "user": r["user_name"],
                "title": session.get("title") or "",
                "day": session.get("day") or "",
                "timeLabel": session.get("timeLabel") or "",
                "status": r["status"],
                "createdAt": r["created_at"],
            })
        return out

    def active_reservation_count(self, session_id: str) -> int:
        with self._lock:
            row = self._conn.execute(
                """
                SELECT COUNT(*) AS n FROM session_reservations
                WHERE session_id = ? AND status = 'active'
                """,
                (session_id,),
            ).fetchone()
        return int(row["n"] if row else 0)

    def update_session(self, session_id: str, updates: dict[str, Any]) -> dict[str, Any] | None:
        session = self.get_session(session_id)
        if session is None:
            return None
        session.update(updates)
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE live_sessions SET payload = ?, updated_at = ? WHERE id = ?",
                (_json(session), _now_iso(), session_id),
            )
        return session


_store: WorkspaceStore | None = None
_store_path: str | None = None


def get_workspace_store() -> WorkspaceStore:
    global _store, _store_path
    path = settings.workspace_db_path
    if _store is None or _store_path != path:
        _store = WorkspaceStore(path)
        _store_path = path
    return _store
