"""Phase 3 symbol normalization and unsupported-symbol responses."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient

from services.live_chart_service import normalize_symbol


def test_symbol_variations_normalize():
    cases = {
        "NIFTY 50": "NIFTY",
        "NIFTY50": "NIFTY",
        "nifty 50": "NIFTY",
        "NIFTY": "NIFTY",
        "EUR/USD": "EURUSD",
        "EUR USD": "EURUSD",
        "eur/usd": "EURUSD",
        "EURUSD": "EURUSD",
        "GBP/USD": "GBPUSD",
        "GBP USD": "GBPUSD",
        "GBPUSD": "GBPUSD",
        "USD/INR": "USDINR",
        "USD INR": "USDINR",
        "USDINR": "USDINR",
        "XAU/USD": "XAUUSD",
        "XAU USD": "XAUUSD",
        "GOLD": "XAUUSD",
        "XAUUSD": "XAUUSD",
        " EUR-USD ": "EURUSD",
    }
    for raw, expected in cases.items():
        assert normalize_symbol(raw) == expected


def test_unsupported_symbol_is_rejected(tmp_path, monkeypatch):
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("WORKSPACE_DB_PATH", str(tmp_path / "workspace.db"))
    monkeypatch.setenv("MEET_DB_PATH", str(tmp_path / "meet.db"))
    from main import app

    client = TestClient(app)
    response = client.get("/api/market/candles", params={"symbol": "NOTAREAL", "timeframe": "1h"})
    assert response.status_code == 400
    body = response.json()
    assert body["error"] == "unsupported_symbol"
    assert body["live"] is False
    assert body["fallback"] is False
    assert body["sample"] is False
    assert body["dataStatus"] == "unsupported"
    assert body["candles"] == []

    tv = client.get("/api/tv-candles", params={"symbol": "NOTAREAL", "tf": "H1"})
    assert tv.status_code == 400
    assert tv.json()["error"] == "unsupported_symbol"
