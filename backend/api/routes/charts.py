"""Charts page backend: watchlist, candles, simulated blotter.

GET endpoints are public so /charts can load without changing the page
gate. Simulated trade writes persist journal rows only — never live
FYERS orders.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field

from services.charts_service import charts_candles, charts_watchlist
from services.workspace_store import WorkspaceStore, get_workspace_store

router = APIRouter(tags=["Charts Page"])


class SimulatedTradePayload(BaseModel):
    challengeId: str = "chg-50k"
    pair: str = Field(..., min_length=1, max_length=32)
    direction: str = Field(..., pattern="^(BUY|SELL)$")
    lotSize: float = Field(..., gt=0)
    entryPrice: float
    stopLoss: float
    takeProfit: float
    riskPercent: float = 0.5
    pnl: float = 0
    rrRatio: float = 0
    setupTag: str = ""
    session: str = "London"
    date: str = ""
    notes: str = ""
    ruleViolation: str | None = None


@router.get("/api/charts/watchlist")
def charts_watchlist_route():
    return charts_watchlist()


@router.get("/api/charts/candles")
def charts_candles_route(
    symbol: str = Query(...),
    timeframe: str = Query("15m"),
    days: int = Query(30, ge=1, le=365),
):
    return charts_candles(symbol=symbol, timeframe=timeframe, days=days)


@router.get("/api/charts/trades")
def charts_trades(store: WorkspaceStore = Depends(get_workspace_store)):
    trades = store.list_trades()
    return {"ok": True, "simulation": True, "trades": trades}


@router.post("/api/charts/trades", status_code=201)
def charts_add_trade(
    payload: SimulatedTradePayload,
    store: WorkspaceStore = Depends(get_workspace_store),
):
    trade = store.add_trade(payload.model_dump())
    return {"ok": True, "simulation": True, "trade": trade}


@router.get("/api/charts/positions")
def charts_positions(store: WorkspaceStore = Depends(get_workspace_store)):
    positions = store.list_positions()
    return {"ok": True, "simulation": True, "positions": positions}


@router.get("/api/charts/orders")
def charts_orders(store: WorkspaceStore = Depends(get_workspace_store)):
    orders = store.list_orders()
    return {"ok": True, "simulation": True, "orders": orders}
