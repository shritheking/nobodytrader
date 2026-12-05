import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from cryptography.fernet import Fernet
from config.settings import settings

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
KEY_FILE = BACKEND_DIR / ".fyers_key"
SECRETS_FILE = BACKEND_DIR / ".fyers_secrets.enc"


def _get_cipher() -> Fernet:
    if not KEY_FILE.exists():
        KEY_FILE.write_bytes(Fernet.generate_key())
    return Fernet(KEY_FILE.read_bytes())


class TokenManager:
    """Encrypted credential & token store for FYERS API v3."""

    def __init__(self) -> None:
        self._error_logs: list[dict[str, str]] = []
        self._status: str = "disconnected"  # connected | disconnected | expired | error
        self._last_verified_at: str | None = None
        self._profile_name: str | None = None

    def _read_store(self) -> dict[str, str]:
        data: dict[str, str] = {
            "app_id": settings.fyers_app_id,
            "app_secret": settings.fyers_app_secret,
            "redirect_uri": settings.fyers_redirect_uri,
            "access_token": settings.fyers_access_token,
        }
        if SECRETS_FILE.exists():
            try:
                cipher = _get_cipher()
                decrypted = cipher.decrypt(SECRETS_FILE.read_bytes()).decode("utf-8")
                stored = json.loads(decrypted)
                for k in ("app_id", "app_secret", "redirect_uri", "access_token"):
                    if stored.get(k):
                        data[k] = stored[k]
            except Exception as exc:
                self.log_error(f"Failed to decrypt stored credentials: {type(exc).__name__}")
        return data

    def _write_store(self, data: dict[str, str]) -> None:
        cipher = _get_cipher()
        payload = json.dumps(data).encode("utf-8")
        SECRETS_FILE.write_bytes(cipher.encrypt(payload))

    def get_credentials(self) -> dict[str, str]:
        return self._read_store()

    def save_credentials(
        self,
        app_id: str | None = None,
        app_secret: str | None = None,
        redirect_uri: str | None = None,
        access_token: str | None = None,
    ) -> None:
        current = self._read_store()
        if app_id is not None and app_id.strip():
            current["app_id"] = app_id.strip()
        if app_secret is not None and app_secret.strip():
            current["app_secret"] = app_secret.strip()
        if redirect_uri is not None and redirect_uri.strip():
            current["redirect_uri"] = redirect_uri.strip()
        if access_token is not None:
            current["access_token"] = access_token.strip()
        self._write_store(current)

    def clear_token(self) -> None:
        current = self._read_store()
        current["access_token"] = ""
        self._write_store(current)
        self._status = "disconnected"
        self._profile_name = None

    def set_status(self, status: str, profile_name: str | None = None) -> None:
        self._status = status
        if status == "connected":
            self._last_verified_at = datetime.now(timezone.utc).isoformat()
        if profile_name is not None:
            self._profile_name = profile_name

    def log_error(self, message: str) -> None:
        self._error_logs.insert(
            0,
            {
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "message": message,
            },
        )
        self._error_logs = self._error_logs[:25]

    @staticmethod
    def _mask(value: str) -> str:
        if not value:
            return ""
        if len(value) <= 6:
            return "*" * len(value)
        return f"{value[:3]}***{value[-4:]}"

    def get_public_status(self) -> dict[str, Any]:
        creds = self._read_store()
        has_app_id = bool(creds.get("app_id"))
        has_secret = bool(creds.get("app_secret"))
        has_redirect = bool(creds.get("redirect_uri"))
        has_token = bool(creds.get("access_token"))

        effective_status = self._status
        if not (has_app_id and has_secret and has_redirect):
            effective_status = "disconnected"
        elif not has_token and effective_status == "connected":
            effective_status = "disconnected"

        return {
            "provider": "FYERS API v3",
            "configured": has_app_id and has_secret and has_redirect,
            "has_access_token": has_token,
            "status": effective_status,
            "app_id_masked": self._mask(creds.get("app_id", "")),
            "app_secret_set": has_secret,
            "redirect_uri": creds.get("redirect_uri", ""),
            "profile_name": self._profile_name,
            "last_verified_at": self._last_verified_at,
            "error_logs": self._error_logs,
        }


token_manager = TokenManager()
