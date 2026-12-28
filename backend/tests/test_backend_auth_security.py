"""Security regression tests for Priority 1 backend authorization fixes.

Covers:
- Removal of all trust in client-supplied ``X-Admin-Role`` headers across
  trading, fyers, and zoom routes (both with and without ``ADMIN_API_KEY``).
- Server-side authenticated authorization for broker account & trade routes.
- OAuth ``state`` CSRF validation, expiry, replay prevention, and actor binding.
- Zoom ``join_url`` and ``start_url`` protection + admin-key lockout.
- Charts simulated trade auth, server-owned ``userId``, validation, and isolation.
- Constant-time secret key comparison and production min-length enforcement.
"""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from api.routes.sessions import _admin_key_matches
from api.routes.zoom import get_zoom_service
from main import app
from services.zoom_service import MeetingStore, ZoomService

ADMIN_KEY = "super-secret-admin-key-987654321"
SPOOF = {"x-admin-role": "admin"}


class _FakeFyersClient:
    def __init__(self):
        self.calls: list[str] = []

    def funds(self):
        self.calls.append("funds")
        return {"fund_limit": [{"title": "Total", "equityAmount": 12345}]}

    def positions(self):
        self.calls.append("positions")
        return {"netPositions": []}

    def orderbook(self):
        self.calls.append("orderbook")
        return {"orderBook": []}

    def holdings(self):
        self.calls.append("holdings")
        return {"holdings": []}

    def place_order(self, data):
        self.calls.append(f"place_order:{data['symbol']}")
        return {"s": "ok", "id": "mock-ord-1"}

    def cancel_order(self, data):
        self.calls.append(f"cancel_order:{data['id']}")
        return {"s": "ok"}

    def exit_positions(self, data):
        self.calls.append("exit_positions")
        return {"s": "ok"}


@pytest.fixture()
def env(tmp_path, monkeypatch):
    import integrations.fyers.authentication as fyers_auth
    import integrations.fyers.token_manager as tm_mod
    import services.auth_service as auth_service
    import services.meet_service as meet_service
    import services.workspace_store as workspace_store

    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("MEET_DB_PATH", str(tmp_path / "meet.db"))
    monkeypatch.setenv("WORKSPACE_DB_PATH", str(tmp_path / "workspace.db"))
    monkeypatch.setenv("ZOOM_DB_PATH", str(tmp_path / "zoom.db"))
    monkeypatch.setenv("AUTH_SECRET", "test-secret-for-unit-tests-only")
    monkeypatch.setenv("ADMIN_EMAILS", "admin1@example.com,admin2@example.com")
    monkeypatch.setenv("MENTOR_EMAILS", "mentor@example.com")
    monkeypatch.setenv("ADMIN_API_KEY", ADMIN_KEY)
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("FYERS_APP_ID", "TESTAPP100-100")
    monkeypatch.setenv("FYERS_APP_SECRET", "test-app-secret-value")
    monkeypatch.setenv("FYERS_REDIRECT_URI", "https://example.com/api/fyers/callback")
    monkeypatch.delenv("FYERS_ACCESS_TOKEN", raising=False)

    monkeypatch.setattr(tm_mod, "KEY_FILE", tmp_path / ".test_fyers_key")
    monkeypatch.setattr(tm_mod, "SECRETS_FILE", tmp_path / ".test_fyers_secrets.enc")

    auth_service._attempts.clear()
    auth_service._store = None
    auth_service._store_path = None
    workspace_store._store = None
    workspace_store._store_path = None
    meet_service._store = None
    meet_service._store_path = None
    fyers_auth.clear_oauth_states()
    app.dependency_overrides.pop(get_zoom_service, None)
    yield tmp_path
    app.dependency_overrides.pop(get_zoom_service, None)
    fyers_auth.clear_oauth_states()


def _signup_client(email: str, name: str) -> TestClient:
    c = TestClient(app)
    res = c.post(
        "/api/auth/signup",
        json={"email": email, "name": name, "password": "password123"},
    )
    assert res.status_code == 201, res.text
    return c


