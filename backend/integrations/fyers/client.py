from fyers_apiv3 import fyersModel
from integrations.fyers.token_manager import token_manager


def get_fyers_client() -> fyersModel.FyersModel | None:
    """Return an authenticated Non-Trading FYERS v3 client for market data only."""
    creds = token_manager.get_credentials()
    app_id = creds.get("app_id", "")
    access_token = creds.get("access_token", "")
    if not (app_id and access_token):
        return None
    return fyersModel.FyersModel(
        client_id=app_id,
        token=access_token,
        is_async=False,
        log_path="",
    )
