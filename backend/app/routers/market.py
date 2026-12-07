"""Market data endpoints."""
import logging
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Optional, List

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from app.auth.dependencies import get_broker
from app.broker import BrokerClient
from app.services.option_chain_service import build_option_chain_summary, build_option_chain_table, UNDERLYING_INDEX_MAP, OPTION_EXCHANGES, UNDERLYING_FILTER_ALIASES
from app.services.instrument_service import (
    get_instrument_info,
    get_instrument_token,
    refresh_instruments,
    _normalize_symbol,
    normalize_symbol_for_broker,
)
from app.services import data_store
from app.services.technicals_service import compute_technicals_snapshot
from app.services.trade_validation import build_analysis_snapshot
from app.services.fno_rules import atm_strike, get_lot_size, get_strike_interval

_logger = logging.getLogger(__name__)

router = APIRouter()

VALID_INTERVALS = ("minute", "3minute", "5minute", "10minute", "15minute", "30minute", "60minute", "day")


@router.get("/crypto/universe")
def crypto_universe():
    """Delta India crypto and gold products that can be charted without Nifty/F&O."""
    try:
        from app.services.delta_market import list_chart_products

        return {"products": list_chart_products()}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/crypto/tickers")
def crypto_tickers(symbols: Optional[str] = Query(default=None)):
    try:
        from app.services.delta_market import FEATURED, tickers_for

        requested = [item.strip() for item in (symbols or "").split(",") if item.strip()] or [
            f"DELTA:{item['symbol']}" for item in FEATURED
        ]
        return tickers_for(requested)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/crypto/book/{symbol}")
def crypto_order_book(symbol: str, depth: int = Query(default=12, ge=1, le=50)):
    from app.services.delta_market import order_book

    try:
        return order_book(symbol, depth)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Delta order book is unavailable.") from exc


@router.get("/crypto/order-ticket/{symbol}")
def crypto_order_ticket(symbol: str, broker: BrokerClient = Depends(get_broker)):
    """Read product rules and quotes from the linked Delta environment."""
    from app.broker.delta.adapter import DeltaBrokerClient
    from app.services.copy_pricing import finite_number, _ticker_time

    if not isinstance(broker, DeltaBrokerClient):
        raise HTTPException(status_code=409, detail="Connect a Delta account to load its order ticket.")
    normalized = broker._symbol(symbol)
    if not normalized or not all(char.isalnum() or char in "-_" for char in normalized):
        raise HTTPException(status_code=400, detail="Invalid Delta product symbol.")
    try:
        product = broker.product_metadata(normalized)
        quote = broker.quote(normalized).get(normalized, {})
        ticker = quote.get("raw") or {}
        quotes = ticker.get("quotes") or {}
        quoted_at = _ticker_time(ticker.get("timestamp"))
        age = (datetime.now(timezone.utc) - quoted_at).total_seconds() if quoted_at else None
        tick = finite_number(product.get("tick_size"))
        contract_value = finite_number(product.get("contract_value"))
        currency = (product.get("quoting_asset") or {}).get("symbol")
        if (product.get("symbol") != normalized or ticker.get("symbol") != normalized
            or not product.get("id") or str(ticker.get("product_id")) != str(product["id"])
            or tick is None or tick <= 0 or contract_value is None or contract_value <= 0 or not currency):
            raise ValueError("Delta did not return matching product and quote data.")
        return {
            "symbol": normalized,
            "tickSize": format(Decimal(str(product["tick_size"])), "f"),
            "contractValue": contract_value,
            "contractUnitCurrency": product.get("contract_unit_currency"),
            "quoteCurrency": currency,
            "settlementCurrency": (product.get("settling_asset") or {}).get("symbol"),
            "linear": product.get("notional_type") == "vanilla",
            "tradable": product.get("state") == "live" and product.get("trading_status") == "operational",
            "fresh": age is not None and -5 <= age <= 60,
            "lastPrice": finite_number(ticker.get("close")),
            "bid": finite_number(quotes.get("best_bid")),
            "ask": finite_number(quotes.get("best_ask")),
        }
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Delta contract details or quotes are unavailable.") from exc


