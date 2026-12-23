"""Phase 2 API security: ICE auth, meeting creation roles, and rate limits."""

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
    monkeypatch.setenv("ADMIN_EMAILS", "boss@example.com")
    monkeypatch.setenv("MENTOR_EMAILS", "mentor@example.com")
    monkeypatch.setenv("MEET_CREATE_RATE_LIMIT", "2")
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


def test_ice_config_requires_authentication(client):
    assert client.get("/api/meet/ice-config").status_code == 401
    signup(client, "seat@example.com", "Seat Holder")
    ice = client.get("/api/meet/ice-config")
    assert ice.status_code == 200
    assert ice.json()["iceServers"]


def test_create_meeting_roles_and_rate_limit(client):
    payload = {"title": "London Open", "duration": 60}
    assert client.post("/api/meet/meetings", json=payload).status_code == 401

    signup(client, "seat@example.com", "Seat Holder")
    assert client.post("/api/meet/meetings", json=payload).status_code == 403
    client.post("/api/auth/logout")

    signup(client, "mentor@example.com", "Mentor")
    assert client.post("/api/meet/meetings", json=payload).status_code == 201
    assert client.post("/api/meet/meetings", json=payload).status_code == 201
    limited = client.post("/api/meet/meetings", json=payload)
    assert limited.status_code == 429
    client.post("/api/auth/logout")

    signup(client, "boss@example.com", "Boss")
    assert client.post("/api/meet/meetings", json=payload).status_code == 201
