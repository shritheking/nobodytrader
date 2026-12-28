import json
from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from integrations.fyers.websocket import fyers_ws_manager
from services.charts_service import market_candles_for_chart, market_quotes_for_chart
from services.market_data_service import (
    get_depth,
    get_status,
    list_supported_symbols,
)

router = APIRouter(tags=["Market Data"])


@router.get("/api/market/symbols")
def market_symbols():
    return {"ok": True, "provider": "FYERS API v3", "symbols": list_supported_symbols()}


@router.get("/api/market/quotes")
def market_quotes(symbols: str = Query(..., description="Comma-separated symbols")):
    sym_list = [s.strip() for s in symbols.split(",") if s.strip()]
    return market_quotes_for_chart(sym_list)


@router.get("/api/market/candles")
def market_candles(
    symbol: str = Query(...),
    timeframe: str = Query("15m"),
    days: int = Query(30, ge=1, le=365),
):
    payload = market_candles_for_chart(symbol=symbol, timeframe=timeframe, days=days)
    if payload.get("error") == "unsupported_symbol":
        return JSONResponse(status_code=400, content=payload)
    return payload


@router.get("/api/market/depth")
def market_depth(symbol: str = Query(...)):
    return get_depth(symbol=symbol)


@router.get("/api/market/status")
def market_status():
    return get_status()


@router.websocket("/ws/market-data")
async def websocket_market_data(websocket: WebSocket):
    await fyers_ws_manager.register_client(websocket)
    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue
            action = msg.get("action")
            symbols = msg.get("symbols") or []
            if action == "subscribe" and isinstance(symbols, list):
                fyers_ws_manager.subscribe_client(websocket, symbols)
                await websocket.send_text(
                    json.dumps({"type": "subscribed", "symbols": symbols, **fyers_ws_manager.get_status()})
                )
            elif action == "unsubscribe" and isinstance(symbols, list):
                fyers_ws_manager.unsubscribe_client(websocket, symbols)
    except WebSocketDisconnect:
        fyers_ws_manager.unregister_client(websocket)
    except Exception:
        fyers_ws_manager.unregister_client(websocket)