@router.get("/crypto/candles/{symbol}")
async def crypto_candles(
    symbol: str,
    interval: str = Query("60minute"),
    days: int = Query(30, ge=1, le=365),
):
    if interval not in VALID_INTERVALS:
        raise HTTPException(status_code=400, detail=f"Invalid interval. Use one of {VALID_INTERVALS}")
    try:
        from app.services.delta_market import candles

        rows = candles(symbol, interval=interval, days=days)
        return {"symbol": symbol, "interval": interval, "candles": rows}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/crypto/analysis/{symbol}")
def crypto_analysis(
    symbol: str,
    interval: str = Query("60minute"),
    days: int = Query(180, ge=1, le=365),
):
    """Public candles and five-check analysis from one Delta market snapshot."""
    if interval not in VALID_INTERVALS or interval == "10minute":
        raise HTTPException(status_code=400, detail="Unsupported Delta candle interval")
    try:
        from app.services.delta_market import candles

        rows = candles(symbol, interval=interval, days=days)
        if not rows:
            raise HTTPException(status_code=404, detail="No Delta candles available")
        return {**build_analysis_snapshot(rows, interval), "symbol": symbol,
                "interval": interval, "source": "Delta Exchange", "quote_currency": "USD"}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/option-chain/{symbol}")
async def get_option_chain_for_underlying(
    symbol: str,
    max_strikes: int = Query(15, ge=5, le=40, description="Nearest strikes each side of spot"),
    broker: BrokerClient = Depends(get_broker),
):
    """
    Option chain summary: total call OI, put OI, PCR for an index underlying (e.g. NIFTY, BANKNIFTY).
    """
    und = symbol.strip().upper().replace(" ", "")
    try:
        summary = build_option_chain_summary(broker, und, max_strikes=max_strikes)
        if (summary.get("strikes_used") or 0) == 0 and not summary.get("details"):
            raise HTTPException(
                status_code=404,
                detail="No option instruments found for this underlying. Use NIFTY, BANKNIFTY, etc.",
            )
        return summary
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/option-chain-table/{underlying}")
async def get_option_chain_table(
    underlying: str,
    expiry: Optional[str] = Query(None, description="Expiry date string, e.g. 2026-03-27"),
    max_strikes: int = Query(20, ge=5, le=50),
    broker: BrokerClient = Depends(get_broker),
):
    """Full option chain table: strikes with CE/PE LTP, OI, grouped side-by-side."""
    und = underlying.strip().upper().replace(" ", "")
    try:
        return build_option_chain_table(broker, und, expiry=expiry, max_strikes=max_strikes)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/quote/{symbol}")
async def get_quote(
    symbol: str,
    broker: BrokerClient = Depends(get_broker),
):
    """Get full quote for symbol (LTP, OHLC, volume, depth)."""
    normalized = normalize_symbol_for_broker(broker, symbol)
    try:
        data = broker.quote(normalized)
        if normalized in data:
            return data[normalized]
        raise HTTPException(status_code=404, detail="Symbol not found or no data")
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/quotes/batch")
async def get_quotes_batch(
    symbols: list[str],
    broker: BrokerClient = Depends(get_broker),
):
    """Get quotes for multiple symbols in a single Kite API call."""
    if not symbols or len(symbols) > 50:
        raise HTTPException(status_code=400, detail="Provide 1-50 symbols")
    normalized = [normalize_symbol_for_broker(broker, s) for s in symbols]
    try:
        data = broker.quote(normalized)
        return data or {}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/ohlc/{symbol}")
