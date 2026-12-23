"""Regression tests for Priority 2: demoted-host authorization enforcement.

Covers FastAPI REST, polling (/api/meet-signaling), and WebSocket (/ws/meet)
for both demoted meeting creators and demoted non-creators, plus self-removal
and host-on-host removal protections.
"""

from __future__ import annotations

import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest
from fastapi.testclient import TestClient

from services.meet_service import MeetRoom, Peer


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("MEET_DB_PATH", str(tmp_path / "meet.db"))
    monkeypatch.setenv("WORKSPACE_DB_PATH", str(tmp_path / "workspace.db"))
    monkeypatch.setenv("AUTH_SECRET", "test-secret-for-unit-tests-only")
    monkeypatch.setenv("ADMIN_EMAILS", "admin@example.com")
    monkeypatch.setenv("MENTOR_EMAILS", "mentor@example.com,cohost@example.com")
    monkeypatch.setenv("APP_ENV", "development")

    import services.auth_service as auth_service
    import services.meet_service as meet_service
    from services import workspace_store
    from api.routes import meet as meet_routes

    auth_service._attempts.clear()
    auth_service._store = None
    auth_service._store_path = None
    workspace_store._store = None
    workspace_store._store_path = None
    meet_service._store = None
    meet_service._store_path = None
    meet_service.room_manager.rooms.clear()
    meet_routes._POLL_PEERS.clear()
    meet_routes._POLL_MAIL.clear()
    meet_routes._POLL_REMOVED.clear()

    from main import app

    return app


def _signup(app, email: str, name: str) -> TestClient:
    c = TestClient(app)
    r = c.post(
        "/api/auth/signup",
        json={"email": email, "name": name, "password": "password123"},
    )
    assert r.status_code == 201, r.text
    return c


def _session_code(session_id: str = "ses-mon") -> str:
    from services.workspace_store import get_workspace_store

    return get_workspace_store().get_session(session_id)["meetCode"]


def _reserve_for_user(session_id: str, client: TestClient) -> None:
    r = client.post(f"/api/sessions/{session_id}/reserve")
    assert r.status_code == 201, r.text


def test_fastapi_polling_demoted_non_creator_loses_host_immediately(env, monkeypatch):
    from api.routes import meet as meet_routes

    code = _session_code("ses-mon")
    mentor = _signup(env, "mentor@example.com", "Mentor")
    student = _signup(env, "student@example.com", "Student")
    _reserve_for_user("ses-mon", student)

    m_join = mentor.post("/api/meet-signaling?action=join", json={"code": code})
    assert m_join.status_code == 200 and m_join.json()["role"] == "host"
    mentor_peer = m_join.json()["peerId"]

    s_join = student.post("/api/meet-signaling?action=join", json={"code": code})
    assert s_join.status_code == 200 and s_join.json()["role"] == "participant"
    student_peer = s_join.json()["peerId"]

    # Demote mentor to member while already joined as cached "host".
    monkeypatch.setenv("MENTOR_EMAILS", "cohost@example.com")

    for control, extra in (
        ("mute-all", {}),
        ("mute-request", {"targetPeerId": student_peer}),
        ("remove", {"targetPeerId": student_peer}),
        ("end", {}),
    ):
        res = mentor.post(
            "/api/meet-signaling?action=host-control",
            json={"code": code, "peerId": mentor_peer, "control": control, **extra},
        )
        assert res.status_code == 403, f"{control} unexpectedly returned {res.status_code}"

    # Cached peer role is downgraded immediately.
    assert meet_routes._POLL_PEERS[code][mentor_peer]["role"] == "participant"

    # Student is still present and received no host-control messages.
    polled = student.post("/api/meet-signaling?action=poll", json={"code": code, "peerId": student_peer})
    assert polled.status_code == 200
    msg_types = [m["type"] for m in polled.json()["messages"]]
    assert "mute-request" not in msg_types
    assert "removed" not in msg_types
    assert "ended" not in msg_types
    assert "presence" in msg_types
    participants = {p["peerId"]: p for p in polled.json()["participants"]}
    assert student_peer in participants
    assert participants[mentor_peer]["role"] == "participant"

    # Meeting was not ended.
    from services.meet_service import get_meet_store

    assert get_meet_store().get_by_code(code)["status"] != "ended"


