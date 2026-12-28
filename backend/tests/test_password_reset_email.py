"""Password-reset email dispatch through Resend, with secrets kept out of responses."""

import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("AUTH_SECRET", "test-secret-for-unit-tests-only")
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.delenv("RESEND_API_KEY", raising=False)
    monkeypatch.delenv("EMAIL_FROM", raising=False)
    monkeypatch.delenv("APP_BASE_URL", raising=False)
    import services.auth_service as auth_service

    auth_service._attempts.clear()
    auth_service._store = None
    auth_service._store_path = None
    from main import app

    return TestClient(app)


def signup(client):
    response = client.post(
        "/api/auth/signup",
        json={"email": "reset@example.com", "name": "Reset User", "password": "password123"},
    )
    assert response.status_code == 201, response.text


def test_unconfigured_reset_does_not_return_token(client):
    signup(client)
    response = client.post("/api/auth/forgot-password", json={"email": "reset@example.com"})
    assert response.status_code == 200
    body = response.json()
    assert body["delivery"] == "pending"
    assert "token" not in body
    assert "RESEND" not in response.text
    unknown = client.post("/api/auth/forgot-password", json={"email": "missing@example.com"})
    assert unknown.status_code == 200
    assert unknown.json()["message"] == body["message"]


def test_configured_reset_sends_link_and_hides_secrets(client, monkeypatch):
    signup(client)
    monkeypatch.setenv("RESEND_API_KEY", "re_test_secret_key")
    monkeypatch.setenv("EMAIL_FROM", "noreply@example.com")
    monkeypatch.setenv("APP_BASE_URL", "https://nobodytrader.example")
    captured = {}

    class FakeResponse:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

    def fake_urlopen(request, timeout=10):
        captured["url"] = request.full_url
        captured["auth"] = request.headers.get("Authorization")
        captured["body"] = json.loads(request.data.decode("utf-8"))
        return FakeResponse()

    import urllib.request

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    response = client.post("/api/auth/forgot-password", json={"email": "reset@example.com"})
    assert response.status_code == 200
    body = response.json()
    assert body["delivery"] == "email"
    assert "token" not in body
    assert "re_test_secret_key" not in response.text
    assert captured["url"] == "https://api.resend.com/emails"
    assert captured["auth"] == "Bearer re_test_secret_key"
    text = captured["body"]["text"]
    assert "https://nobodytrader.example/#reset-password?email=reset%40example.com&token=" in text
    from urllib.parse import unquote

    token = unquote(text.split("token=", 1)[1].strip())
    assert token
    assert token not in response.text

    reset = client.post(
        "/api/auth/reset-password",
        json={"email": "reset@example.com", "token": token, "new_password": "newpassword456"},
    )
    assert reset.status_code == 200


def test_email_failure_stays_generic(client, monkeypatch):
    signup(client)
    monkeypatch.setenv("RESEND_API_KEY", "re_test_secret_key")
    monkeypatch.setenv("EMAIL_FROM", "noreply@example.com")
    monkeypatch.setenv("APP_BASE_URL", "https://nobodytrader.example")

    def boom(*_args, **_kwargs):
        raise OSError("resend unavailable re_test_secret_key")

    import urllib.request

    monkeypatch.setattr(urllib.request, "urlopen", boom)
    response = client.post("/api/auth/forgot-password", json={"email": "reset@example.com"})
    assert response.status_code == 200
    assert "re_test_secret_key" not in response.text
    assert "token" not in response.json()
    assert response.json()["message"] == "If that account exists, a reset link has been sent."