async def get_ohlc(
    symbol: str,
    broker: BrokerClient = Depends(get_broker),
):
    """Get OHLC and LTP for symbol."""
    normalized = normalize_symbol_for_broker(broker, symbol)
    try:
        data = broker.ohlc(normalized)
        if normalized in data:
            return data[normalized]
        raise HTTPException(status_code=404, detail="Symbol not found or no data")
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/ltp/{symbol}")
async def get_ltp(
    symbol: str,
    broker: BrokerClient = Depends(get_broker),
):
    """Get LTP for symbol."""
    normalized = normalize_symbol_for_broker(broker, symbol)
    try:
        data = broker.ltp(normalized)
        if normalized in data:
            return data[normalized]
        raise HTTPException(status_code=404, detail="Symbol not found or no data")
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/historical/{symbol}")
async def get_historical(
    symbol: str,
    interval: str = Query("day", description="minute, 3minute, 5minute, 10minute, 15minute, 30minute, 60minute, day"),
    from_date: Optional[str] = Query(None, description="yyyy-mm-dd or yyyy-mm-dd HH:MM:SS"),
    to_date: Optional[str] = Query(None, description="yyyy-mm-dd or yyyy-mm-dd HH:MM:SS"),
    days: int = Query(30, ge=1, le=365, description="Number of days if from_date/to_date not provided"),
    broker: BrokerClient = Depends(get_broker),
):
    """Get historical OHLC candles for symbol."""
    if interval not in VALID_INTERVALS:
        raise HTTPException(status_code=400, detail=f"Invalid interval. Use one of {VALID_INTERVALS}")
    normalized = normalize_symbol_for_broker(broker, symbol)
    token = get_instrument_token(broker, normalized)
    if not token and broker.broker_name == "delta" and hasattr(broker, "_product_id"):
        try:
            token = broker._product_id(normalized)
        except Exception:
            token = None
    if not token:
        raise HTTPException(status_code=404, detail="Symbol not found in instrument list")
    if to_date:
        to_dt = datetime.strptime(to_date[:19], "%Y-%m-%d %H:%M:%S") if " " in to_date else datetime.strptime(to_date, "%Y-%m-%d") + timedelta(hours=23, minutes=59)
    else:
        to_dt = datetime.now()
    if from_date:
        from_dt = datetime.strptime(from_date[:19], "%Y-%m-%d %H:%M:%S") if " " in from_date else datetime.strptime(from_date, "%Y-%m-%d")
    else:
        from_dt = to_dt - timedelta(days=days)
    if interval == "day":
        from_dt = from_dt.replace(hour=0, minute=0, second=0, microsecond=0)
        to_dt = to_dt.replace(hour=23, minute=59, second=59, microsecond=999999)
    else:
        if broker.broker_name != "delta":
            from_dt = from_dt.replace(hour=9, minute=15, second=0, microsecond=0)
            to_dt = to_dt.replace(hour=15, minute=30, second=0, microsecond=0)
    try:
        candles = broker.historical_data(token, from_dt, to_dt, interval)
        if candles:
            try:
                data_store.store_candles(token, interval, candles)
                data_store._log_fetch(
                    token, interval,
                    from_dt.strftime("%Y-%m-%d %H:%M:%S"),
                    to_dt.strftime("%Y-%m-%d %H:%M:%S"),
                    len(candles),
                )
            except Exception:
                _logger.debug("Failed to cache candles locally", exc_info=True)
        return {"symbol": normalized, "interval": interval, "candles": candles}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


def _is_public_crypto_symbol(symbol: str) -> bool:
    upper = symbol.upper()
    return upper.startswith("DELTA:") or upper in {
        "BTCUSD", "ETHUSD", "SOLUSD", "XAUTUSD", "PAXGUSD", "XRPUSD", "BNBUSD",
    }


