"""Auth, reservation, concurrency, and privacy tests for the live sessions API."""

import os
import sys
import threading
from concurrent.futures import ThreadPoolExecutor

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
    monkeypatch.setenv("APP_ENV", "development")
    import services.auth_service as auth_service
    from services import workspace_store
    import services.meet_service as meet_service

    auth_service._attempts.clear()
    workspace_store._store = None
    workspace_store._store_path = None
    meet_service._store = None
    meet_service._store_path = None
    from main import app

    return TestClient(app)


def signup(client, email, name="Trader", password="password123"):
    response = client.post(
        "/api/auth/signup",
        json={"email": email, "name": name, "password": password},
    )
    assert response.status_code == 201, response.text
    return response


def test_password_is_bcrypt_and_cookie_is_httponly(client):
    response = signup(client, "hash@example.com")
    cookie = response.headers.get("set-cookie", "")
    assert "nt_session=" in cookie
    assert "HttpOnly" in cookie
    assert "Max-Age=" in cookie
    assert "password123" not in response.text

    import services.auth_service as auth_service

    stored = auth_service.get_auth_store().get_by_email("hash@example.com")["password_hash"]
    assert stored.startswith("$2")
    assert "password123" not in stored


def test_legacy_pbkdf2_login_upgrades_hash(client):
    import hashlib
    import secrets
    import services.auth_service as auth_service

    store = auth_service.get_auth_store()
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", b"password123", salt, 310_000)
    legacy = "pbkdf2_sha256$310000${}${}".format(
        auth_service._b64url(salt), auth_service._b64url(digest)
    )
    store.create_user("legacy@example.com", "Legacy", legacy, "member")
    response = client.post(
        "/api/auth/login",
        json={"email": "legacy@example.com", "password": "password123"},
    )
    assert response.status_code == 200
    upgraded = store.get_by_email("legacy@example.com")["password_hash"]
    assert upgraded.startswith("$2")


def test_login_rate_limit(client, monkeypatch):
    monkeypatch.setenv("AUTH_RATE_LIMIT", "3")
    import services.auth_service as auth_service

    auth_service._attempts.clear()
    signup(client, "limit@example.com")
    client.post("/api/auth/logout")
    for _ in range(3):
        response = client.post(
            "/api/auth/login",
            json={"email": "limit@example.com", "password": "wrong-password"},
        )
        assert response.status_code == 401
    blocked = client.post(
        "/api/auth/login",
        json={"email": "limit@example.com", "password": "wrong-password"},
    )
    assert blocked.status_code == 429


def test_password_reset_token_is_single_use_and_not_returned(client):
    import secrets
    import time
    import hashlib
    import services.auth_service as auth_service

    signup(client, "reset@example.com")
    requested = client.post("/api/auth/forgot-password", json={"email": "reset@example.com"})
    assert requested.status_code == 200
    body = requested.json()
    assert body["delivery"] == "pending"
    assert "token" not in body

    store = auth_service.get_auth_store()
    user = store.get_by_email("reset@example.com")
    token = secrets.token_urlsafe(32)
    store.create_password_reset(
        user["id"], hashlib.sha256(token.encode()).hexdigest(), int(time.time()) + 1800
    )
    reset = client.post(
        "/api/auth/reset-password",
        json={"email": "reset@example.com", "token": token, "new_password": "newpassword456"},
    )
    assert reset.status_code == 200
    again = client.post(
        "/api/auth/reset-password",
        json={"email": "reset@example.com", "token": token, "new_password": "anotherpass789"},
    )
    assert again.status_code == 400
    client.post("/api/auth/logout")
    login = client.post(
        "/api/auth/login",
        json={"email": "reset@example.com", "password": "newpassword456"},
    )
    assert login.status_code == 200


def test_reservation_requires_login_and_rejects_duplicates(client):
    assert client.post("/api/sessions/ses-mon/reserve").status_code == 401
    signup(client, "one@example.com", "One")
    first = client.post("/api/sessions/ses-mon/reserve")
    assert first.status_code == 201
    assert "email" not in str(first.json()).lower()
    duplicate = client.post("/api/sessions/ses-mon/reserve")
    assert duplicate.status_code == 409

    mine = client.get("/api/sessions/reservations")
    assert mine.status_code == 200
    assert mine.json()["reservations"][0]["sessionId"] == "ses-mon"
    assert "@" not in str(mine.json())

    cancelled = client.delete("/api/sessions/ses-mon/reserve")
    assert cancelled.status_code == 200
    assert client.get("/api/sessions/reservations").json()["reservations"] == []


