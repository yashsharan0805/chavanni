"""Free Nifty 50 benchmark index historical close sync (mfapi.in TRI primary, Yahoo fallback)."""

from __future__ import annotations

import math
import sqlite3
from datetime import datetime
from decimal import Decimal, InvalidOperation

import httpx

from chavanni.core.clock import IST
from chavanni.core.db.connect import write_tx
from chavanni.core.feeds.historical_equity import HEADERS

MFAPI_NIFTY50_URL = "https://api.mfapi.in/mf/120716"  # UTI Nifty 50 Index Fund - Direct Growth (TRI proxy)
NIFTY_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/%5ENSEI?range=10y&interval=1d"


def _parse_benchmark_payload(payload: dict) -> tuple[list[tuple[str, str]], str]:
    """Parse either mfapi.in MF NAV JSON or Yahoo chart JSON into [(iso_date, price_str), ...]."""
    raw_data = payload.get("data")
    if isinstance(raw_data, list) and raw_data:
        rows: list[tuple[str, str]] = []
        for entry in raw_data:
            if not isinstance(entry, dict):
                continue
            d_raw = str(entry.get("date") or "").strip()
            nav_raw = str(entry.get("nav") or "").strip()
            if not d_raw or not nav_raw:
                continue
            try:
                parsed_d = datetime.strptime(d_raw, "%d-%m-%Y").date().isoformat()
                px = Decimal(nav_raw)
            except (ValueError, InvalidOperation):
                continue
            if px.is_finite() and px > Decimal("0"):
                rows.append((parsed_d, str(px.quantize(Decimal("0.0001")))))
        if rows:
            return rows, "mfapi_nifty50_tri"

    result = (payload.get("chart") or {}).get("result") or []
    if result:
        timestamps = result[0].get("timestamp") or []
        closes = ((result[0].get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
        y_rows: list[tuple[str, str]] = []
        for ts, close in zip(timestamps, closes, strict=False):
            if ts is None or close is None:
                continue
            try:
                close_f = float(close)
            except (TypeError, ValueError):
                continue
            if not math.isfinite(close_f) or close_f <= 0:
                continue
            d = datetime.fromtimestamp(int(ts), tz=IST).date().isoformat()
            px = Decimal(str(round(close_f, 2)))
            y_rows.append((d, str(px)))
        if y_rows:
            return y_rows, "yahoo_nse"

    return [], "unknown"


def sync_nifty_benchmark(
    conn: sqlite3.Connection,
    http: httpx.Client | None = None,
) -> dict[str, object]:
    """Ensure BENCHMARK:NIFTY50 instrument exists and sync daily Nifty 50 TRI proxy closes."""
    own_client = http is None
    client = http or httpx.Client(timeout=30.0, follow_redirects=True, headers=HEADERS)
    rows: list[tuple[str, str]] = []
    source_used = "mfapi_nifty50_tri"
    last_exc: Exception | None = None

    try:
        for url in (MFAPI_NIFTY50_URL, NIFTY_CHART_URL):
            try:
                resp = client.get(url)
                resp.raise_for_status()
                payload = resp.json()
                parsed_rows, parsed_src = _parse_benchmark_payload(payload)
                if parsed_rows:
                    rows = parsed_rows
                    source_used = parsed_src
                    break
            except Exception as exc:
                last_exc = exc
                continue
    finally:
        if own_client:
            client.close()

    if not rows:
        if last_exc is not None:
            raise last_exc
        return {"prices_upserted": 0, "source": source_used, "data_date": None}

    with write_tx(conn):
        row = conn.execute(
            "SELECT id FROM instruments WHERE kind = 'benchmark' AND ticker = 'NIFTY50'"
        ).fetchone()
        if row is None:
            cur = conn.execute(
                """
                INSERT INTO instruments (kind, ticker, exchange, name, currency)
                VALUES ('benchmark', 'NIFTY50', 'NSE', 'Nifty 50 TRI Proxy', 'INR')
                """
            )
            bench_id = int(cur.lastrowid)
        else:
            bench_id = int(row["id"])

        # Remove benchmark prices from other sources (e.g., index-point Yahoo closes vs TRI NAVs)
        # so cumulative returns never mix incomparable price scales.
        conn.execute(
            "DELETE FROM prices WHERE instrument_id = ? AND source != ?",
            (bench_id, source_used),
        )
        conn.executemany(
            """
            INSERT INTO prices (instrument_id, as_of, source, price, currency)
            VALUES (?, ?, ?, ?, 'INR')
            ON CONFLICT(instrument_id, as_of, source) DO UPDATE SET
                price = excluded.price
            """,
            [(bench_id, d, source_used, px) for d, px in rows],
        )

    return {"prices_upserted": len(rows), "source": source_used, "data_date": max(d for d, _ in rows)}