@router.get("/smc/{symbol}")
async def get_smc_analysis(
    symbol: str,
    interval: str = Query("5minute", description="Candle interval for structure detection"),
    days: int = Query(180, ge=1, le=365, description="Lookback days"),
    broker: BrokerClient = Depends(get_broker),
):
    """
    Smart Money Concepts analysis: FVG, order blocks, BOS/CHoCH, liquidity sweeps,
    order-flow proxy, and composite BUY/SELL/WAIT signal.
    """
    if interval not in VALID_INTERVALS:
        raise HTTPException(status_code=400, detail=f"Invalid interval. Use one of {VALID_INTERVALS}")
    candles: list = []
    normalized = symbol
    if _is_public_crypto_symbol(symbol):
        try:
            from app.services.delta_market import candles as delta_candles

            candles = delta_candles(symbol, interval=interval, days=days)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    else:
        normalized = normalize_symbol_for_broker(broker, symbol)
        token = get_instrument_token(broker, normalized)
        if not token and broker.broker_name == "delta" and hasattr(broker, "_product_id"):
            try:
                token = broker._product_id(normalized)
            except Exception:
                token = None
        if not token:
            raise HTTPException(status_code=404, detail="Symbol not found in instrument list")
        to_dt = datetime.now()
        from_dt = to_dt - timedelta(days=days)
        if interval == "day":
            from_dt = from_dt.replace(hour=0, minute=0, second=0, microsecond=0)
            to_dt = to_dt.replace(hour=23, minute=59, second=59, microsecond=999999)
        elif broker.broker_name != "delta":
            from_dt = from_dt.replace(hour=9, minute=15, second=0, microsecond=0)
            to_dt = to_dt.replace(hour=15, minute=30, second=0, microsecond=0)
        try:
            candles = broker.historical_data(token, from_dt, to_dt, interval)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not candles:
        raise HTTPException(status_code=404, detail="No historical candles for SMC analysis")
    result = build_analysis_snapshot(candles, interval, continuous=_is_public_crypto_symbol(symbol) or broker.broker_name == "delta")
    result["symbol"] = normalized
    result["interval"] = interval
    return result


@router.get("/technicals/{symbol}")
async def get_technicals(
    symbol: str,
    broker: BrokerClient = Depends(get_broker),
):
    """Technical snapshot: sentiment meter, S/R pivots, candlestick patterns, SMA crossover, RSI."""
    normalized = normalize_symbol_for_broker(broker, symbol)
    token = get_instrument_token(broker, normalized)
    if not token and broker.broker_name == "delta" and hasattr(broker, "_product_id"):
        try:
            token = broker._product_id(normalized)
        except Exception:
            token = None
    if not token:
        raise HTTPException(status_code=404, detail="Symbol not found")
    to_dt = datetime.now()
    from_dt = to_dt - timedelta(days=90)
    from_dt = from_dt.replace(hour=0, minute=0, second=0, microsecond=0)
    to_dt = to_dt.replace(hour=23, minute=59, second=59, microsecond=999999)
    try:
        candles = broker.historical_data(token, from_dt, to_dt, "day")
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not candles:
        raise HTTPException(status_code=404, detail="No historical data")
    result = compute_technicals_snapshot(candles)
    result["symbol"] = normalized
    return result


@router.get("/instruments/search")
async def search_instruments(
    q: str = Query(..., min_length=1),
    exchange: Optional[str] = Query(None, description="NSE, BSE, NFO, etc. If None, search all"),
    limit: int = Query(20, ge=1, le=50),
    broker: BrokerClient = Depends(get_broker),
):
    """Search instruments (stocks, indices) by tradingsymbol or name. Multi-exchange when exchange is omitted."""
    if not q or len(q) < 2:
        return {"instruments": []}
    exchanges = ["DELTA"] if broker.broker_name == "delta" and not exchange else (["NSE", "BSE", "NFO"] if not exchange else [exchange])
    q_upper = q.upper()
    results = []
    for ex in exchanges:
        if len(results) >= limit:
            break
        try:
            instruments = broker.instruments(ex)
        except Exception:
            continue
        for inv in instruments:
            ts = (inv.get("tradingsymbol") or "").upper()
            name = (inv.get("name") or "").upper()
            if q_upper in ts or q_upper in name:
                results.append({
                    "instrument_token": inv.get("instrument_token"),
                    "tradingsymbol": inv.get("tradingsymbol"),
                    "exchange": inv.get("exchange"),
                    "name": inv.get("name"),
                    "key": f"{inv.get('exchange')}:{inv.get('tradingsymbol')}",
                })
                if len(results) >= limit:
                    break
    return {"instruments": results}


