import os
import stat
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from cryptography.fernet import Fernet

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import integrations.fyers.market_data as market_data
import integrations.fyers.token_manager as tm_mod
import integrations.fyers.websocket as fyers_ws_mod


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch, tmp_path):
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    monkeypatch.delenv("FYERS_ENCRYPTION_KEY", raising=False)
    monkeypatch.delenv("FYERS_KEY_FILE", raising=False)
    monkeypatch.delenv("FYERS_SECRETS_FILE", raising=False)
    monkeypatch.delenv("FYERS_STORE_DIR", raising=False)
    monkeypatch.setenv("FYERS_APP_ID", "ENVAPP-100")
    monkeypatch.setenv("FYERS_APP_SECRET", "env-secret-value-never-log")
    monkeypatch.setenv("FYERS_REDIRECT_URI", "https://example.com/api/fyers/callback")
    monkeypatch.delenv("FYERS_ACCESS_TOKEN", raising=False)
    monkeypatch.setattr(tm_mod, "KEY_FILE", tmp_path / "fyers.key")
    monkeypatch.setattr(tm_mod, "SECRETS_FILE", tmp_path / "fyers_secrets.enc")
    tm_mod.token_manager.reset_runtime_state()
    yield
    tm_mod.token_manager.reset_runtime_state()


def test_production_env_only_never_creates_or_reads_files(monkeypatch, tmp_path):
    key_path = tmp_path / "prod.key"
    sec_path = tmp_path / "prod_secrets.enc"
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("FYERS_ACCESS_TOKEN", "prod-token-secret-xyz")
    monkeypatch.setattr(tm_mod, "KEY_FILE", key_path)
    monkeypatch.setattr(tm_mod, "SECRETS_FILE", sec_path)

    tm = tm_mod.TokenManager()
    creds = tm.get_credentials()
    assert creds["app_id"] == "ENVAPP-100"
    assert creds["app_secret"] == "env-secret-value-never-log"
    assert creds["access_token"] == "prod-token-secret-xyz"
    assert not key_path.exists()
    assert not sec_path.exists()

    # In-memory override works for OAuth token updates and disconnect without disk writes.
    tm.save_credentials(access_token="rotated-in-memory-token")
    assert tm.get_credentials()["access_token"] == "rotated-in-memory-token"
    assert not key_path.exists()
    assert not sec_path.exists()

    tm.clear_token()
    assert tm.get_credentials()["access_token"] == ""
    assert tm.get_public_status()["status"] == "disconnected"
    assert not key_path.exists()
    assert not sec_path.exists()


@pytest.mark.parametrize("env_name", ["development", "production"])
def test_rejects_credential_paths_inside_repository(monkeypatch, env_name):
    monkeypatch.setenv("APP_ENV", env_name)
    in_repo_key = tm_mod.REPO_ROOT / "backend" / ".fyers_key"
    in_repo_sec = tm_mod.REPO_ROOT / "backend" / ".fyers_secrets.enc"
    monkeypatch.setattr(tm_mod, "KEY_FILE", in_repo_key)
    monkeypatch.setattr(tm_mod, "SECRETS_FILE", in_repo_sec)

    tm = tm_mod.TokenManager()
    with pytest.raises(RuntimeError, match="outside the repository"):
        tm.save_credentials(app_id="BAD-100", app_secret="should-not-write")

    assert not in_repo_key.exists()
    assert not in_repo_sec.exists()


def test_production_rejects_in_repo_configured_env_paths(monkeypatch):
    in_repo_sec = tm_mod.REPO_ROOT / "backend" / ".should_never_exist.enc"
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("FYERS_ENCRYPTION_KEY", Fernet.generate_key().decode("utf-8"))
    monkeypatch.setenv("FYERS_SECRETS_FILE", str(in_repo_sec))
    monkeypatch.setattr(tm_mod, "SECRETS_FILE", in_repo_sec)

    tm = tm_mod.TokenManager()
    with pytest.raises(RuntimeError, match="outside the repository"):
        tm.get_credentials()
    assert not in_repo_sec.exists()


def test_production_explicit_external_encrypted_persistence(monkeypatch, tmp_path):
    ext_key = Fernet.generate_key().decode("utf-8")
    ext_sec = tmp_path / "external" / "fyers_secrets.enc"
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("FYERS_ENCRYPTION_KEY", ext_key)
    monkeypatch.setenv("FYERS_SECRETS_FILE", str(ext_sec))
    monkeypatch.setattr(tm_mod, "SECRETS_FILE", ext_sec)

    tm = tm_mod.TokenManager()
    tm.save_credentials(access_token="persisted-prod-token")
    assert ext_sec.exists()
    raw_bytes = ext_sec.read_bytes()
    assert b"persisted-prod-token" not in raw_bytes

    tm2 = tm_mod.TokenManager()
    assert tm2.get_credentials()["access_token"] == "persisted-prod-token"

    tm2.clear_token()
    tm3 = tm_mod.TokenManager()
    assert tm3.get_credentials()["access_token"] == ""


def test_production_external_persistence_requires_existing_key_file(monkeypatch, tmp_path):
    missing_key = tmp_path / "missing.key"
    ext_sec = tmp_path / "prod_secrets.enc"
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("FYERS_KEY_FILE", str(missing_key))
    monkeypatch.setenv("FYERS_SECRETS_FILE", str(ext_sec))
    monkeypatch.setattr(tm_mod, "KEY_FILE", missing_key)
    monkeypatch.setattr(tm_mod, "SECRETS_FILE", ext_sec)

    tm = tm_mod.TokenManager()
    with pytest.raises(RuntimeError, match="encryption key is not configured"):
        tm.save_credentials(access_token="nope")
    assert not missing_key.exists()
    assert not ext_sec.exists()


