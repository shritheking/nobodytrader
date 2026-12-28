"""Backend tests for the live HTML charts (#chart) and sessions (#sessions) views."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("MEET_DB_PATH", str(tmp_path / "meet.db"))
    monkeypatch.setenv("WORKSPACE_DB_PATH", str(tmp_path / "workspace.db"))
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("AUTH_SECRET", "test-secret-for-unit-tests-only")
    from services import workspace_store
    import services.meet_service as meet_service

    workspace_store._store = None
    workspace_store._store_path = None
    meet_service._store = None
    meet_service._store_path = None
    from main import app

    return TestClient(app)


def test_market_candles_fallback_shape_for_live_chart(client, monkeypatch):
    from services import charts_service

    monkeypatch.setattr(charts_service, "_fyers_connected", lambda: False)
    monkeypatch.setattr(
        charts_service,
        "get_tv_candles",
        lambda symbol, tf: {
            "ok": True,
            "source": "yahoo-finance",
            "candles": [{"t": 1700000000, "o": 1.1, "h": 1.2, "l": 1.0, "c": 1.15, "v": 10}],
        },
    )
    data = client.get("/api/market/candles", params={"symbol": "NIFTY 50", "timeframe": "1h"}).json()
    assert data["ok"] is True
    assert data["live"] is False
    assert data["delayed"] is True
    assert data["candles"][0]["close"] == 1.15
    assert data["candles"][0]["time"] == 1700000000
    assert data["dataStatus"] == "fallback"
    assert data["fallback"] is True


def test_market_candles_sample_miss_keeps_chart_fallback(client, monkeypatch):
    from services import charts_service

    monkeypatch.setattr(charts_service, "_fyers_connected", lambda: False)
    monkeypatch.setattr(
        charts_service,
        "get_tv_candles",
        lambda symbol, tf: {"ok": False, "candles": [], "error": "offline"},
    )
    data = client.get("/api/market/candles", params={"symbol": "EURUSD", "timeframe": "1h"}).json()
    assert data["ok"] is False
    assert data["sample"] is True
    assert data["candles"] == []
    assert data["dataStatus"] == "fallback"
    assert data["live"] is False


def test_market_quotes_match_live_watchlist_reader(client, monkeypatch):
    from services import charts_service

    monkeypatch.setattr(charts_service, "_fyers_connected", lambda: False)
    monkeypatch.setattr(
        charts_service,
        "get_tv_quotes",
        lambda tickers: {
            "ok": True,
            "source": "tradingview",
            "quotes": {"NSE:NIFTY": {"close": 25111.5, "chp": 0.42}},
        },
    )
    data = client.get("/api/market/quotes", params={"symbols": "NIFTY 50"}).json()
    assert data["ok"] is True
    assert data["quotes"][0]["n"] == "NIFTY 50"
    assert data["quotes"][0]["v"]["lp"] == 25111.5
    assert data["delayed"] is True
    assert data["live"] is False


def test_html_sessions_seed_market_and_reserve(client):
    listed = client.get("/api/sessions").json()
    assert listed["ok"] is True
    titles = [s["title"] for s in listed["sessions"]]
    assert titles == [
        "London Open Breakdown",
        "NY Session Review",
        "NFP Strategy Room",
        "Weekly Outlook & Q&A",
    ]
    assert listed["sessions"][0]["day"] == "Mon"
    assert listed["sessions"][0]["timeLabel"] == "07:30 UTC"
    assert len(listed["market"]) == 4
    assert {row["name"] for row in listed["market"]} == {"Sydney", "Tokyo", "London", "New York"}

    denied = client.post("/api/sessions/ses-wed/reserve")
    assert denied.status_code == 401

    signup = client.post(
        "/api/auth/signup",
        json={"email": "seat@example.com", "name": "Seat Holder", "password": "password123"},
    )
    assert signup.status_code == 201, signup.text
    reserved = client.post("/api/sessions/ses-wed/reserve")
    assert reserved.status_code == 201
    assert reserved.json()["reservation"]["sessionId"] == "ses-wed"
    assert "email" not in reserved.json()["reservation"]

    again = client.get("/api/sessions").json()
    assert again["sessions"][1]["id"] == "ses-wed"


def test_sessions_survive_store_reload(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSPACE_DB_PATH", str(tmp_path / "workspace.db"))
    monkeypatch.setenv("MEET_DB_PATH", str(tmp_path / "meet.db"))
    from services import workspace_store
    import services.meet_service as meet_service

    workspace_store._store = None
    workspace_store._store_path = None
    meet_service._store = None
    meet_service._store_path = None
    store = workspace_store.get_workspace_store()
    store.reserve_seat("ses-mon", "usr-reload", "Trader")
    workspace_store._store = None
    workspace_store._store_path = None
    reloaded = workspace_store.get_workspace_store()
    assert reloaded.list_reservations("ses-mon")[0]["user"] == "Trader"
    assert reloaded.get_session("ses-sat")["title"] == "Weekly Outlook & Q&A"