def test_completed_session_and_seat_limit(client):
    signup(client, "boss@example.com", "Boss")
    created = client.post(
        "/api/sessions",
        json={"title": "Tiny Room", "day": "Tue", "timeLabel": "10:00 UTC", "seatLimit": 1},
    )
    assert created.status_code == 201, created.text
    session_id = created.json()["session"]["id"]
    client.post("/api/auth/logout")

    signup(client, "a@example.com", "Ann")
    assert client.post(f"/api/sessions/{session_id}/reserve").status_code == 201
    client.post("/api/auth/logout")
    signup(client, "b@example.com", "Ben")
    full = client.post(f"/api/sessions/{session_id}/reserve")
    assert full.status_code == 409

    client.post("/api/auth/logout")
    client.post("/api/auth/login", json={"email": "boss@example.com", "password": "password123"})
    patched = client.patch(f"/api/sessions/{session_id}", json={"status": "COMPLETED"})
    assert patched.status_code == 200
    client.post("/api/auth/logout")
    signup(client, "c@example.com", "Cara")
    done = client.post(f"/api/sessions/{session_id}/reserve")
    assert done.status_code == 409


def test_staff_can_list_reservations_without_emails(client):
    signup(client, "student@example.com", "Student")
    assert client.post("/api/sessions/ses-fri/reserve").status_code == 201
    denied = client.get("/api/sessions/ses-fri/reservations")
    assert denied.status_code == 403
    client.post("/api/auth/logout")

    signup(client, "mentor@example.com", "Mentor")
    listed = client.get("/api/sessions/ses-fri/reservations")
    assert listed.status_code == 200
    payload = listed.json()
    assert payload["reservations"][0]["user"] == "Student"
    assert "email" not in str(payload).lower()
    assert "student@example.com" not in str(payload)


def test_admin_header_shortcut_is_rejected(client):
    response = client.post(
        "/api/sessions",
        json={"title": "Nope"},
        headers={"x-admin-role": "admin"},
    )
    assert response.status_code == 403


def test_admin_api_key_failures_are_limited_and_hide_the_secret(client, monkeypatch):
    monkeypatch.setenv("ADMIN_API_KEY", "correct-admin-key")
    import services.auth_service as auth_service

    auth_service._attempts.clear()
    denied = client.post(
        "/api/sessions",
        json={"title": "Nope"},
        headers={"x-admin-key": "wrong-admin-key"},
    )
    assert denied.status_code == 403
    assert "correct-admin-key" not in denied.text
    assert "wrong-admin-key" not in denied.text

    for _ in range(7):
        again = client.post(
            "/api/sessions",
            json={"title": "Nope"},
            headers={"x-admin-key": "wrong-admin-key"},
        )
        assert again.status_code == 403
    blocked = client.post(
        "/api/sessions",
        json={"title": "Nope"},
        headers={"x-admin-key": "wrong-admin-key"},
    )
    assert blocked.status_code == 429
    assert "correct-admin-key" not in blocked.text
    locked = client.post(
        "/api/sessions",
        json={"title": "Nope"},
        headers={"x-admin-key": "correct-admin-key"},
    )
    assert locked.status_code == 429
    assert "correct-admin-key" not in locked.text


def test_unset_or_short_production_admin_key_is_rejected(client, monkeypatch):
    monkeypatch.delenv("ADMIN_API_KEY", raising=False)
    missing = client.post(
        "/api/sessions",
        json={"title": "Nope"},
        headers={"x-admin-key": "anything-at-all"},
    )
    assert missing.status_code == 403

    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("ADMIN_API_KEY", "short-key")
    short = client.post(
        "/api/sessions",
        json={"title": "Nope"},
        headers={"x-admin-key": "short-key"},
    )
    assert short.status_code == 403
    assert "short-key" not in short.text


def test_concurrent_reservations_respect_seat_limit(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSPACE_DB_PATH", str(tmp_path / "workspace.db"))
    monkeypatch.setenv("MEET_DB_PATH", str(tmp_path / "meet.db"))
    from services.workspace_store import WorkspaceStore

    seed = WorkspaceStore(str(tmp_path / "workspace.db"))
    seed.update_session("ses-sat", {"seatLimit": 3})

    results = []
    lock = threading.Lock()

    def book(index):
        store = WorkspaceStore(str(tmp_path / "workspace.db"))
        try:
            store.reserve_seat("ses-sat", f"usr-{index}", f"User {index}")
            outcome = "ok"
        except ValueError as exc:
            outcome = str(exc)
        with lock:
            results.append(outcome)

    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(book, range(8)))

    assert results.count("ok") == 3
    assert results.count("full") == 5
    assert seed.active_reservation_count("ses-sat") == 3


def test_store_failure_does_not_leak_secrets(client, monkeypatch):
    signup(client, "fail@example.com")
    from services import workspace_store

    def boom(*_args, **_kwargs):
        raise RuntimeError("KV_REST_API_TOKEN=super-secret AUTH_SECRET=hidden")

    monkeypatch.setattr(workspace_store.get_workspace_store(), "reserve_seat", boom)
    response = client.post("/api/sessions/ses-wed/reserve")
    assert response.status_code >= 500
    assert "super-secret" not in response.text
    assert "AUTH_SECRET" not in response.text
    assert "hidden" not in response.text
