"""FYERS live trading routes (strictly administrator-authenticated).

Client-supplied ``X-Admin-Role`` headers are NOT accepted. Every endpoint
requires either a verified administrator session (``nt_session`` cookie or
bearer token) or a valid ``X-Admin-Key`` matching ``ADMIN_API_KEY`` using
constant-time comparison with brute-force rate limiting.
"""

from __future__ import annotations

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, Field

from api.routes.sessions import _require_admin
from integrations.fyers.client import get_fyers_client

router = APIRouter(prefix="/api/fyers/trade", tags=["FYERS Live Trading"])


class PlaceOrderPayload(BaseModel):
    symbol: str = Field(..., min_length=1, max_length=64)
    qty: int = Field(..., ge=1)
    side: int = Field(..., description="1 = Buy, -1 = Sell")
    type: int = Field(default=2, description="1 = Limit, 2 = Market, 3 = SL-M, 4 = SL-L")
    productType: str = Field(default="INTRADAY", max_length=32)
    limitPrice: float = 0.0
    stopPrice: float = 0.0
    validity: str = Field(default="DAY", max_length=16)


class OrderIdPayload(BaseModel):
    id: str = Field(default="", max_length=64)


@router.get("/account")
def get_trade_account(
    request: Request,
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    fyers = get_fyers_client()
    if not fyers:
        return {"ok": False, "error": "FYERS not connected", "funds": [], "positions": [], "orders": [], "holdings": []}
    try:
        funds = fyers.funds() or {}
        pos = fyers.positions() or {}
        ords = fyers.orderbook() or {}
        hold = fyers.holdings() or {}
        return {
            "ok": True,
            "funds": funds.get("fund_limit", []),
            "positions": pos.get("netPositions", []),
            "orders": ords.get("orderBook", []),
            "holdings": hold.get("holdings", []),
        }
    except Exception as exc:
        return {
            "ok": False,
            "error": f"Unable to fetch FYERS account data ({type(exc).__name__}).",
            "funds": [],
            "positions": [],
            "orders": [],
            "holdings": [],
        }


@router.post("/order")
def place_live_order(
    payload: PlaceOrderPayload,
    request: Request,
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    fyers = get_fyers_client()
    if not fyers:
        raise HTTPException(status_code=400, detail="FYERS is not connected. Connect in #fyers first.")
    data = {
        "symbol": payload.symbol,
        "qty": payload.qty,
        "type": payload.type,
        "side": payload.side,
        "productType": payload.productType,
        "limitPrice": payload.limitPrice if payload.type in (1, 4) else 0,
        "stopPrice": payload.stopPrice if payload.type in (3, 4) else 0,
        "validity": payload.validity,
        "disclosedQty": 0,
        "offlineOrder": False,
    }
    res = fyers.place_order(data=data)
    ok = isinstance(res, dict) and res.get("s") == "ok"
    return {"ok": ok, "response": res}


@router.post("/cancel")
def cancel_live_order(
    payload: OrderIdPayload,
    request: Request,
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    fyers = get_fyers_client()
    if not fyers:
        raise HTTPException(status_code=400, detail="FYERS is not connected.")
    res = fyers.cancel_order(data={"id": payload.id})
    ok = isinstance(res, dict) and res.get("s") == "ok"
    return {"ok": ok, "response": res}


@router.post("/exit")
def exit_live_position(
    payload: OrderIdPayload,
    request: Request,
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(request, x_admin_key)
    fyers = get_fyers_client()
    if not fyers:
        raise HTTPException(status_code=400, detail="FYERS is not connected.")
    data = {"id": payload.id} if payload.id else {}
    res = fyers.exit_positions(data=data)
    ok = isinstance(res, dict) and res.get("s") == "ok"
    return {"ok": ok, "response": res}