@router.get("/detail/{symbol}")
async def get_instrument_detail(
    symbol: str,
    broker: BrokerClient = Depends(get_broker),
):
    """Get full instrument detail: quote, OHLC, 52-week high/low (computed from 1Y daily data)."""
    normalized = normalize_symbol_for_broker(broker, symbol)
    token = get_instrument_token(broker, normalized)
    if not token and broker.broker_name == "delta" and hasattr(broker, "_product_id"):
        try:
            token = broker._product_id(normalized)
        except Exception:
            token = None
    if not token:
        raise HTTPException(status_code=404, detail="Symbol not found")
    to_dt = datetime.now()
    from_dt = to_dt - timedelta(days=365)
    from_dt = from_dt.replace(hour=0, minute=0, second=0, microsecond=0)
    to_dt = to_dt.replace(hour=23, minute=59, second=59, microsecond=999999)
    quote_data = {}
    week_52_high = None
    week_52_low = None
    try:
        data = broker.quote(normalized)
        if normalized in data:
            quote_data = dict(data[normalized])
    except Exception:
        pass
    try:
        candles = broker.historical_data(token, from_dt, to_dt, "day")
        if candles:
            highs = [c["high"] for c in candles]
            lows = [c["low"] for c in candles]
            week_52_high = max(highs) if highs else None
            week_52_low = min(lows) if lows else None
    except Exception:
        pass
    return {
        "symbol": normalized,
        "quote": quote_data,
        "week_52_high": week_52_high,
        "week_52_low": week_52_low,
    }


@router.post("/instruments/refresh")
async def refresh_instruments_cache(
    broker: BrokerClient = Depends(get_broker),
):
    """Force refresh instrument cache."""
    refresh_instruments(broker)
    return {"status": "ok"}


OPTION_EXCHANGES = ("NFO", "BFO", "MCX", "CDS")
UNDERLYING_INDEX_MAP = {
    "NIFTY": "NSE:NIFTY 50",
    "NIFTY50": "NSE:NIFTY 50",
    "NIFTY 50": "NSE:NIFTY 50",
    "BANKNIFTY": "NSE:NIFTY BANK",
    "BANKEX": "NSE:NIFTY BANK",
    "NIFTY BANK": "NSE:NIFTY BANK",
    "SENSEX": "BSE:SENSEX",
    "SENSEX50": "BSE:SENSEX",
    "FINNIFTY": "NSE:NIFTY FIN SERVICE",
    "MIDCPNIFTY": "NSE:NIFTY MIDCAP SELECT",
}

UNDERLYING_FILTER_ALIASES = {
    "BANKNIFTY": ("BANKEX", "BANKNIFTY"),
    "BANKEX": ("BANKEX",),
    "NIFTY": ("NIFTY",),
    "SENSEX50": ("SENSEX50",),
    "SENSEX": ("SENSEX", "SENSEX50"),
    "FINNIFTY": ("FINNIFTY",),
    "MIDCPNIFTY": ("MIDCPNIFTY",),
}


