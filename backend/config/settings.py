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

    @property
    def allowed_origins(self) -> list[str]:
        raw = os.getenv(
            "ALLOWED_ORIGINS",
            "http://localhost:5173,http://localhost:5174,http://127.0.0.1:5174",
        )
        return [o.strip() for o in raw.split(",") if o.strip()]


settings = Settings()
