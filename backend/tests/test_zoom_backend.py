import hashlib
import hmac
import json
import sys
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from api.routes.zoom import get_zoom_service  # noqa: E402
from integrations.zoom.client import ZoomClient  # noqa: E402
from main import app  # noqa: E402
from services.zoom_service import (  # noqa: E402
    MeetingStore,
    ZoomService,
    verify_webhook_signature,
)

ADMIN = {"x-admin-key": "test-admin-key"}


@pytest.fixture(autouse=True)
def _env(monkeypatch, tmp_path):
    monkeypatch.setenv("ADMIN_API_KEY", "test-admin-key")
    monkeypatch.setenv("ZOOM_DB_PATH", str(tmp_path / "zoom.db"))
    for name in ("ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET",
                 "ZOOM_WEBHOOK_SECRET_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    app.dependency_overrides.pop(get_zoom_service, None)
    yield
    app.dependency_overrides.pop(get_zoom_service, None)


def _zoom_transport(seen):
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, str(request.url),
                     request.headers.get("authorization", "")))
        if request.url.host == "zoom.us":
            assert "grant_type=account_credentials" in str(request.url)
            assert request.headers["authorization"].startswith("Basic ")
            return httpx.Response(200, json={"access_token": "tok-123",
                                             "expires_in": 3600})
        assert request.headers["authorization"] == "Bearer tok-123"
        path = request.url.path
        if request.method == "POST" and path.endswith("/users/me/meetings"):
            body = json.loads(request.content)
            assert body["topic"] == "London Killzone"
            assert body["timezone"] == "Asia/Kolkata"
            return httpx.Response(201, json={
                "id": 987654321, "join_url": "https://zoom.us/j/987654321",
                "start_url": "https://zoom.us/s/987654321?zak=host-only",
            })
        if request.method == "PATCH":
            return httpx.Response(204)
        if request.method == "DELETE":
            return httpx.Response(204)
        if request.method == "POST" and path.endswith("/registrants"):
            return httpx.Response(201, json={
                "registrant_id": "reg-1", "join_url": "https://zoom.us/j/987654321",
            })
        return httpx.Response(404, json={"message": "not found"})

    return httpx.MockTransport(handler)


def _configured_service(tmp_path, seen):
    client = ZoomClient("acct", "cid", "csecret", transport=_zoom_transport(seen))
    return ZoomService(store=MeetingStore(str(tmp_path / "zoom2.db")), client=client)


def test_not_configured_create_stores_local_explicitly(tmp_path):
    with TestClient(app) as client:
        res = client.post("/api/zoom/meetings", headers=ADMIN, json={
            "topic": "NY Open", "start_time": "2026-12-18T18:00:00+05:30",
            "duration": 90,
        })
        assert res.status_code == 201
        meeting = res.json()["meeting"]
        assert meeting["sync_status"] == "not_configured"
        assert meeting["join_url"] is None and meeting["zoom_meeting_id"] is None
        assert meeting["timezone"] == "Asia/Kolkata"

        status = client.get("/api/zoom/status").json()
        assert status["configured"] is False
        assert status["sync_status"] == "not_configured"


def test_admin_key_required_when_configured():
    with TestClient(app) as client:
        assert client.post("/api/zoom/meetings",
                           json={"topic": "X"}).status_code == 403
        # Legacy role header alone is not enough once ADMIN_API_KEY is set.
        assert client.post("/api/zoom/meetings", headers={"x-admin-role": "admin"},
                           json={"topic": "X"}).status_code == 403
        assert client.post("/api/zoom/meetings", headers={"x-admin-key": "wrong"},
                           json={"topic": "X"}).status_code == 403


