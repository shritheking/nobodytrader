"""Auth backend tests: signup/login/me/logout, duplicates, tamper, admin."""

import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("AUTH_SECRET", "test-secret-for-unit-tests-only")
    monkeypatch.setenv("ADMIN_EMAILS", "boss@example.com")
    monkeypatch.setenv("APP_ENV", "development")
    # Fresh store per test (service caches by path; tmp path is unique).
    import services.auth_service as auth_service

    auth_service._attempts.clear()
    from main import app

    return TestClient(app)


def signup(client, email="trader@example.com", name="Test Trader", password="password123"):
    return client.post(
        "/api/auth/signup",
        json={"email": email, "name": name, "password": password},
    )


def test_signup_login_me_logout(client):
    r = signup(client)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["ok"] and body["user"]["email"] == "trader@example.com"
    assert body["user"]["role"] == "member"
    assert "password" not in str(body).lower().replace("password123", "")
    assert client.cookies.get("nt_session")

    r = client.get("/api/auth/me")
    assert r.status_code == 200 and r.json()["user"]["name"] == "Test Trader"

    r = client.post("/api/auth/logout")
    assert r.status_code == 200
    assert client.get("/api/auth/me").status_code == 401

    r = client.post(
        "/api/auth/login",
        json={"email": "trader@example.com", "password": "password123"},
    )
    assert r.status_code == 200
    assert "token" not in r.json()
    assert client.cookies.get("nt_session")
    r = client.get("/api/auth/me")
    assert r.status_code == 200


def test_duplicate_email_and_wrong_password(client):
    assert signup(client).status_code == 201
    r = signup(client)
    assert r.status_code == 409 and r.json()["error"] == "email_exists"
    r = client.post(
        "/api/auth/login",
        json={"email": "trader@example.com", "password": "wrong-password"},
    )
    assert r.status_code == 401
    # Unknown email gets the same generic error.
    r2 = client.post(
        "/api/auth/login",
        json={"email": "nobody@example.com", "password": "wrong-password"},
    )
    assert r2.status_code == 401 and r2.json()["message"] == r.json()["message"]


def test_validation(client):
    r = signup(client, email="not-an-email")
    assert r.status_code == 422
    r = signup(client, password="short")
    assert r.status_code == 422


def test_admin_allowlist_promotion(client):
    r = signup(client, email="boss@example.com", name="Boss")
    assert r.status_code == 201 and r.json()["user"]["role"] == "admin"
    r = signup(client, email="member@example.com", name="Member")
    assert r.json()["user"]["role"] == "member"


def test_token_tamper_and_expiry(client, monkeypatch):
    signup(client)
    token = client.cookies.get("nt_session")
    assert token
    client.cookies.clear()
    tampered = token[:-2] + ("aa" if not token.endswith("aa") else "bb")
    r = client.get("/api/auth/me", headers={"Authorization": f"Bearer {tampered}"})
    assert r.status_code == 401

    # Expired token: issue one, then move its session expiry into the past.
    import services.auth_service as auth_service

    store = auth_service.get_auth_store()
    user = store.get_by_email("trader@example.com")
    expired_token, _ = auth_service.issue_token(store, user)
    import base64
    import json

    body = expired_token.split(".")[1]
    payload = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    with store._lock, store._conn:
        store._conn.execute(
            "UPDATE sessions SET expires_at = ? WHERE jti = ?",
            (int(time.time()) - 10, payload["jti"]),
        )
    r = client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {expired_token}"}
    )
    assert r.status_code == 401


def test_change_password_revokes_old_token(client):
    signup(client)
    token = client.cookies.get("nt_session")
    r = client.post(
        "/api/auth/change-password",
        json={"current_password": "password123", "new_password": "newpassword456"},
    )
    assert r.status_code == 200
    assert "token" not in r.json()
    client.cookies.clear()
    r = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 401
    r = client.post(
        "/api/auth/login",
        json={"email": "trader@example.com", "password": "newpassword456"},
    )
    assert r.status_code == 200


def test_production_without_secret_refuses_tokens(tmp_path, monkeypatch):
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth2.db"))
    monkeypatch.delenv("AUTH_SECRET", raising=False)
    monkeypatch.setenv("APP_ENV", "production")
    from main import app

    prod_client = TestClient(app)
    r = prod_client.get("/api/auth/status")
    assert r.json()["configured"] is False
    r = signup(prod_client, email="prod@example.com")
    assert r.status_code == 503 and r.json()["error"] == "not_configured"
