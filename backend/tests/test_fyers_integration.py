import sys
from pathlib import Path
import pytest
from fastapi.testclient import TestClient

# Ensure backend directory is importable
BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from main import app
from services.candle_service import normalize_candles

ADMIN_KEY = "test-fyers-admin-key-123456"


@pytest.fixture(autouse=True)
def _isolated_fyers(monkeypatch, tmp_path):
    import integrations.fyers.authentication as fyers_auth
    import integrations.fyers.token_manager as tm_mod
    import services.auth_service as auth_service

    monkeypatch.setattr(tm_mod, "KEY_FILE", tmp_path / ".test_key")
    monkeypatch.setattr(tm_mod, "SECRETS_FILE", tmp_path / ".test_secrets.enc")
    monkeypatch.setenv("ADMIN_API_KEY", ADMIN_KEY)
    monkeypatch.setenv("AUTH_SECRET", "test-secret-for-unit-tests-only")
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("FYERS_APP_ID", "TESTAPP100-100")
    monkeypatch.setenv("FYERS_APP_SECRET", "test-app-secret-value")
    monkeypatch.setenv("FYERS_REDIRECT_URI", "https://example.com/api/fyers/callback")
    monkeypatch.delenv("FYERS_ACCESS_TOKEN", raising=False)
    fyers_auth.clear_oauth_states()
    auth_service._attempts.clear()
    auth_service._store = None
    auth_service._store_path = None
    yield
    fyers_auth.clear_oauth_states()


client = TestClient(app)


def test_health_endpoint():
    res = client.get("/health")
    assert res.status_code == 200
    data = res.json()
    assert data["ok"] is True
    assert data["service"] == "mr-nobody-trader-fyers-api"


def test_fyers_status_masks_secrets():
    res = client.get("/api/fyers/status")
    assert res.status_code == 200
    data = res.json()
    assert data["provider"] == "FYERS API v3"
    assert "app_secret" not in data
    assert "access_token" not in data
    assert "app_id_masked" in data
    assert data["status"] in {"connected", "disconnected", "expired", "error"}


def test_fyers_credentials_requires_admin_header():
    res = client.post(
        "/api/fyers/credentials",
        json={"app_id": "TEST-100", "app_secret": "SECRET", "redirect_uri": "https://example.com"},
    )
    assert res.status_code == 403

    spoofed = client.post(
        "/api/fyers/credentials",
        headers={"x-admin-role": "admin"},
        json={"app_id": "TEST-100", "app_secret": "SECRET", "redirect_uri": "https://example.com"},
    )
    assert spoofed.status_code == 403


def test_fyers_auth_url_requires_admin_and_returns_url():
    res_unauth = client.get("/api/fyers/auth-url")
    assert res_unauth.status_code == 403

    res_spoof = client.get("/api/fyers/auth-url", headers={"x-admin-role": "admin"})
    assert res_spoof.status_code == 403

    res = client.get("/api/fyers/auth-url", headers={"x-admin-key": ADMIN_KEY})
    assert res.status_code == 200
    data = res.json()
    assert data["ok"] is True
    assert "api-t1.fyers.in/api/v3/generate-authcode" in data["auth_url"]
    assert data["state"] and f"state={data['state']}" in data["auth_url"]


def test_market_symbols_list():
    res = client.get("/api/market/symbols")
    assert res.status_code == 200
    data = res.json()
    assert data["ok"] is True
    assert data["provider"] == "FYERS API v3"
    symbols = {item["symbol"]: item["fyers_symbol"] for item in data["symbols"]}
    assert symbols["NIFTY 50"] == "NSE:NIFTY50-INDEX"
    assert symbols["BANKNIFTY"] == "NSE:NIFTYBANK-INDEX"
    assert symbols["RELIANCE"] == "NSE:RELIANCE-EQ"


def test_market_quotes_and_candles_when_disconnected():
    # When no FYERS_ACCESS_TOKEN is active, endpoints should return honest disconnected response (503 or ok=False)
    res_q = client.get("/api/market/quotes?symbols=NIFTY%2050")
    assert res_q.status_code in (200, 503)
    if res_q.status_code == 503:
        assert "not connected" in res_q.json()["detail"].lower()

    res_c = client.get("/api/market/candles?symbol=NIFTY%2050&timeframe=15m")
    assert res_c.status_code in (200, 503)


def test_normalize_candles_deduplicates_and_sorts():
    raw = [
        {"time": 1700000300, "open": 102.0, "high": 105.0, "low": 101.0, "close": 104.0, "volume": 500},
        {"time": 1700000000, "open": 100.0, "high": 103.0, "low": 99.0, "close": 102.0, "volume": 300},
        {"time": 1700000300, "open": 102.0, "high": 106.0, "low": 101.0, "close": 105.0, "volume": 650},
    ]
    normalized = normalize_candles(raw)
    assert len(normalized) == 2
    assert normalized[0]["time"] == 1700000000
    assert normalized[1]["time"] == 1700000300
    assert normalized[1]["close"] == 105.0
    assert normalized[1]["volume"] == 650.0


def test_websocket_market_data_subscribe():
    with client.websocket_connect("/ws/market-data") as ws:
        ws.send_json({"action": "subscribe", "symbols": ["NIFTY 50", "BANKNIFTY"]})
        ack = ws.receive_json()
        assert ack["type"] == "subscribed"
        assert "NIFTY 50" in ack["symbols"]
        assert "BANKNIFTY" in ack["symbols"]
        assert ack["connected_clients"] >= 1
