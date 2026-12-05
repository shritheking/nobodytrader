from typing import Any
from urllib.parse import parse_qs, urlparse
from fyers_apiv3 import fyersModel
from integrations.fyers.token_manager import token_manager


def generate_fyers_auth_url() -> dict[str, Any]:
    """Generate the official FYERS API v3 OAuth authorization URL."""
    creds = token_manager.get_credentials()
    app_id = creds.get("app_id", "")
    app_secret = creds.get("app_secret", "")
    redirect_uri = creds.get("redirect_uri", "")

    if not (app_id and app_secret and redirect_uri):
        return {
            "ok": False,
            "error": "FYERS_APP_ID, FYERS_APP_SECRET, and FYERS_REDIRECT_URI must be configured first.",
        }

    session = fyersModel.SessionModel(
        client_id=app_id,
        secret_key=app_secret,
        redirect_uri=redirect_uri,
        response_type="code",
        grant_type="authorization_code",
    )
    auth_url = session.generate_authcode()
    return {"ok": True, "auth_url": auth_url}


def extract_auth_code(raw_code_or_url: str) -> str:
    """Accept either a raw auth_code or the full redirected URL containing ?auth_code=..."""
    val = raw_code_or_url.strip()
    if "auth_code=" in val:
        parsed = urlparse(val)
        qs = parse_qs(parsed.query)
        codes = qs.get("auth_code") or qs.get("code")
        if codes:
            return codes[0]
    return val


def exchange_auth_code(raw_code_or_url: str) -> dict[str, Any]:
    """Exchange FYERS auth_code for an access_token and verify it via get_profile()."""
    creds = token_manager.get_credentials()
    app_id = creds.get("app_id", "")
    app_secret = creds.get("app_secret", "")
    redirect_uri = creds.get("redirect_uri", "")

    if not (app_id and app_secret and redirect_uri):
        return {"ok": False, "error": "FYERS credentials are not configured."}

    auth_code = extract_auth_code(raw_code_or_url)
    if not auth_code:
        return {"ok": False, "error": "Missing authorization code."}

    try:
        session = fyersModel.SessionModel(
            client_id=app_id,
            secret_key=app_secret,
            redirect_uri=redirect_uri,
            response_type="code",
            grant_type="authorization_code",
        )
        session.set_token(auth_code)
        response = session.generate_token()

        if response.get("s") == "ok" and response.get("access_token"):
            access_token = response["access_token"]
            token_manager.save_credentials(access_token=access_token)
            verify = verify_fyers_connection()
            return verify

        err_msg = response.get("message") or "FYERS token exchange failed."
        token_manager.set_status("error")
        token_manager.log_error(err_msg)
        return {"ok": False, "error": err_msg, "raw": response}
    except Exception as exc:
        err = f"Token exchange exception: {exc}"
        token_manager.set_status("error")
        token_manager.log_error(err)
        return {"ok": False, "error": err}


def verify_fyers_connection() -> dict[str, Any]:
    """Perform a real FYERS API v3 get_profile() call to verify token validity."""
    creds = token_manager.get_credentials()
    app_id = creds.get("app_id", "")
    access_token = creds.get("access_token", "")

    if not app_id:
        token_manager.set_status("disconnected")
        return {"ok": False, "status": "disconnected", "error": "FYERS_APP_ID not configured."}

    if not access_token:
        token_manager.set_status("disconnected")
        return {"ok": False, "status": "disconnected", "error": "No FYERS access token. Click Connect FYERS."}

    try:
        fyers = fyersModel.FyersModel(
            client_id=app_id,
            token=access_token,
            is_async=False,
            log_path="",
        )
        profile = fyers.get_profile()
        if profile.get("s") == "ok":
            name = profile.get("data", {}).get("name") or "FYERS User"
            token_manager.set_status("connected", profile_name=name)
            return {
                "ok": True,
                "status": "connected",
                "profile_name": name,
                "message": "FYERS API v3 verified successfully.",
            }

        msg = profile.get("message") or "FYERS verification failed."
        code = profile.get("code")
        if code in (-15, -16, -17) or "token" in msg.lower() or "expired" in msg.lower():
            token_manager.set_status("expired")
            token_manager.log_error(f"Token expired/invalid: {msg}")
            return {"ok": False, "status": "expired", "error": msg}

        token_manager.set_status("error")
        token_manager.log_error(msg)
        return {"ok": False, "status": "error", "error": msg}
    except Exception as exc:
        err = f"Verification request failed: {exc}"
        token_manager.set_status("error")
        token_manager.log_error(err)
        return {"ok": False, "status": "error", "error": err}