# --------------------------------------------------------- trading.py routes
@pytest.mark.parametrize("admin_key_set", [True, False])
def test_trading_routes_reject_unauth_spoofed_member_and_mentor(env, monkeypatch, admin_key_set):
    import api.routes.trading as trading_routes

    if not admin_key_set:
        monkeypatch.delenv("ADMIN_API_KEY", raising=False)
    fake = _FakeFyersClient()
    monkeypatch.setattr(trading_routes, "get_fyers_client", lambda: fake)

    anon = TestClient(app)
    member = _signup_client("member@example.com", "Member User")
    mentor = _signup_client("mentor@example.com", "Mentor User")

    order_body = {"symbol": "NSE:NIFTY50-INDEX", "qty": 1, "side": 1, "type": 2}
    calls = [
        ("GET", "/api/fyers/trade/account", None),
        ("POST", "/api/fyers/trade/order", order_body),
        ("POST", "/api/fyers/trade/cancel", {"id": "ord-1"}),
        ("POST", "/api/fyers/trade/exit", {"id": "pos-1"}),
    ]
    for method, path, body in calls:
        for actor, headers in (
            (anon, {}),
            (anon, SPOOF),
            (member, {}),
            (member, SPOOF),
            (mentor, {}),
            (mentor, SPOOF),
        ):
            res = actor.request(method, path, json=body, headers=headers)
            assert res.status_code == 403, f"{method} {path} unexpectedly returned {res.status_code}"

    # Zero broker actions occurred for unauthorized callers.
    assert fake.calls == []


def test_trading_routes_allow_verified_admin_and_admin_key(env, monkeypatch):
    import api.routes.trading as trading_routes

    fake = _FakeFyersClient()
    monkeypatch.setattr(trading_routes, "get_fyers_client", lambda: fake)

    admin = _signup_client("admin1@example.com", "Admin One")
    res_acct = admin.get("/api/fyers/trade/account")
    assert res_acct.status_code == 200 and res_acct.json()["ok"] is True

    res_ord = admin.post(
        "/api/fyers/trade/order",
        json={"symbol": "NSE:NIFTY50-INDEX", "qty": 1, "side": 1, "type": 2},
    )
    assert res_ord.status_code == 200 and res_ord.json()["ok"] is True

    anon = TestClient(app)
    res_key = anon.get("/api/fyers/trade/account", headers={"x-admin-key": ADMIN_KEY})
    assert res_key.status_code == 200 and res_key.json()["ok"] is True

    # Verify exception sanitization never leaks raw broker error strings.
    class _BrokenFyers:
        def funds(self):
            raise RuntimeError("secret-token-xyz-leak")

    monkeypatch.setattr(trading_routes, "get_fyers_client", lambda: _BrokenFyers())
    res_err = admin.get("/api/fyers/trade/account")
    assert res_err.status_code == 200
    assert res_err.json()["ok"] is False
    assert "secret-token-xyz-leak" not in res_err.text
    assert "RuntimeError" in res_err.json()["error"]


# ----------------------------------------------------------- fyers.py routes
@pytest.mark.parametrize("admin_key_set", [True, False])
def test_fyers_admin_routes_reject_unauth_spoofed_member_and_mentor(env, monkeypatch, admin_key_set):
    import api.routes.fyers as fyers_routes

    if not admin_key_set:
        monkeypatch.delenv("ADMIN_API_KEY", raising=False)
    monkeypatch.setattr(fyers_routes, "exchange_auth_code", lambda code: {"ok": True})
    monkeypatch.setattr(fyers_routes, "verify_fyers_connection", lambda: {"ok": True, "status": "connected"})

    anon = TestClient(app)
    member = _signup_client("member@example.com", "Member User")
    mentor = _signup_client("mentor@example.com", "Mentor User")

    calls = [
        ("POST", "/api/fyers/credentials", {"app_id": "X", "app_secret": "Y", "redirect_uri": "https://example.com/cb"}),
        ("GET", "/api/fyers/auth-url", None),
        ("POST", "/api/fyers/callback", {"auth_code": "code-1", "state": "forged"}),
        ("GET", "/api/fyers/callback?auth_code=code-1&state=forged", None),
        ("POST", "/api/fyers/verify", None),
        ("POST", "/api/fyers/reconnect", None),
        ("POST", "/api/fyers/disconnect", None),
    ]
    for method, path, body in calls:
        for actor, headers in (
            (anon, {}),
            (anon, SPOOF),
            (member, {}),
            (member, SPOOF),
            (mentor, {}),
            (mentor, SPOOF),
        ):
            res = actor.request(method, path, json=body, headers=headers)
            assert res.status_code == 403, f"{method} {path} unexpectedly returned {res.status_code}"