@router.get("/option-chain/search")
async def search_option_chain(
    q: str = Query(..., min_length=1),
    underlying: Optional[str] = Query(None, description="NIFTY, BANKNIFTY, SENSEX50, etc."),
    limit: int = Query(30, ge=1, le=100),
    broker: BrokerClient = Depends(get_broker),
):
    """
    Real-time option chain search by strike price.
    Returns CE/PE pairs with LTP for matching strikes.
    q can be strike (e.g. 23500) or partial symbol.
    """
    q_clean = q.strip()
    if not q_clean:
        return {"options": [], "underlying_ltp": None}

    q_upper = q_clean.upper()
    strike_str = "".join(c for c in q_clean if c.isdigit())
    strike_num = float(strike_str) if strike_str else None

    options_by_strike: dict[float, list[dict]] = {}
    seen_keys: set[str] = set()

    for ex in OPTION_EXCHANGES:
        try:
            instruments = broker.instruments(ex)
        except Exception:
            continue
        for inv in instruments:
            itype = (inv.get("instrument_type") or "").upper()
            if itype not in ("CE", "PE"):
                continue
            ts = inv.get("tradingsymbol") or ""
            name = (inv.get("name") or "").upper()
            strike = inv.get("strike")
            try:
                strike_f = float(strike) if strike is not None else None
            except (TypeError, ValueError):
                strike_f = None

            if underlying:
                und_upper = underlying.upper().replace(" ", "")
                aliases = UNDERLYING_FILTER_ALIASES.get(und_upper, (und_upper,))
                if not any(a in name for a in aliases) and not any(a in ts.upper() for a in aliases):
                    continue

            matched = False
            if strike_num is not None and strike_f is not None:
                if str(int(strike_f)) == strike_str or str(strike_f) == strike_str:
                    matched = True
                elif strike_str in str(int(strike_f)):
                    matched = True
            if not matched and (q_upper in ts.upper() or q_upper in name):
                matched = True

            if not matched:
                continue

            key = f"{inv.get('exchange')}:{ts}"
            if key in seen_keys:
                continue
            seen_keys.add(key)

            opt = {
                "tradingsymbol": ts,
                "exchange": inv.get("exchange"),
                "name": inv.get("name"),
                "strike": strike_f,
                "instrument_type": itype,
                "expiry": str(inv.get("expiry", "")),
                "key": key,
            }
            if strike_f is not None:
                options_by_strike.setdefault(strike_f, []).append(opt)
            else:
                options_by_strike.setdefault(0, []).append(opt)

            if len(seen_keys) >= limit * 2:
                break
        if len(seen_keys) >= limit * 2:
            break

    all_opts = []
    for strike_f in sorted(options_by_strike.keys()):
        for o in options_by_strike[strike_f]:
            all_opts.append(o)
        if len(all_opts) >= limit:
            break
    all_opts = all_opts[:limit]

    keys = [o["key"] for o in all_opts]
    ltp_map = {}
    underlying_ltp = None

    if keys:
        try:
            data = broker.quote(keys)
            for k, v in (data or {}).items():
                if isinstance(v, dict) and "last_price" in v:
                    ltp_map[k] = v["last_price"]
        except Exception:
            pass

    und_to_try = underlying or (all_opts[0]["name"] if all_opts else None)
    if und_to_try:
        norm = UNDERLYING_INDEX_MAP.get(und_to_try.upper().replace(" ", ""))
        if norm:
            try:
                qd = broker.quote(norm)
                if norm in (qd or {}):
                    underlying_ltp = qd[norm].get("last_price")
            except Exception:
                pass

    for o in all_opts:
        o["ltp"] = ltp_map.get(o["key"])
        if underlying_ltp is not None and o.get("strike") is not None:
            s = o["strike"]
            if o["instrument_type"] == "CE":
                o["moneyness"] = "ITM" if s < underlying_ltp else ("ATM" if abs(s - underlying_ltp) < 50 else "OTM")
            else:
                o["moneyness"] = "ITM" if s > underlying_ltp else ("ATM" if abs(s - underlying_ltp) < 50 else "OTM")
        else:
            o["moneyness"] = None

    return {
        "options": all_opts,
        "underlying_ltp": underlying_ltp,
    }


# ---------- Option legs resolver (batch) ----------

