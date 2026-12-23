"""Local /api/meet-signaling polling contract used by the classroom UI."""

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
    monkeypatch.setenv("APP_ENV", "development")
    import services.auth_service as auth_service
    from services import workspace_store
    import services.meet_service as meet_service
    from api.routes import meet as meet_routes

    auth_service._attempts.clear()
    auth_service._store = None
    auth_service._store_path = None
    workspace_store._store = None
    workspace_store._store_path = None
    meet_service._store = None
    meet_service._store_path = None
    meet_routes._POLL_PEERS.clear()
    meet_routes._POLL_MAIL.clear()
    from main import app

    return TestClient(app)


def test_meet_signaling_requires_auth_and_reservation(client):
    denied = client.post("/api/meet-signaling?action=join", json={"code": "abc-defg-hij"})
    assert denied.status_code == 401

    signup = client.post(
        "/api/auth/signup",
        json={"email": "phase4-student@example.com", "name": "Phase Four", "password": "password123"},
    )
    assert signup.status_code == 201, signup.text
    sessions = client.get("/api/sessions").json()["sessions"]
    monday = next(row for row in sessions if row["id"] == "ses-mon")
    assert "meetCode" not in monday
    assert monday["seatLimit"] >= 1
    assert monday["seatsLeft"] == monday["seatLimit"]

    reserved = client.post("/api/sessions/ses-mon/reserve")
    assert reserved.status_code == 201, reserved.text
    after = client.get("/api/sessions").json()["sessions"]
    monday = next(row for row in after if row["id"] == "ses-mon")
    assert monday["seatsLeft"] == monday["seatLimit"] - 1
    code = monday.get("meetCode")
    assert code

    joined = client.post("/api/meet-signaling?action=join", json={"code": code, "peerId": "client-made"})
    assert joined.status_code == 200, joined.text
    peer_id = joined.json()["peerId"]
    assert peer_id and peer_id != "client-made"

    polled = client.post("/api/meet-signaling?action=poll", json={"code": code, "peerId": peer_id})
    assert polled.status_code == 200, polled.text
    assert any(row["peerId"] == peer_id for row in polled.json()["participants"])

    chat = client.post(
        "/api/meet-signaling?action=chat",
        json={"code": code, "peerId": peer_id, "text": "<b>hi</b>"},
    )
    assert chat.status_code == 200, chat.text

    left = client.post("/api/meet-signaling?action=leave", json={"code": code, "peerId": peer_id})
    assert left.status_code == 200, left.text


def test_unreserved_student_cannot_join(client):
    host = client.post(
        "/api/auth/signup",
        json={"email": "phase4-host@example.com", "name": "Host Student", "password": "password123"},
    )
    assert host.status_code == 201, host.text
    assert client.post("/api/sessions/ses-wed/reserve").status_code == 201
    code = client.get("/api/sessions/ses-wed").json()["session"]["meetCode"]
    client.post("/api/auth/logout")

    guest = client.post(
        "/api/auth/signup",
        json={"email": "phase4-guest@example.com", "name": "Guest Student", "password": "password123"},
    )
    assert guest.status_code == 201, guest.text
    blocked = client.post("/api/meet-signaling?action=join", json={"code": code})
    assert blocked.status_code == 403