def test_fyers_credentials_rejects_invalid_redirect_uri(env):
    admin = _signup_client("admin1@example.com", "Admin One")
    for bad in ("javascript:alert(1)", "ftp://example.com/cb", "not-a-url"):
        res = admin.post("/api/fyers/credentials", json={"redirect_uri": bad})
        assert res.status_code == 422, f"Expected 422 for {bad}, got {res.status_code}"


def test_fyers_oauth_state_csrf_expiry_replay_and_actor_binding(env, monkeypatch):
    import api.routes.fyers as fyers_routes
    import integrations.fyers.authentication as fyers_auth

    exchanged: list[str] = []
    monkeypatch.setattr(fyers_routes, "exchange_auth_code", lambda code: exchanged.append(code) or {"ok": True})
    monkeypatch.setattr(fyers_routes.fyers_ws_manager, "start_upstream", lambda: None)

    admin1 = _signup_client("admin1@example.com", "Admin One")
    admin2 = _signup_client("admin2@example.com", "Admin Two")
    key_client = TestClient(app)

    # 1. Missing or forged state fails on POST and GET callbacks.
    assert admin1.post("/api/fyers/callback", json={"auth_code": "c1"}).status_code == 400
    assert admin1.post("/api/fyers/callback", json={"auth_code": "c1", "state": "bad"}).status_code == 400
    assert admin1.get("/api/fyers/callback?auth_code=c1").status_code == 400
    assert admin1.get("/api/fyers/callback?auth_code=c1&state=bad").status_code == 400
    assert exchanged == []

    # 2. Admin 1 generates state; Admin 2 and x-admin-key cannot redeem it.
    res_url = admin1.get("/api/fyers/auth-url")
    assert res_url.status_code == 200
    state1 = res_url.json()["state"]
    assert parse_qs(urlparse(res_url.json()["auth_url"]).query)["state"] == [state1]

    assert admin2.post("/api/fyers/callback", json={"auth_code": "c1", "state": state1}).status_code == 400
    assert key_client.post(
        "/api/fyers/callback",
        headers={"x-admin-key": ADMIN_KEY},
        json={"auth_code": "c1", "state": state1},
    ).status_code == 400
    assert exchanged == []

    # 3. Admin 1 redeems valid state once via POST; replay is rejected.
    ok_post = admin1.post("/api/fyers/callback", json={"auth_code": "code-once", "state": state1})
    assert ok_post.status_code == 200 and ok_post.json()["ok"] is True
    assert exchanged == ["code-once"]

    replay = admin1.post("/api/fyers/callback", json={"auth_code": "code-twice", "state": state1})
    assert replay.status_code == 400
    assert exchanged == ["code-once"]

    # 4. Pasted redirect URL carrying ?auth_code=...&state=... works via POST.
    state2 = admin1.get("/api/fyers/auth-url").json()["state"]
    redirect_url = f"https://example.com/api/fyers/callback?auth_code=code-url&state={state2}"
    ok_url = admin1.post("/api/fyers/callback", json={"auth_code": redirect_url})
    assert ok_url.status_code == 200 and ok_url.json()["ok"] is True
    assert exchanged[-1] == "code-url"

    # 5. GET callback accepts valid matching state once, rejects replay.
    state3 = admin1.get("/api/fyers/auth-url").json()["state"]
    ok_get = admin1.get(f"/api/fyers/callback?auth_code=code-get&state={state3}")
    assert ok_get.status_code == 200 and ok_get.json()["ok"] is True
    assert admin1.get(f"/api/fyers/callback?auth_code=code-get2&state={state3}").status_code == 400

    # 6. Expired state is rejected.
    state4 = admin1.get("/api/fyers/auth-url").json()["state"]
    with fyers_auth._OAUTH_STATES_LOCK:
        for entry in fyers_auth._OAUTH_STATES.values():
            entry["expires_at"] = time.time() - 1
    assert admin1.post("/api/fyers/callback", json={"auth_code": "code-exp", "state": state4}).status_code == 400


