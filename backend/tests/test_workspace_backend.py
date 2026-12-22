"""Charts page and live sessions page backend tests."""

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
    monkeypatch.setenv("AUTH_SECRET", "test-secret-for-unit-tests-only")
    from services import workspace_store
    from services.meet_service import get_meet_store

    workspace_store._store = None
    workspace_store._store_path = None
    import services.meet_service as meet_service

    meet_service._store = None
    meet_service._store_path = None
    get_meet_store()
    from main import app

    return TestClient(app)


def test_watchlist_seed_and_sample_fallback(client, monkeypatch):
    from services import charts_service

    monkeypatch.setattr(charts_service, "_fyers_connected", lambda: False)
    monkeypatch.setattr(
        charts_service,
        "get_tv_quotes",
        lambda tickers: {"ok": False, "quotes": {}, "error": "offline"},
    )
    r = client.get("/api/charts/watchlist")
    assert r.status_code == 200
    data = r.json()
    assert data["ok"] is True
    assert data["sample"] is True
    assert data["live"] is False
    assert "SAMPLE DATA" in data["note"]
    symbols = [row["symbol"] for row in data["watchlist"]]
    assert symbols[0] == "NIFTY 50"
    assert "EUR/USD" in symbols
    eurusd = next(row for row in data["watchlist"] if row["symbol"] == "EUR/USD")
    assert eurusd["spread"] == "0.2 pips"
    assert eurusd["session"] == "London / NY"
    assert eurusd["basePrice"] == 1.0842
    assert eurusd["priceSource"] == "sample"


def test_watchlist_uses_delayed_public_quotes(client, monkeypatch):
    from services import charts_service

    monkeypatch.setattr(charts_service, "_fyers_connected", lambda: False)
    monkeypatch.setattr(
        charts_service,
        "get_tv_quotes",
        lambda tickers: {
            "ok": True,
            "source": "tradingview",
            "quotes": {"FX:EURUSD": {"close": 1.09111}},
        },
    )
    data = client.get("/api/charts/watchlist").json()
    eurusd = next(row for row in data["watchlist"] if row["symbol"] == "EUR/USD")
    assert eurusd["basePrice"] == 1.09111
    assert eurusd["priceSource"] != "sample"
    assert data["delayed"] is True
    assert data["live"] is False
    nifty = next(row for row in data["watchlist"] if row["symbol"] == "NIFTY 50")
    assert nifty["priceSource"] == "sample"


def test_candles_fallback_is_labeled_when_unavailable(client, monkeypatch):
    from services import charts_service

    monkeypatch.setattr(charts_service, "_fyers_connected", lambda: False)
    monkeypatch.setattr(
        charts_service,
        "get_tv_candles",
        lambda symbol, tf: {"ok": False, "candles": [], "error": "offline"},
    )
    data = client.get("/api/charts/candles", params={"symbol": "EUR/USD", "timeframe": "15m"}).json()
    assert data["ok"] is False
    assert data["sample"] is True
    assert data["live"] is False
    assert data["candles"] == []
    assert "SAMPLE DATA" in data["note"]


def test_candles_maps_public_source_shape(client, monkeypatch):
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
    data = client.get("/api/charts/candles", params={"symbol": "EUR/USD", "timeframe": "15m"}).json()
    assert data["ok"] is True
    assert data["live"] is False
    assert data["delayed"] is True
    assert data["sample"] is False
    assert data["candles"][0]["time"] == 1700000000
    assert data["candles"][0]["close"] == 1.15


def test_simulated_blotter_persists_and_stays_simulation_only(client):
    trades = client.get("/api/charts/trades").json()
    assert trades["ok"] is True
    assert trades["simulation"] is True
    assert len(trades["trades"]) == 6
    assert trades["trades"][-1]["id"] == "trd-1" or any(t["id"] == "trd-1" for t in trades["trades"])

    created = client.post("/api/charts/trades", json={
        "pair": "EUR/USD",
        "direction": "BUY",
        "lotSize": 0.5,
        "entryPrice": 1.08,
        "stopLoss": 1.078,
        "takeProfit": 1.084,
        "pnl": 100,
        "rrRatio": 2,
        "date": "2026-12-22",
    })
    assert created.status_code == 201
    trade_id = created.json()["trade"]["id"]

    again = client.get("/api/charts/trades").json()["trades"]
    assert any(t["id"] == trade_id for t in again)
    assert client.get("/api/charts/positions").json() == {
        "ok": True, "simulation": True, "positions": [],
    }
    assert client.get("/api/charts/orders").json() == {
        "ok": True, "simulation": True, "orders": [],
    }


def test_sessions_seed_chat_roster_and_admin_updates(client):
    listed = client.get("/api/sessions").json()
    assert listed["ok"] is True
    ids = [s["id"] for s in listed["sessions"]]
    assert ids[:4] == ["ses-1", "ses-2", "ses-3", "ses-4"]
    assert listed["sessions"][0]["status"] == "DEMO_STREAM"
    assert listed["sessions"][0]["meetCode"]

    roster = client.get("/api/sessions/roster").json()
    assert roster["users"][0]["name"].startswith("Mr Nobody")
    assert len(roster["users"]) == 5

    chat = client.get("/api/sessions/ses-1/chat").json()
    assert [m["id"] for m in chat["messages"]] == ["ses-1-sc-1", "ses-1-sc-2"]
    posted = client.post("/api/sessions/ses-1/chat", json={
        "user": "Karthik Selvam",
        "text": "Reload should keep this.",
    })
    assert posted.status_code == 201
    chat2 = client.get("/api/sessions/ses-1/chat").json()["messages"]
    assert chat2[-1]["text"] == "Reload should keep this."

    denied = client.post("/api/sessions", json={"title": "No auth"})
    assert denied.status_code == 403

    created = client.post(
        "/api/sessions",
        json={
            "title": "Admin scheduled London review",
            "scheduledAt": "Monday • 13:30 IST",
            "status": "UPCOMING",
            "category": "London Killzone",
        },
        headers={"x-admin-role": "admin"},
    )
    assert created.status_code == 201, created.text
    new_id = created.json()["session"]["id"]
    listed2 = client.get("/api/sessions").json()["sessions"]
    assert listed2[0]["id"] == new_id

    patched = client.patch(
        f"/api/sessions/{new_id}",
        json={"status": "COMPLETED"},
        headers={"x-admin-role": "admin"},
    )
    assert patched.status_code == 200
    assert patched.json()["session"]["status"] == "COMPLETED"

    participants = client.get("/api/sessions/ses-1/participants").json()
    assert participants["ok"] is True
    assert participants["meetCode"]
    meet = client.get(f"/api/meet/meetings/{participants['meetCode']}")
    assert meet.status_code == 200


def test_workspace_store_survives_new_process(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSPACE_DB_PATH", str(tmp_path / "workspace.db"))
    monkeypatch.setenv("MEET_DB_PATH", str(tmp_path / "meet.db"))
    from services import workspace_store
    import services.meet_service as meet_service

    workspace_store._store = None
    workspace_store._store_path = None
    meet_service._store = None
    meet_service._store_path = None
    store = workspace_store.get_workspace_store()
    store.add_chat("ses-2", "Trader", "persisted")
    workspace_store._store = None
    workspace_store._store_path = None
    reloaded = workspace_store.get_workspace_store()
    texts = [m["text"] for m in reloaded.list_chat("ses-2")]
    assert "persisted" in texts