def test_fastapi_polling_demoted_creator_loses_host_and_cancel(env, monkeypatch):
    mentor = _signup(env, "mentor@example.com", "Creator Mentor")
    admin = _signup(env, "admin@example.com", "Admin")
    student = _signup(env, "student@example.com", "Student")

    created = mentor.post("/api/meet/meetings", json={"title": "Creator Room"})
    assert created.status_code == 201, created.text
    code = created.json()["meeting"]["code"]

    m_join = mentor.post("/api/meet-signaling?action=join", json={"code": code})
    assert m_join.status_code == 200 and m_join.json()["role"] == "host"
    mentor_peer = m_join.json()["peerId"]

    # Attach a linked session so student can reserve and join the meeting.
    from services.workspace_store import get_workspace_store

    ws = get_workspace_store()
    ses = ws.add_session({"title": "Linked", "category": "London Killzone", "status": "UPCOMING"})
    ws.update_session(ses["id"], {"meetCode": code})
    _reserve_for_user(ses["id"], student)
    s_join = student.post("/api/meet-signaling?action=join", json={"code": code})
    assert s_join.status_code == 200
    student_peer = s_join.json()["peerId"]

    # Demote creator mentor to member.
    monkeypatch.setenv("MENTOR_EMAILS", "cohost@example.com")

    for control, extra in (
        ("mute-all", {}),
        ("mute-request", {"targetPeerId": student_peer}),
        ("remove", {"targetPeerId": student_peer}),
        ("end", {}),
    ):
        res = mentor.post(
            "/api/meet-signaling?action=host-control",
            json={"code": code, "peerId": mentor_peer, "control": control, **extra},
        )
        assert res.status_code == 403, f"creator {control} returned {res.status_code}"

    # Creator can no longer cancel the meeting they created once demoted.
    assert mentor.delete(f"/api/meet/meetings/{code}").status_code == 403

    # Rejoining without a reservation is denied; with a reservation they join as participant.
    assert mentor.post("/api/meet-signaling?action=join", json={"code": code}).status_code == 403
    _reserve_for_user(ses["id"], mentor)
    rejoin = mentor.post("/api/meet-signaling?action=join", json={"code": code})
    assert rejoin.status_code == 200
    assert rejoin.json()["role"] == "participant"

    # Active admin can still cancel.
    assert admin.delete(f"/api/meet/meetings/{code}").status_code == 200


def test_fastapi_websocket_demoted_non_creator_and_creator_lose_host(env, monkeypatch):
    # --- Part A: Demoted non-creator on open WebSocket ---
    code = _session_code("ses-mon")
    mentor = _signup(env, "mentor@example.com", "Mentor")
    student = _signup(env, "student@example.com", "Student")
    _reserve_for_user("ses-mon", student)

    with mentor.websocket_connect(f"/ws/meet/{code}") as host_ws:
        host_welcome = host_ws.receive_json()
        assert host_welcome["role"] == "host"
        host_peer = host_welcome["peerId"]

        with student.websocket_connect(f"/ws/meet/{code}") as student_ws:
            student_welcome = student_ws.receive_json()
            student_peer = student_welcome["peerId"]
            _ = host_ws.receive_json()  # peer-joined

            monkeypatch.setenv("MENTOR_EMAILS", "cohost@example.com")

            for payload in (
                {"type": "mute-request", "to": student_peer},
                {"type": "remove", "to": student_peer},
                {"type": "end"},
            ):
                host_ws.send_json(payload)
                err = host_ws.receive_json()
                assert err["type"] == "error", f"Expected error for {payload}, got {err}"

            # Student sees presence downgrade, never mute/remove/end.
            presence = student_ws.receive_json()
            assert presence["type"] == "presence"
            assert presence["peer"]["peerId"] == host_peer
            assert presence["peer"]["role"] == "participant"

    # --- Part B: Demoted creator on open WebSocket ---
    monkeypatch.setenv("MENTOR_EMAILS", "mentor@example.com")
    created = mentor.post("/api/meet/meetings", json={"title": "WS Creator Room"})
    assert created.status_code == 201
    code2 = created.json()["meeting"]["code"]

    with mentor.websocket_connect(f"/ws/meet/{code2}") as creator_ws:
        welcome2 = creator_ws.receive_json()
        assert welcome2["role"] == "host"
        monkeypatch.setenv("MENTOR_EMAILS", "cohost@example.com")
        creator_ws.send_json({"type": "end"})
        err2 = creator_ws.receive_json()
        assert err2["type"] == "error"

    from services.meet_service import get_meet_store

    assert get_meet_store().get_by_code(code2)["status"] != "ended"


