"""Phase 5 FastAPI cookie-only auth responses."""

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

    auth_service._attempts.clear()
    auth_service._store = None
    auth_service._store_path = None
    workspace_store._store = None
    workspace_store._store_path = None
    meet_service._store = None
    meet_service._store_path = None
    from main import app

    return TestClient(app)


def test_signup_and_login_json_omit_token_but_cookie_authenticates(client):
    signup = client.post(
        "/api/auth/signup",
        json={"email": "phase5@example.com", "name": "Phase Five", "password": "password123"},
    )
    assert signup.status_code == 201, signup.text
    assert "token" not in signup.json()
    assert client.cookies.get("nt_session")
    me = client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["user"]["email"] == "phase5@example.com"

    client.post("/api/auth/logout")
    assert client.get("/api/auth/me").status_code == 401

    login = client.post(
        "/api/auth/login",
        json={"email": "phase5@example.com", "password": "password123"},
    )
    assert login.status_code == 200, login.text
    assert "token" not in login.json()
    assert client.cookies.get("nt_session")
    assert client.get("/api/auth/me").status_code == 200
