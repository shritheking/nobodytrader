"""peerId ownership for Nobody Meet websocket signaling."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("MEET_DB_PATH", str(tmp_path / "meet.db"))
    monkeypatch.setenv("WORKSPACE_DB_PATH", str(tmp_path / "workspace.db"))
    monkeypatch.setenv("AUTH_SECRET", "test-secret-for-unit-tests-only")
    monkeypatch.setenv("MENTOR_EMAILS", "mentor@example.com")
    monkeypatch.setenv("APP_ENV", "development")
    import services.auth_service as auth_service
    from services import workspace_store
    import services.meet_service as meet_service

    auth_service._attempts.clear()
    auth_service._store = None
    auth_service._store_path = None
    workspace_store._store = None
    workspace_store._store_path = None
    meet_service._store = None
    meet_service._store_path = None
    from main import app

    return TestClient(app)


def signup(client, email, name):
    response = client.post(
        "/api/auth/signup",
        json={"email": email, "name": name, "password": "password123"},
    )
    assert response.status_code == 201, response.text


def meet_code():
    from services.workspace_store import get_workspace_store

    return get_workspace_store().get_session("ses-mon")["meetCode"]


def test_websocket_peer_identity_is_server_owned(client):
    code = meet_code()
    signup(client, "mentor@example.com", "Mentor")
    mentor = TestClient(client.app)
    mentor.post("/api/auth/login", json={"email": "mentor@example.com", "password": "password123"})

    signup(client, "seat@example.com", "Seat Holder")
    assert client.post("/api/sessions/ses-mon/reserve").status_code == 201

    with mentor.websocket_connect(f"/ws/meet/{code}?name=Spoofed Host") as host_ws:
        host_welcome = host_ws.receive_json()
        host_peer = host_welcome["peerId"]
        assert host_welcome["role"] == "host"
        assert len(host_peer) >= 32
        assert "userId" not in host_welcome
        assert all("userId" not in peer for peer in host_welcome["participants"])

        with client.websocket_connect(f"/ws/meet/{code}?name=Spoofed Student") as student_ws:
            student_welcome = student_ws.receive_json()
            student_peer = student_welcome["peerId"]
            assert student_peer != host_peer
            assert student_welcome["role"] == "participant"
            joined = host_ws.receive_json()
            assert joined["peer"]["name"] == "Seat Holder"
            assert "userId" not in joined["peer"]

            student_ws.send_json({"type": "end", "peerId": host_peer})
            denied = student_ws.receive_json()
            assert denied["type"] == "error"
            assert client.get(f"/api/meet/meetings/{code}").json()["meeting"]["status"] != "ended"

            student_ws.send_json({"type": "remove", "to": host_peer, "peerId": host_peer})
            denied = student_ws.receive_json()
            assert denied["type"] == "error"

            student_ws.send_json({
                "type": "chat",
                "text": "hello",
                "peerId": student_peer,
                "from": host_peer,
                "name": "Mentor",
            })
            # Spoofed from/peerId is rejected before broadcast.
            denied = student_ws.receive_json()
            assert denied["type"] == "error"

            student_ws.send_json({"type": "chat", "text": "hello class", "name": "Mentor"})
            chat = host_ws.receive_json()
            assert chat["type"] == "chat"
            assert chat["from"] == student_peer
            assert chat["name"] == "Seat Holder"

            student_ws.send_json({"type": "offer", "to": host_peer, "payload": {"sdp": "x"}, "from": host_peer})
            denied = student_ws.receive_json()
            assert denied["type"] == "error"

            student_ws.send_json({"type": "offer", "to": host_peer, "payload": {"sdp": "x"}})
            offer = host_ws.receive_json()
            assert offer["type"] == "offer" and offer["from"] == student_peer

            host_ws.send_json({"type": "mute-request", "to": student_peer})
            muted = student_ws.receive_json()
            assert muted["type"] == "mute-request" and muted["from"] == host_peer

            host_ws.send_json({"type": "end"})
            ended = student_ws.receive_json()
            assert ended["type"] == "ended"
