"""Charts page backend: watchlist, candles, simulated blotter.

Watchlist and candle GET endpoints remain public so /charts can render market
data without changing the page gate. Simulated trade, position, and order
routes require an authenticated session (``nt_session`` cookie or bearer
token). Trade records are strictly tagged with the authenticated caller's
server-derived ``userId``; non-admin users only view their own created trades
(plus unowned seeded sample rows). Simulated writes never place live FYERS
orders.
"""

from __future__ import annotations

import math

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from api.routes.sessions import _require_user
from services.charts_service import charts_candles, charts_watchlist
from services.workspace_store import WorkspaceStore, get_workspace_store

router = APIRouter(tags=["Charts Page"])


class SimulatedTradePayload(BaseModel):
    challengeId: str = Field(default="chg-50k", max_length=64)
    pair: str = Field(..., min_length=1, max_length=32)
    direction: str = Field(..., pattern="^(BUY|SELL)$")
    lotSize: float = Field(..., gt=0, le=1000)
    entryPrice: float = Field(..., gt=0)
    stopLoss: float = Field(..., ge=0)
    takeProfit: float = Field(..., ge=0)
    riskPercent: float = Field(default=0.5, ge=0, le=100)
    pnl: float = 0
    rrRatio: float = 0
    setupTag: str = Field(default="", max_length=120)
    session: str = Field(default="London", max_length=64)
    date: str = Field(default="", max_length=32)
    notes: str = Field(default="", max_length=2000)
    ruleViolation: str | None = Field(default=None, max_length=256)


def _validate_finite_numbers(payload: SimulatedTradePayload) -> None:
    for field_name in ("lotSize", "entryPrice", "stopLoss", "takeProfit", "riskPercent", "pnl", "rrRatio"):
        value = getattr(payload, field_name)
        if not math.isfinite(value):
            raise HTTPException(status_code=422, detail=f"{field_name} must be a finite number.")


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
def charts_trades(
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
):
    user = _require_user(request)
    trades = store.list_trades()
    if user.get("role") != "admin":
        trades = [
            row for row in trades
            if not row.get("userId") or row.get("userId") == user["id"]
        ]
    return {"ok": True, "simulation": True, "trades": trades}


@router.post("/api/charts/trades", status_code=201)
def charts_add_trade(
    payload: SimulatedTradePayload,
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
):
    user = _require_user(request)
    _validate_finite_numbers(payload)
    record = payload.model_dump()
    record["userId"] = user["id"]
    trade = store.add_trade(record)
    return {"ok": True, "simulation": True, "trade": trade}


@router.get("/api/charts/positions")
def charts_positions(
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
):
    _require_user(request)
    positions = store.list_positions()
    return {"ok": True, "simulation": True, "positions": positions}


@router.get("/api/charts/orders")
def charts_orders(
    request: Request,
    store: WorkspaceStore = Depends(get_workspace_store),
):
    _require_user(request)
    orders = store.list_orders()
    return {"ok": True, "simulation": True, "orders": orders}
