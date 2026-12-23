import asyncio
import json
import threading
from datetime import datetime, timezone
from typing import Any
from fastapi import WebSocket
from fyers_apiv3.FyersWebsocket import data_ws
from integrations.fyers.symbol_mapping import resolve_fyers_symbol
from integrations.fyers.token_manager import token_manager


class FyersWebSocketManager:
    """
    Persistent upstream FYERS v3 WebSocket manager that deduplicates subscriptions
    across all connected frontend clients and broadcasts live tick updates.
    """

    def __init__(self) -> None:
        self._clients: dict[WebSocket, set[str]] = {}
        self._upstream_symbols: set[str] = set()
        self._fyers_ws: data_ws.FyersDataSocket | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._ws_status: str = "disconnected"
        self._last_tick_at: str | None = None
        self._lock = threading.Lock()

    def get_status(self) -> dict[str, Any]:
        return {
            "ws_status": self._ws_status,
            "connected_clients": len(self._clients),
            "active_subscriptions": sorted(self._upstream_symbols),
            "last_tick_at": self._last_tick_at,
        }

    def attach_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def register_client(self, ws: WebSocket) -> None:
        await ws.accept()
        self._clients[ws] = set()

    def unregister_client(self, ws: WebSocket) -> None:
        self._clients.pop(ws, None)
        self._recompute_upstream_subscriptions()

    def subscribe_client(self, ws: WebSocket, symbols: list[str]) -> None:
        resolved = {resolve_fyers_symbol(s) for s in symbols if s.strip()}
        if ws in self._clients:
            self._clients[ws].update(resolved)
        self._recompute_upstream_subscriptions()

    def unsubscribe_client(self, ws: WebSocket, symbols: list[str]) -> None:
        resolved = {resolve_fyers_symbol(s) for s in symbols if s.strip()}
        if ws in self._clients:
            self._clients[ws].difference_update(resolved)
        self._recompute_upstream_subscriptions()

    def _recompute_upstream_subscriptions(self) -> None:
        desired: set[str] = set()
        for syms in self._clients.values():
            desired.update(syms)

        to_add = desired - self._upstream_symbols
        to_remove = self._upstream_symbols - desired
        self._upstream_symbols = desired

        if self._fyers_ws and self._ws_status == "connected":
            if to_add:
                self._fyers_ws.subscribe(symbols=list(to_add), data_type="SymbolUpdate")
            if to_remove:
                self._fyers_ws.unsubscribe(symbols=list(to_remove), data_type="SymbolUpdate")

        if desired and not self._fyers_ws:
            self.start_upstream()

    def start_upstream(self) -> None:
        creds = token_manager.get_credentials()
        app_id = creds.get("app_id", "")
        access_token = creds.get("access_token", "")
        if not (app_id and access_token):
            self._ws_status = "disconnected"
            return

        with self._lock:
            if self._fyers_ws is not None:
                return

            full_token = f"{app_id}:{access_token}"

            def on_message(message: Any) -> None:
                self._last_tick_at = datetime.now(timezone.utc).isoformat()
                if self._loop and self._clients:
                    asyncio.run_coroutine_threadsafe(self._broadcast(message), self._loop)

            def on_error(error: Any) -> None:
                if "invalid_symbols" not in str(error):
                    self._ws_status = "error"
                kind = type(error).__name__ if isinstance(error, BaseException) else "connection_error"
                token_manager.log_error(f"FYERS WebSocket error ({kind}).")

            def on_close(message: Any) -> None:
                self._ws_status = "disconnected"
                with self._lock:
                    self._fyers_ws = None

            def on_open() -> None:
                self._ws_status = "connected"
                if self._upstream_symbols and self._fyers_ws:
                    self._fyers_ws.subscribe(
                        symbols=list(self._upstream_symbols),
                        data_type="SymbolUpdate",
                    )

            self._fyers_ws = data_ws.FyersDataSocket(
                access_token=full_token,
                log_path="",
                litemode=False,
                write_to_file=False,
                reconnect=True,
                on_connect=on_open,
                on_close=on_close,
                on_error=on_error,
                on_message=on_message,
            )
            threading.Thread(target=self._fyers_ws.connect, daemon=True).start()

    def stop_upstream(self) -> None:
        with self._lock:
            if self._fyers_ws:
                try:
                    self._fyers_ws.close_connection()
                except Exception:
                    pass
                self._fyers_ws = None
            self._ws_status = "disconnected"

    async def _broadcast(self, message: Any) -> None:
        if not isinstance(message, dict):
            return
        sym = message.get("symbol")
        payload = json.dumps({"type": "tick", "data": message})
        dead: list[WebSocket] = []
        for client, subs in list(self._clients.items()):
            if not sym or sym in subs:
                try:
                    await client.send_text(payload)
                except Exception:
                    dead.append(client)
        for d in dead:
            self.unregister_client(d)


fyers_ws_manager = FyersWebSocketManager()
