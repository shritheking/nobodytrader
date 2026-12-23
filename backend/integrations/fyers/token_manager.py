import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from cryptography.fernet import Fernet
from config.settings import settings

REPO_ROOT = Path(__file__).resolve().parent.parent.parent.parent
DEFAULT_STORE_DIR = Path(
    os.getenv("FYERS_STORE_DIR", str(Path.home() / ".nobodytrader"))
)
KEY_FILE = Path(
    os.getenv("FYERS_KEY_FILE", str(DEFAULT_STORE_DIR / "fyers.key"))
)
SECRETS_FILE = Path(
    os.getenv("FYERS_SECRETS_FILE", str(DEFAULT_STORE_DIR / "fyers_secrets.enc"))
)

_CREDENTIAL_KEYS = ("app_id", "app_secret", "redirect_uri", "access_token")


def _is_production() -> bool:
    return settings.app_env in {"production", "prod"}


def _env_encryption_key() -> str:
    return os.getenv("FYERS_ENCRYPTION_KEY", "").strip()


def _assert_outside_repo(path: Path) -> Path:
    resolved = path.resolve()
    repo_root = REPO_ROOT.resolve()
    if resolved.is_relative_to(repo_root):
        raise RuntimeError(
            "FYERS credential files must be stored outside the repository directory."
        )
    return resolved


def _file_persistence_enabled() -> bool:
    if _is_production():
        has_secrets_file = bool(os.getenv("FYERS_SECRETS_FILE", "").strip())
        has_key_source = bool(
            _env_encryption_key() or os.getenv("FYERS_KEY_FILE", "").strip()
        )
        return has_secrets_file and has_key_source
    return True


def _chmod_safe(path: Path, mode: int) -> None:
    try:
        os.chmod(path, mode)
    except OSError:
        pass


def _ensure_parent_dir(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    _chmod_safe(path.parent, 0o700)


def _get_cipher(*, create_key: bool = False) -> Fernet:
    env_key = _env_encryption_key()
    if env_key:
        return Fernet(env_key.encode("utf-8"))

    key_path = _assert_outside_repo(Path(KEY_FILE))
    if not key_path.exists():
        if not create_key or _is_production():
            raise RuntimeError("FYERS encryption key is not configured.")
        _ensure_parent_dir(key_path)
        key_path.write_bytes(Fernet.generate_key())
        _chmod_safe(key_path, 0o600)
    return Fernet(key_path.read_bytes().strip())


class TokenManager:
    """Credential & token store for FYERS API v3.

    In production, credentials come exclusively from environment variables unless
    external encrypted storage outside the repository root is explicitly configured.
    """

    def __init__(self) -> None:
        self._error_logs: list[dict[str, str]] = []
        self._status: str = "disconnected"  # connected | disconnected | expired | error
        self._last_verified_at: str | None = None
        self._profile_name: str | None = None
        self._runtime_overrides: dict[str, str] = {}

    def reset_runtime_state(self) -> None:
        """Reset in-memory overrides and status (used by tests)."""
        self._runtime_overrides.clear()
        self._error_logs.clear()
        self._status = "disconnected"
        self._last_verified_at = None
        self._profile_name = None

    def _read_store(self) -> dict[str, str]:
        data: dict[str, str] = {
            "app_id": settings.fyers_app_id,
            "app_secret": settings.fyers_app_secret,
            "redirect_uri": settings.fyers_redirect_uri,
            "access_token": settings.fyers_access_token,
        }
        if _file_persistence_enabled():
            secrets_path = _assert_outside_repo(Path(SECRETS_FILE))
            if secrets_path.exists():
                try:
                    cipher = _get_cipher(create_key=False)
                    decrypted = cipher.decrypt(secrets_path.read_bytes()).decode("utf-8")
                    stored = json.loads(decrypted)
                    for k in _CREDENTIAL_KEYS:
                        if k in stored and stored[k]:
                            data[k] = stored[k]
                except Exception as exc:
                    self.log_error(
                        f"Failed to decrypt stored credentials: {type(exc).__name__}"
                    )
        for k, v in self._runtime_overrides.items():
            if k in _CREDENTIAL_KEYS:
                data[k] = v
        return data

    def _write_store(self, data: dict[str, str]) -> None:
        secrets_path = _assert_outside_repo(Path(SECRETS_FILE))
        if not _env_encryption_key():
            _assert_outside_repo(Path(KEY_FILE))
        if not _file_persistence_enabled():
            for k in _CREDENTIAL_KEYS:
                if k in data:
                    self._runtime_overrides[k] = data[k]
            return
        cipher = _get_cipher(create_key=not _is_production())
        payload = json.dumps(data).encode("utf-8")
        _ensure_parent_dir(secrets_path)
        secrets_path.write_bytes(cipher.encrypt(payload))
        _chmod_safe(secrets_path, 0o600)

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
        updated: dict[str, str] = {}
        if app_id is not None and app_id.strip():
            val = app_id.strip()
            current["app_id"] = val
            updated["app_id"] = val
        if app_secret is not None and app_secret.strip():
            val = app_secret.strip()
            current["app_secret"] = val
            updated["app_secret"] = val
        if redirect_uri is not None and redirect_uri.strip():
            val = redirect_uri.strip()
            current["redirect_uri"] = val
            updated["redirect_uri"] = val
        if access_token is not None:
            val = access_token.strip()
            current["access_token"] = val
            updated["access_token"] = val
        self._write_store(current)
        if _file_persistence_enabled():
            for k in updated:
                self._runtime_overrides.pop(k, None)

    def clear_token(self) -> None:
        current = self._read_store()
        current["access_token"] = ""
        self._write_store(current)
        if settings.fyers_access_token:
            self._runtime_overrides["access_token"] = ""
        elif _file_persistence_enabled():
            self._runtime_overrides.pop("access_token", None)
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