def test_fyers_exchange_error_does_not_leak_raw_response(env, monkeypatch):
    import integrations.fyers.authentication as fyers_auth

    class _FakeSession:
        def __init__(self, **kwargs):
            pass

        def set_token(self, token):
            pass

        def generate_token(self):
            return {"s": "error", "message": "Invalid code", "secret_field": "must-not-leak"}

    monkeypatch.setattr(fyers_auth.fyersModel, "SessionModel", _FakeSession)
    result = fyers_auth.exchange_auth_code("bad-code")
    assert result["ok"] is False
    assert "raw" not in result
    assert "must-not-leak" not in str(result)


# ------------------------------------------------------------ zoom.py routes
@pytest.mark.parametrize("admin_key_set", [True, False])
def test_zoom_admin_routes_reject_spoofed_header_and_non_admins(env, monkeypatch, admin_key_set):
    if not admin_key_set:
        monkeypatch.delenv("ADMIN_API_KEY", raising=False)
    service = ZoomService(store=MeetingStore(str(env / "zoom_sec.db")), client=None)
    app.dependency_overrides[get_zoom_service] = lambda: service

    admin = _signup_client("admin1@example.com", "Admin One")
    created = admin.post("/api/zoom/meetings", json={"topic": "Secret Desk"})
    assert created.status_code == 201
    mid = created.json()["meeting"]["id"]

    anon = TestClient(app)
    member = _signup_client("member@example.com", "Member User")
    mentor = _signup_client("mentor@example.com", "Mentor User")

    calls = [
        ("POST", "/api/zoom/meetings", {"topic": "Hack"}),
        ("PATCH", f"/api/zoom/meetings/{mid}", {"topic": "Hijack"}),
        ("DELETE", f"/api/zoom/meetings/{mid}", None),
        ("POST", f"/api/zoom/meetings/{mid}/registrants", {"email": "x@example.com"}),
        ("GET", f"/api/zoom/meetings/{mid}/registrants", None),
    ]
    for method, path, body in calls:
        for actor, headers in (
            (anon, {}),
            (anon, SPOOF),
            (member, {}),
            (member, SPOOF),
            (mentor, {}),
            (mentor, SPOOF),
        ):
            res = actor.request(method, path, json=body, headers=headers)
            assert res.status_code == 403, f"{method} {path} unexpectedly returned {res.status_code}"


def test_zoom_single_meeting_and_list_hide_join_and_start_urls(env):
    store = MeetingStore(str(env / "zoom_urls.db"))
    service = ZoomService(store=store, client=None)
    meeting = store.insert_meeting({
        "topic": "VIP Session",
        "join_url": "https://zoom.us/j/123456",
        "start_url": "https://zoom.us/s/123456?zak=secret",
    })
    mid = meeting["id"]
    app.dependency_overrides[get_zoom_service] = lambda: service

    anon = TestClient(app)
    member = _signup_client("member@example.com", "Member User")
    admin = _signup_client("admin1@example.com", "Admin One")

    # Anonymous: no join_url, no start_url on both list and detail.
    m_anon_list = anon.get("/api/zoom/meetings").json()["meetings"][0]
    assert m_anon_list["join_url"] is None and "start_url" not in m_anon_list
    m_anon_one = anon.get(f"/api/zoom/meetings/{mid}").json()["meeting"]
    assert m_anon_one["join_url"] is None and "start_url" not in m_anon_one

    # Signed-in member: sees join_url, never start_url.
    m_member_one = member.get(f"/api/zoom/meetings/{mid}").json()["meeting"]
    assert m_member_one["join_url"] == "https://zoom.us/j/123456"
    assert "start_url" not in m_member_one

    # Admin: sees both join_url and start_url.
    m_admin_one = admin.get(f"/api/zoom/meetings/{mid}").json()["meeting"]
    assert m_admin_one["join_url"] == "https://zoom.us/j/123456"
    assert m_admin_one["start_url"] == "https://zoom.us/s/123456?zak=secret"


