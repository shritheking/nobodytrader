"""Zoom API client using Server-to-Server OAuth (account_credentials grant).

Credentials come from server environment variables only
(ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET). They are never
hardcoded, logged, or returned to callers. Access tokens are cached in
memory until shortly before expiry.
"""

from __future__ import annotations

import base64
import time
from typing import Any

import httpx

ZOOM_OAUTH_URL = "https://zoom.us/oauth/token"
ZOOM_API_BASE = "https://api.zoom.us/v2"


class ZoomNotConfigured(Exception):
    """Raised when Zoom credentials are missing from the server env."""


class ZoomAPIError(Exception):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


class ZoomClient:
    def __init__(
        self,
        account_id: str,
        client_id: str,
        client_secret: str,
        *,
        transport: httpx.BaseTransport | None = None,
        timeout: float = 15.0,
    ) -> None:
        if not (account_id and client_id and client_secret):
            raise ZoomNotConfigured(
                "Zoom is not configured: set ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID "
                "and ZOOM_CLIENT_SECRET in the server environment."
            )
        self._account_id = account_id
        self._client_id = client_id
        self._client_secret = client_secret
        self._transport = transport
        self._timeout = timeout
        self._token: str | None = None
        self._token_expires_at: float = 0.0

    def _http(self) -> httpx.Client:
        return httpx.Client(transport=self._transport, timeout=self._timeout)

    def access_token(self, *, now: float | None = None) -> str:
        now = time.time() if now is None else now
        if self._token and now < self._token_expires_at - 60:
            return self._token
        basic = base64.b64encode(
            f"{self._client_id}:{self._client_secret}".encode("utf-8")
        ).decode("ascii")
        with self._http() as http:
            resp = http.post(
                ZOOM_OAUTH_URL,
                params={
                    "grant_type": "account_credentials",
                    "account_id": self._account_id,
                },
                headers={"Authorization": f"Basic {basic}"},
            )
        if resp.status_code != 200:
            raise ZoomAPIError(resp.status_code, "Zoom OAuth token request failed")
        data = resp.json()
        token = data.get("access_token")
        if not token:
            raise ZoomAPIError(resp.status_code, "Zoom OAuth response had no access_token")
        self._token = token
        self._token_expires_at = now + float(data.get("expires_in", 3600))
        return token

    def request(
        self, method: str, path: str, *, json_body: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        headers = {
            "Authorization": f"Bearer {self.access_token()}",
            "Content-Type": "application/json",
        }
        with self._http() as http:
            resp = http.request(
                method, f"{ZOOM_API_BASE}{path}",
                headers=headers, json=json_body, params=params,
            )
        if resp.status_code == 204 or not resp.content:
            if resp.status_code >= 400:
                raise ZoomAPIError(resp.status_code, f"Zoom API error ({resp.status_code})")
            return {}
        try:
            data = resp.json()
        except ValueError:
            data = {}
        if resp.status_code >= 400:
            # Zoom error bodies contain code/message only; never echo secrets.
            message = str(data.get("message") or f"Zoom API error ({resp.status_code})")
            raise ZoomAPIError(resp.status_code, message)
        return data if isinstance(data, dict) else {"data": data}

    # --- Meetings ---------------------------------------------------------
    def create_meeting(self, payload: dict[str, Any], user_id: str = "me") -> dict[str, Any]:
        return self.request("POST", f"/users/{user_id}/meetings", json_body=payload)

    def list_meetings(self, user_id: str = "me", meeting_type: str = "scheduled") -> dict[str, Any]:
        return self.request(
            "GET", f"/users/{user_id}/meetings",
            params={"type": meeting_type, "page_size": 100},
        )

    def get_meeting(self, zoom_meeting_id: str) -> dict[str, Any]:
        return self.request("GET", f"/meetings/{zoom_meeting_id}")

    def update_meeting(self, zoom_meeting_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return self.request("PATCH", f"/meetings/{zoom_meeting_id}", json_body=payload)

    def delete_meeting(self, zoom_meeting_id: str) -> dict[str, Any]:
        return self.request("DELETE", f"/meetings/{zoom_meeting_id}")

    def add_registrant(self, zoom_meeting_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return self.request(
            "POST", f"/meetings/{zoom_meeting_id}/registrants", json_body=payload
        )

    def list_registrants(self, zoom_meeting_id: str) -> dict[str, Any]:
        return self.request(
            "GET", f"/meetings/{zoom_meeting_id}/registrants",
            params={"status": "approved", "page_size": 100},
        )
