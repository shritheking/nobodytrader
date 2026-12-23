import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent.parent
load_dotenv(BASE_DIR / ".env")


class Settings:
    """Application settings loaded from environment variables (never hardcoded)."""

    @property
    def fyers_app_id(self) -> str:
        return os.getenv("FYERS_APP_ID", "").strip()

    @property
    def fyers_app_secret(self) -> str:
        return os.getenv("FYERS_APP_SECRET", "").strip()

    @property
    def fyers_redirect_uri(self) -> str:
        return os.getenv("FYERS_REDIRECT_URI", "").strip()

    @property
    def fyers_access_token(self) -> str:
        return os.getenv("FYERS_ACCESS_TOKEN", "").strip()

    @property
    def admin_api_key(self) -> str:
        return os.getenv("ADMIN_API_KEY", "").strip()

    # --- Zoom Server-to-Server OAuth (live sessions backend) ---
    @property
    def zoom_account_id(self) -> str:
        return os.getenv("ZOOM_ACCOUNT_ID", "").strip()

    @property
    def zoom_client_id(self) -> str:
        return os.getenv("ZOOM_CLIENT_ID", "").strip()

    @property
    def zoom_client_secret(self) -> str:
        return os.getenv("ZOOM_CLIENT_SECRET", "").strip()

    @property
    def zoom_webhook_secret_token(self) -> str:
        return os.getenv("ZOOM_WEBHOOK_SECRET_TOKEN", "").strip()

    @property
    def zoom_configured(self) -> bool:
        return bool(self.zoom_account_id and self.zoom_client_id and self.zoom_client_secret)

    @property
    def zoom_db_path(self) -> str:
        default = str(Path(__file__).resolve().parent.parent / "zoom_meetings.db")
        return os.getenv("ZOOM_DB_PATH", "").strip() or default

    # --- Auth (login/signup) ---
    @property
    def app_env(self) -> str:
        return (os.getenv("APP_ENV") or os.getenv("ENVIRONMENT") or "development").strip().lower()

    @property
    def auth_secret(self) -> str:
        return os.getenv("AUTH_SECRET", "").strip()

    @property
    def auth_db_path(self) -> str:
        default = str(Path(__file__).resolve().parent.parent / "auth.db")
        return os.getenv("AUTH_DB_PATH", "").strip() or default

    @property
    def admin_emails(self) -> set[str]:
        raw = os.getenv("ADMIN_EMAILS", "")
        return {e.strip().lower() for e in raw.split(",") if e.strip()}

    @property
    def mentor_emails(self) -> set[str]:
        raw = os.getenv("MENTOR_EMAILS", "")
        return {e.strip().lower() for e in raw.split(",") if e.strip()}

    @property
    def session_seat_limit(self) -> int:
        try:
            return max(1, int(os.getenv("SESSION_SEAT_LIMIT", "20")))
        except ValueError:
            return 20

    # --- Nobody Meet (independent WebRTC meetings) ---
    @property
    def meet_db_path(self) -> str:
        default = str(Path(__file__).resolve().parent.parent / "meet.db")
        return os.getenv("MEET_DB_PATH", "").strip() or default

    @property
    def workspace_db_path(self) -> str:
        default = str(Path(__file__).resolve().parent.parent / "workspace.db")
        return os.getenv("WORKSPACE_DB_PATH", "").strip() or default

    @property
    def turn_urls(self) -> list[str]:
        raw = os.getenv("TURN_URLS", "")
        return [u.strip() for u in raw.split(",") if u.strip()]

    @property
    def turn_username(self) -> str:
        return os.getenv("TURN_USERNAME", "").strip()

    @property
    def turn_credential(self) -> str:
        return os.getenv("TURN_CREDENTIAL", "").strip()

    @property
    def allowed_origins(self) -> list[str]:
        raw = os.getenv(
            "ALLOWED_ORIGINS",
            "http://localhost:5173,http://localhost:5174,http://127.0.0.1:5174",
        )
        return [o.strip() for o in raw.split(",") if o.strip()]


settings = Settings()
