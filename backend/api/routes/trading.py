from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field
from config.settings import settings
from integrations.fyers.client import get_fyers_client

router = APIRouter(prefix="/api/fyers/trade", tags=["FYERS Live Trading"])


def _require_admin(x_admin_role: str | None = Header(default=None), x_admin_key: str | None = Header(default=None)) -> None:
    if settings.admin_api_key and x_admin_key == settings.admin_api_key:
        return
    if x_admin_role == "admin":
        return
    raise HTTPException(status_code=403, detail="Administrator role required for live FYERS trading.")


class PlaceOrderPayload(BaseModel):
    symbol: str
    qty: int = Field(..., ge=1)
    side: int = Field(..., description="1 = Buy, -1 = Sell")
    type: int = Field(default=2, description="1 = Limit, 2 = Market, 3 = SL-M, 4 = SL-L")
    productType: str = Field(default="INTRADAY")
    limitPrice: float = 0.0
    stopPrice: float = 0.0
    validity: str = "DAY"


class OrderIdPayload(BaseModel):
    id: str = ""


@router.get("/account")
def get_trade_account():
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
        return {"ok": False, "error": str(exc), "funds": [], "positions": [], "orders": [], "holdings": []}


@router.post("/order")
def place_live_order(
    payload: PlaceOrderPayload,
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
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
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
    fyers = get_fyers_client()
    if not fyers:
        raise HTTPException(status_code=400, detail="FYERS is not connected.")
    res = fyers.cancel_order(data={"id": payload.id})
    ok = isinstance(res, dict) and res.get("s") == "ok"
    return {"ok": ok, "response": res}


@router.post("/exit")
def exit_live_position(
    payload: OrderIdPayload,
    x_admin_role: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None),
):
    _require_admin(x_admin_role, x_admin_key)
    fyers = get_fyers_client()
    if not fyers:
        raise HTTPException(status_code=400, detail="FYERS is not connected.")
    data = {"id": payload.id} if payload.id else {}
    res = fyers.exit_positions(data=data)
    ok = isinstance(res, dict) and res.get("s") == "ok"
    return {"ok": ok, "response": res}