def test_configured_create_update_cancel_registrant_and_no_start_url_leak(tmp_path):
    seen = []
    service = _configured_service(tmp_path, seen)
    app.dependency_overrides[get_zoom_service] = lambda: service
    with TestClient(app) as client:
        res = client.post("/api/zoom/meetings", headers=ADMIN, json={
            "topic": "London Killzone",
            "start_time": "2026-12-18T13:30:00+05:30", "duration": 60,
        })
        assert res.status_code == 201, res.text
        meeting = res.json()["meeting"]
        assert meeting["sync_status"] == "synced"
        assert meeting["zoom_meeting_id"] == "987654321"
        assert meeting["join_url"] == "https://zoom.us/j/987654321"
        assert "host-only" in meeting["start_url"]  # admin create response only
        mid = meeting["id"]

        listed = client.get("/api/zoom/meetings").json()["meetings"]
        assert listed and "start_url" not in listed[0]
        public = client.get(f"/api/zoom/meetings/{mid}").json()["meeting"]
        assert "start_url" not in public
        admin_view = client.get(f"/api/zoom/meetings/{mid}",
                                headers=ADMIN).json()["meeting"]
        assert "start_url" in admin_view

        upd = client.patch(f"/api/zoom/meetings/{mid}", headers=ADMIN,
                           json={"topic": "London Killzone — updated"})
        assert upd.status_code == 200
        assert upd.json()["meeting"]["topic"].endswith("updated")

        reg = client.post(f"/api/zoom/meetings/{mid}/registrants", headers=ADMIN,
                          json={"email": "student@example.com", "first_name": "Stu"})
        assert reg.status_code == 201
        regs = client.get(f"/api/zoom/meetings/{mid}/registrants",
                          headers=ADMIN).json()["registrants"]
        assert regs[0]["email"] == "student@example.com"

        cancelled = client.delete(f"/api/zoom/meetings/{mid}", headers=ADMIN)
        assert cancelled.status_code == 200
        assert cancelled.json()["meeting"]["status"] == "cancelled"

    # OAuth token was fetched once and cached across calls.
    token_calls = [s for s in seen if "zoom.us/oauth" in s[1]]
    assert len(token_calls) == 1


def test_registrant_not_configured_returns_503():
    with TestClient(app) as client:
        created = client.post("/api/zoom/meetings", headers=ADMIN,
                              json={"topic": "Local only"}).json()["meeting"]
        res = client.post(f"/api/zoom/meetings/{created['id']}/registrants",
                          headers=ADMIN, json={"email": "a@example.com"})
        assert res.status_code == 503


def test_webhook_validation_signature_and_status_update(tmp_path, monkeypatch):
    monkeypatch.setenv("ZOOM_WEBHOOK_SECRET_TOKEN", "whsec-test")
    seen = []
    service = _configured_service(tmp_path, seen)
    app.dependency_overrides[get_zoom_service] = lambda: service
    with TestClient(app) as client:
        created = client.post("/api/zoom/meetings", headers=ADMIN, json={
            "topic": "London Killzone",
            "start_time": "2026-12-18T13:30:00+05:30",
        }).json()["meeting"]

        validation = client.post("/api/zoom/webhook", json={
            "event": "endpoint.url_validation",
            "payload": {"plainToken": "plain-abc"},
        })
        assert validation.status_code == 200
        expected = hmac.new(b"whsec-test", b"plain-abc", hashlib.sha256).hexdigest()
        assert validation.json() == {"plainToken": "plain-abc",
                                     "encryptedToken": expected}

        body = json.dumps({
            "event": "meeting.started",
            "payload": {"object": {"id": 987654321}},
        }).encode()
        ts = "1700000000"
        sig = "v0=" + hmac.new(
            b"whsec-test", f"v0:{ts}:".encode() + body, hashlib.sha256
        ).hexdigest()
        ok = client.post("/api/zoom/webhook", content=body, headers={
            "content-type": "application/json",
            "x-zm-signature": sig, "x-zm-request-timestamp": ts,
        })
        assert ok.status_code == 200 and ok.json()["status"] == "live"

        bad = client.post("/api/zoom/webhook", content=body, headers={
            "content-type": "application/json",
            "x-zm-signature": "v0=deadbeef", "x-zm-request-timestamp": ts,
        })
        assert bad.status_code == 401

        fetched = client.get(f"/api/zoom/meetings/{created['id']}").json()["meeting"]
        assert fetched["status"] == "live"


def test_webhook_unconfigured_returns_503():
    with TestClient(app) as client:
        res = client.post("/api/zoom/webhook", json={"event": "meeting.started"})
        assert res.status_code == 503


def test_verify_webhook_signature_unit():
    body = b'{"event":"meeting.ended"}'
    sig = "v0=" + hmac.new(b"s", b"v0:123:" + body, hashlib.sha256).hexdigest()
    assert verify_webhook_signature("s", "123", body, sig) is True
    assert verify_webhook_signature("s", "124", body, sig) is False
    assert verify_webhook_signature("", "123", body, sig) is False