def test_polling_and_ws_prevent_self_and_host_removal(env):
    code = _session_code("ses-mon")
    mentor = _signup(env, "mentor@example.com", "Mentor")
    cohost = _signup(env, "cohost@example.com", "Cohost")
    student = _signup(env, "student@example.com", "Student")
    _reserve_for_user("ses-mon", student)

    m_peer = mentor.post("/api/meet-signaling?action=join", json={"code": code}).json()["peerId"]
    c_peer = cohost.post("/api/meet-signaling?action=join", json={"code": code}).json()["peerId"]
    s_peer = student.post("/api/meet-signaling?action=join", json={"code": code}).json()["peerId"]

    # Self-remove and self-mute rejected.
    assert mentor.post(
        "/api/meet-signaling?action=host-control",
        json={"code": code, "peerId": m_peer, "control": "remove", "targetPeerId": m_peer},
    ).status_code == 422
    assert mentor.post(
        "/api/meet-signaling?action=host-control",
        json={"code": code, "peerId": m_peer, "control": "mute-request", "targetPeerId": m_peer},
    ).status_code == 422

    # Missing target rejected.
    assert mentor.post(
        "/api/meet-signaling?action=host-control",
        json={"code": code, "peerId": m_peer, "control": "remove", "targetPeerId": "does-not-exist"},
    ).status_code == 404

    # Host cannot remove another host.
    assert mentor.post(
        "/api/meet-signaling?action=host-control",
        json={"code": code, "peerId": m_peer, "control": "remove", "targetPeerId": c_peer},
    ).status_code == 403

    # Legitimate host action on student succeeds.
    assert mentor.post(
        "/api/meet-signaling?action=host-control",
        json={"code": code, "peerId": m_peer, "control": "remove", "targetPeerId": s_peer},
    ).status_code == 200

    # Unit check on MeetRoom self/host removal guards + live is_host_fn override.
    async def run():
        room = MeetRoom("r-1")
        h1_in, h2_in, g_in = [], [], []
        async def s1(m): h1_in.append(m)
        async def s2(m): h2_in.append(m)
        async def sg(m): g_in.append(m)
        await room.join(Peer("h1", "H1", "host", s1))
        await room.join(Peer("h2", "H2", "host", s2))
        await room.join(Peer("g1", "G1", "participant", sg))

        await room.handle("h1", {"type": "remove", "to": "h1"}, is_host_fn=lambda: True)
        assert "h1" in room.peers and h1_in[-1]["type"] == "error"

        await room.handle("h1", {"type": "remove", "to": "h2"}, is_host_fn=lambda: True)
        assert "h2" in room.peers and h1_in[-1]["type"] == "error"

        await room.handle("h1", {"type": "remove", "to": "g1"}, is_host_fn=lambda: False)
        assert "g1" in room.peers and room.peers["h1"].role == "participant"

    asyncio.run(run())


def test_websocket_revoked_session_cannot_run_host_actions(env):
    code = _session_code("ses-mon")
    mentor = _signup(env, "mentor@example.com", "Mentor")

    with mentor.websocket_connect(f"/ws/meet/{code}") as ws:
        welcome = ws.receive_json()
        assert welcome["role"] == "host"
        # Revoke session while WebSocket is open.
        assert mentor.post("/api/auth/logout").status_code == 200
        ws.send_json({"type": "end"})
        err = ws.receive_json()
        assert err["type"] == "error"

    from services.meet_service import get_meet_store

    assert get_meet_store().get_by_code(code)["status"] != "ended"