class LegSpec(BaseModel):
    type: str  # "CE" or "PE"
    strike_offset: int  # in strike intervals from ATM (0 = ATM)
    quantity: int = 1

class ResolveLegsRequest(BaseModel):
    underlying: str  # "NIFTY", "BANKNIFTY", etc.
    legs: List[LegSpec]

@router.post("/option-legs/resolve")
async def resolve_option_legs(
    body: ResolveLegsRequest,
    broker: BrokerClient = Depends(get_broker),
):
    """Resolve strategy legs to concrete tradingsymbols + LTPs in one call."""
    und = body.underlying.upper().replace(" ", "")

    # Get spot price
    index_key = UNDERLYING_INDEX_MAP.get(und)
    if not index_key:
        raise HTTPException(status_code=400, detail=f"Unknown underlying: {und}")
    try:
        qd = broker.quote(index_key)
        spot = qd.get(index_key, {}).get("last_price")
        if not spot:
            raise HTTPException(status_code=400, detail="Could not fetch spot price")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

    interval = get_strike_interval(und) or 50
    atm = atm_strike(spot, und)
    lot_size = get_lot_size(und)

    # Compute desired strikes
    desired: list[dict] = []
    for leg in body.legs:
        strike = atm + leg.strike_offset * interval
        desired.append({
            "strike": strike,
            "type": leg.type.upper(),
            "quantity": leg.quantity,
        })

    # Find matching instruments from broker
    aliases = UNDERLYING_FILTER_ALIASES.get(und, (und,))
    candidates: list[dict] = []
    for ex in OPTION_EXCHANGES:
        try:
            instruments = broker.instruments(ex)
        except Exception:
            continue
        for inv in instruments:
            itype = (inv.get("instrument_type") or "").upper()
            if itype not in ("CE", "PE"):
                continue
            name = (inv.get("name") or "").upper()
            if not any(a in name for a in aliases):
                continue
            candidates.append(inv)

    # Find nearest expiry
    from datetime import date as _date
    today = _date.today()
    expiries = sorted(set(
        str(c.get("expiry", ""))
        for c in candidates
        if c.get("expiry") and str(c["expiry"]) >= today.isoformat()
    ))
    nearest_exp = expiries[0] if expiries else None

    # Match legs to instruments
    result_legs: list[dict] = []
    quote_keys: list[str] = []
    for d in desired:
        match = None
        for c in candidates:
            if (
                str(c.get("expiry")) == nearest_exp
                and (c.get("instrument_type") or "").upper() == d["type"]
            ):
                try:
                    s = float(c.get("strike", 0))
                except (TypeError, ValueError):
                    continue
                if s == d["strike"]:
                    match = c
                    break
        if match:
            key = f"{match.get('exchange')}:{match.get('tradingsymbol')}"
            quote_keys.append(key)
            result_legs.append({
                "tradingsymbol": match.get("tradingsymbol"),
                "exchange": match.get("exchange"),
                "key": key,
                "strike": d["strike"],
                "type": d["type"],
                "quantity": d["quantity"],
                "expiry": str(match.get("expiry", "")),
                "lot_size": lot_size,
                "ltp": None,
            })
        else:
            result_legs.append({
                "tradingsymbol": None,
                "exchange": None,
                "key": None,
                "strike": d["strike"],
                "type": d["type"],
                "quantity": d["quantity"],
                "expiry": nearest_exp,
                "lot_size": lot_size,
                "ltp": None,
            })

    # Batch quote
    if quote_keys:
        try:
            qdata = broker.quote(quote_keys)
            for leg in result_legs:
                if leg["key"] and leg["key"] in (qdata or {}):
                    leg["ltp"] = qdata[leg["key"]].get("last_price")
        except Exception:
            pass

    return {
        "underlying": und,
        "spot": spot,
        "atm_strike": atm,
        "strike_interval": interval,
        "lot_size": lot_size,
        "nearest_expiry": nearest_exp,
        "legs": result_legs,
    }
