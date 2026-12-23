"""Priority 3 backend regression checks: CORS, /health, login/admin workflow, hygiene."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from main import app


@pytest.fixture()
def env(tmp_path, monkeypatch):
    import integrations.fyers.authentication as fyers_auth
    import integrations.fyers.token_manager as tm_mod
    import services.auth_service as auth_service

    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("AUTH_SECRET", "priority3-unit-test-secret")
    monkeypatch.setenv("ADMIN_EMAILS", "owner@example.com")
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("FYERS_APP_ID", "TEST-100")
    monkeypatch.setenv("FYERS_APP_SECRET", "test-secret")
    monkeypatch.setenv("FYERS_REDIRECT_URI", "https://example.com/callback")
    monkeypatch.setattr(tm_mod, "KEY_FILE", tmp_path / ".test_key")
    monkeypatch.setattr(tm_mod, "SECRETS_FILE", tmp_path / ".test_secrets.enc")
    auth_service._attempts.clear()
    auth_service._store = None
    auth_service._store_path = None
    fyers_auth.clear_oauth_states()
    yield
    fyers_auth.clear_oauth_states()


def test_health_does_not_expose_allowed_origins():
    c = TestClient(app)
    res = c.get("/health")
    assert res.status_code == 200
    assert "allowed_origins" not in res.json()


def test_cors_blocks_untrusted_origin_and_wildcard_methods_headers():
    c = TestClient(app)
    bad = c.options(
        "/api/auth/login",
        headers={"Origin": "https://evil.example.com", "Access-Control-Request-Method": "POST"},
    )
    assert "access-control-allow-origin" not in bad.headers

    good = c.options(
        "/api/auth/login",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Content-Type, X-Admin-Key",
        },
    )
    assert good.headers.get("access-control-allow-origin") == "http://localhost:5173"
    assert good.headers.get("access-control-allow-origin") != "*"
    assert "x-admin-role" not in good.headers.get("access-control-allow-headers", "").lower()


def test_real_login_and_admin_workflow_without_legacy_header(env):
    c = TestClient(app)
    # Signup as ordinary user -> denied admin endpoints even with spoofed header.
    assert c.post(
        "/api/auth/signup",
        json={"email": "user@example.com", "name": "Regular", "password": "password123"},
    ).status_code == 201
    assert c.get("/api/fyers/auth-url", headers={"x-admin-role": "admin"}).status_code == 403
    assert c.get("/api/fyers/trade/account", headers={"x-admin-role": "admin"}).status_code == 403
    c.post("/api/auth/logout")

    # Signup + login as configured admin -> succeeds using HttpOnly cookie only.
    assert c.post(
        "/api/auth/signup",
        json={"email": "owner@example.com", "name": "Owner", "password": "password123"},
    ).status_code == 201
    c.post("/api/auth/logout")
    login = c.post(
        "/api/auth/login",
        json={"email": "owner@example.com", "password": "password123"},
    )
    assert login.status_code == 200 and login.json()["user"]["role"] == "admin"
    assert c.get("/api/fyers/auth-url").status_code == 200
    assert c.get("/api/fyers/trade/account").status_code == 200


def test_gitignore_excludes_pytest_cache():
    gitignore = (REPO_ROOT / ".gitignore").read_text(encoding="utf-8")
    assert ".pytest_cache/" in gitignore