def test_dev_external_roundtrip_and_public_status_masks_secrets(tmp_path, monkeypatch):
    ext_dir = tmp_path / "dev_store"
    ext_key = ext_dir / "fyers.key"
    ext_sec = ext_dir / "fyers_secrets.enc"
    monkeypatch.setattr(tm_mod, "KEY_FILE", ext_key)
    monkeypatch.setattr(tm_mod, "SECRETS_FILE", ext_sec)

    tm = tm_mod.TokenManager()
    tm.save_credentials(
        app_id="DEVAPP999-100",
        app_secret="super-secret-dev-value",
        redirect_uri="http://127.0.0.1:8000/api/fyers/callback",
        access_token="super-secret-access-token",
    )
    assert ext_key.exists()
    assert ext_sec.exists()
    if os.name == "posix":
        assert stat.S_IMODE(ext_key.stat().st_mode) == 0o600
        assert stat.S_IMODE(ext_sec.stat().st_mode) == 0o600

    loaded = tm.get_credentials()
    assert loaded["app_id"] == "DEVAPP999-100"
    assert loaded["app_secret"] == "super-secret-dev-value"
    assert loaded["access_token"] == "super-secret-access-token"

    pub = tm.get_public_status()
    assert "app_secret" not in pub
    assert "access_token" not in pub
    assert "super-secret-dev-value" not in str(pub)
    assert "super-secret-access-token" not in str(pub)
    assert pub["app_id_masked"] == "DEV***-100"

    tm.clear_token()
    assert tm.get_credentials()["access_token"] == ""


def test_corrupt_store_logs_only_exception_class(tmp_path, monkeypatch):
    ext_key = tmp_path / "bad.key"
    ext_sec = tmp_path / "bad.enc"
    ext_key.write_bytes(Fernet.generate_key())
    ext_sec.write_bytes(b"not-valid-fernet-token-secret-xyz")
    monkeypatch.setattr(tm_mod, "KEY_FILE", ext_key)
    monkeypatch.setattr(tm_mod, "SECRETS_FILE", ext_sec)

    tm = tm_mod.TokenManager()
    tm.get_credentials()
    logs = tm.get_public_status()["error_logs"]
    assert logs
    msg = logs[0]["message"]
    assert "InvalidToken" in msg
    assert "not-valid-fernet-token-secret-xyz" not in msg


def test_market_data_sanitizes_exception_and_api_errors(monkeypatch):
    secret = "Bearer SECRET_TOKEN_12345"

    class _ExplodingClient:
        def quotes(self, _payload):
            raise RuntimeError(f"upstream failed with {secret}")

        def history(self, _payload):
            raise ValueError(f"bad history header {secret}")

        def depth(self, _payload):
            raise RuntimeError(f"bad depth {secret}")

        def market_status(self):
            raise RuntimeError(f"bad status {secret}")

    monkeypatch.setattr(market_data, "get_fyers_client", lambda: _ExplodingClient())

    for fn, args in [
        (market_data.fetch_quotes, (["NIFTY"],)),
        (market_data.fetch_historical_candles, ("NIFTY",)),
        (market_data.fetch_market_depth, ("NIFTY",)),
        (market_data.fetch_market_status, ()),
    ]:
        res = fn(*args)
        assert res["ok"] is False
        assert secret not in str(res)

    logs = tm_mod.token_manager.get_public_status()["error_logs"]
    assert len(logs) == 4
    for entry in logs:
        assert secret not in entry["message"]

    # Non-exception API error responses must not echo arbitrary sensitive text into status logs.
    class _ApiErrorClient:
        def quotes(self, _payload):
            return {"s": "error", "code": -99, "message": "rejected Bearer CRED_98765"}

    monkeypatch.setattr(market_data, "get_fyers_client", lambda: _ApiErrorClient())
    market_data.fetch_quotes(["NIFTY"])
    latest = tm_mod.token_manager.get_public_status()["error_logs"][0]["message"]
    assert "CRED_98765" not in latest
    assert "code -99" in latest

    # Messages containing "token" must still be sanitized as expired/invalid.
    class _TokenErrorClient:
        def quotes(self, _payload):
            return {"s": "error", "code": -15, "message": f"rejected {secret}"}

    monkeypatch.setattr(market_data, "get_fyers_client", lambda: _TokenErrorClient())
    market_data.fetch_quotes(["NIFTY"])
    tok_msg = tm_mod.token_manager.get_public_status()["error_logs"][0]["message"]
    assert secret not in tok_msg
    assert tok_msg == "FYERS token expired or invalid."


def test_websocket_error_log_sanitizes_raw_error(monkeypatch):
    secret = "ACCESS_TOKEN_WS_LEAK_999"
    captured: dict = {}

    class _FakeDataSocket:
        def __init__(self, **kwargs):
            captured.update(kwargs)

        def connect(self):
            pass

        def subscribe(self, **_kwargs):
            pass

        def keep_running(self):
            pass

        def close_connection(self):
            pass

    monkeypatch.setattr(fyers_ws_mod, "data_ws", SimpleNamespace(FyersDataSocket=_FakeDataSocket))
    monkeypatch.setattr(
        tm_mod.token_manager,
        "get_credentials",
        lambda: {"app_id": "APP-100", "access_token": "tok"},
    )
    mgr = fyers_ws_mod.FyersWebSocketManager()
    mgr.start_upstream()
    try:
        captured["on_error"](f"auth failed: {secret}")
        latest = tm_mod.token_manager.get_public_status()["error_logs"][0]["message"]
        assert secret not in latest
        assert "FYERS WebSocket error" in latest
    finally:
        mgr.stop_upstream()