# ---------------------------------------------------------- charts.py routes
def test_charts_trades_positions_orders_require_auth_and_isolate_users(env):
    anon = TestClient(app)
    assert anon.get("/api/charts/watchlist").status_code == 200

    trade_payload = {
        "pair": "EUR/USD",
        "direction": "BUY",
        "lotSize": 0.5,
        "entryPrice": 1.085,
        "stopLoss": 1.082,
        "takeProfit": 1.091,
        "riskPercent": 0.5,
        "notes": "Private journal entry",
        "userId": "spoofed-victim-id",
    }

    for actor, headers in ((anon, {}), (anon, SPOOF)):
        assert actor.post("/api/charts/trades", json=trade_payload, headers=headers).status_code == 401
        assert actor.get("/api/charts/trades", headers=headers).status_code == 401
        assert actor.get("/api/charts/positions", headers=headers).status_code == 401
        assert actor.get("/api/charts/orders", headers=headers).status_code == 401

    user_a = _signup_client("alice@example.com", "Alice")
    user_b = _signup_client("bob@example.com", "Bob")
    admin = _signup_client("admin1@example.com", "Admin One")

    alice_id = user_a.get("/api/auth/me").json()["user"]["id"]
    created = user_a.post("/api/charts/trades", json=trade_payload)
    assert created.status_code == 201, created.text
    trade = created.json()["trade"]
    assert trade["userId"] == alice_id
    assert trade["userId"] != "spoofed-victim-id"

    # Validation rejects non-positive / out-of-range values.
    assert user_a.post("/api/charts/trades", json={**trade_payload, "lotSize": 0}).status_code == 422
    assert user_a.post("/api/charts/trades", json={**trade_payload, "entryPrice": -1}).status_code == 422
    assert user_a.post("/api/charts/trades", json={**trade_payload, "riskPercent": 150}).status_code == 422

    # Isolation: Alice sees her trade, Bob cannot, Admin sees all.
    alice_ids = [t["id"] for t in user_a.get("/api/charts/trades").json()["trades"]]
    bob_ids = [t["id"] for t in user_b.get("/api/charts/trades").json()["trades"]]
    admin_ids = [t["id"] for t in admin.get("/api/charts/trades").json()["trades"]]
    assert trade["id"] in alice_ids
    assert trade["id"] not in bob_ids
    assert trade["id"] in admin_ids

    assert user_a.get("/api/charts/positions").status_code == 200
    assert user_a.get("/api/charts/orders").status_code == 200


# -------------------------------------------- constant-time & lockout checks
def test_admin_key_constant_time_prod_length_and_lockout(env, monkeypatch):
    assert _admin_key_matches("exact-secret", "exact-secret") is True
    assert _admin_key_matches("exact-secrex", "exact-secret") is False
    assert _admin_key_matches("short", "exact-secret") is False
    assert _admin_key_matches("", "exact-secret") is False
    assert _admin_key_matches("exact-secret", "") is False

    # Short ADMIN_API_KEY is refused in production.
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("ADMIN_API_KEY", "too-short")
    c = TestClient(app)
    assert c.get("/api/fyers/trade/account", headers={"x-admin-key": "too-short"}).status_code == 403

    # Restore valid key and verify IP lockout blocks even the valid key after 8 failures.
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("ADMIN_API_KEY", ADMIN_KEY)
    for _ in range(8):
        r = c.get(
            "/api/fyers/trade/account",
            headers={"x-admin-key": "wrong-key", "x-forwarded-for": "203.0.113.55"},
        )
        assert r.status_code == 403
    locked = c.get(
        "/api/fyers/trade/account",
        headers={"x-admin-key": ADMIN_KEY, "x-forwarded-for": "203.0.113.55"},
    )
    assert locked.status_code == 429

    # Lockout propagates to Zoom detail/list as 429 as well.
    zoom_locked = c.get(
        "/api/zoom/meetings",
        headers={"x-admin-key": ADMIN_KEY, "x-forwarded-for": "203.0.113.55"},
    )
    assert zoom_locked.status_code == 429
