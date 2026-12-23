"""Meeting-code privacy, signaling authorization, cookie auth, and logout flags."""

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
    assert "token" not in response.json()
    return response


def session_code(session_id="ses-mon"):
    from services.workspace_store import get_workspace_store

    return get_workspace_store().get_session(session_id)["meetCode"]


def test_public_session_and_meeting_lists_hide_codes(client):
    listed = client.get("/api/sessions").json()
    assert listed["sessions"]
    assert all("meetCode" not in row for row in listed["sessions"])
    detail = client.get("/api/sessions/ses-mon").json()["session"]
    assert "meetCode" not in detail
    meetings = client.get("/api/meet/meetings").json()["meetings"]
    assert all("code" not in row and "joinPath" not in row for row in meetings)


def test_unauthenticated_join_is_rejected(client):
    code = session_code()
    assert client.get(f"/api/meet/meetings/{code}").status_code == 401
    try:
        with client.websocket_connect(f"/ws/meet/{code}?name=Guest"):
            raise AssertionError("unauthenticated join should fail")
    except Exception:
        pass


def test_student_without_reservation_cannot_join(client):
    signup(client, "student@example.com", "Student")
    code = session_code()
    assert "meetCode" not in client.get("/api/sessions/ses-mon").json()["session"]
    assert client.get(f"/api/meet/meetings/{code}").status_code == 403
    try:
        with client.websocket_connect(f"/ws/meet/{code}?name=Student"):
            raise AssertionError("student without reservation should fail")
    except Exception:
        pass


def test_reserved_student_can_see_code_and_join(client):
    signup(client, "seat@example.com", "Seat Holder")
    assert client.post("/api/sessions/ses-mon/reserve").status_code == 201
    code = session_code()
    listed = client.get("/api/sessions").json()["sessions"]
    monday = next(row for row in listed if row["id"] == "ses-mon")
    assert monday["meetCode"] == code
    assert client.get("/api/sessions/ses-wed").json()["session"].get("meetCode") in (None,)
    mine = client.get("/api/sessions/reservations").json()["reservations"]
    assert mine[0]["meetCode"] == code
    assert client.get(f"/api/meet/meetings/{code}").status_code == 200
    with client.websocket_connect(f"/ws/meet/{code}?name=Seat") as ws:
        welcome = ws.receive_json()
        assert welcome["type"] == "welcome"


def test_mentor_and_admin_can_see_codes_and_join(client):
    code = session_code()
    signup(client, "mentor@example.com", "Mentor")
    assert client.get("/api/sessions/ses-mon").json()["session"]["meetCode"] == code
    assert client.get(f"/api/meet/meetings/{code}").status_code == 200
    with client.websocket_connect(f"/ws/meet/{code}?name=Mentor") as ws:
        assert ws.receive_json()["role"] == "host"
    client.post("/api/auth/logout")

    signup(client, "boss@example.com", "Boss")
    assert client.get("/api/sessions/ses-mon").json()["session"]["meetCode"] == code
    with client.websocket_connect(f"/ws/meet/{code}?name=Boss") as ws:
        assert ws.receive_json()["type"] == "welcome"


def test_cookie_auth_logout_and_https_clear(client):
    signup_response = signup(client, "cookie@example.com", "Cookie User")
    assert "token" not in signup_response.json()
    cookie = signup_response.headers.get("set-cookie", "")
    assert "nt_session=" in cookie and "HttpOnly" in cookie
    assert client.get("/api/auth/me").status_code == 200

    client.post("/api/auth/logout")
    assert client.get("/api/auth/me").status_code == 401

    login = client.post(
        "/api/auth/login",
        json={"email": "cookie@example.com", "password": "password123"},
    )
    assert login.status_code == 200
    assert "token" not in login.json()
    old = client.cookies.get("nt_session")
    logout = client.post("/api/auth/logout", headers={"x-forwarded-proto": "https"})
    cleared = logout.headers.get("set-cookie", "")
    assert "nt_session=" in cleared
    assert "Max-Age=0" in cleared
    assert "HttpOnly" in cleared
    assert "SameSite=Lax" in cleared or "samesite=lax" in cleared.lower()
    assert "Path=/" in cleared
    assert "Secure" in cleared
    client.cookies.clear()
    assert client.get("/api/auth/me", headers={"Cookie": f"nt_session={old}"}).status_code == 401
