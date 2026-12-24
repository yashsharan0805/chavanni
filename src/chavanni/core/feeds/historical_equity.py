"""Historical NSE/BSE equity, ETF, and SGB EOD price backfill via Yahoo Finance chart API."""

from __future__ import annotations

import math
import sqlite3
from collections.abc import Collection, Mapping
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import httpx

from chavanni.core.clock import IST, today_ist
from chavanni.core.db.connect import write_tx
from chavanni.core.feeds.lookups import PER_HOLDING_LOOKUPS_KEY, per_holding_lookups_enabled
from chavanni.core.ledger.isin_history import instrument_group_ids
from chavanni.core.ledger.scope import instruments_that_matter

YAHOO_CHART_URL = (
    "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
    "?period1={period1}&period2={period2}&interval=1d&events=split"
)
# Generic User-Agent, as for NPS NAVs. Yahoo answers one that claims to be Chrome with HTTP 429.
HEADERS = {
    "User-Agent": "Mozilla/5.0",
    "Accept": "application/json,text/plain,*/*",
}
# A longer time without any price is a gap: exchange holidays are never this long.
HISTORY_GAP_DAYS = 15
_BHAVCOPY_SOURCES = ("nse_bhavcopy", "bse_bhavcopy")


class HistoryUnavailableError(RuntimeError):
    """Yahoo Finance answered none of the requests, so no price history could be loaded."""


def _yahoo_splits(entry: dict) -> dict[date, float]:
    """Yahoo's splits and bonuses: ex-date -> units after for one unit before."""
    splits: dict[date, float] = {}
    raw_splits = ((entry.get("events") or {}).get("splits") or {})
    if isinstance(raw_splits, dict):
        for sdata in raw_splits.values():
            if not isinstance(sdata, dict):
                continue
            ts = sdata.get("date")
            num = sdata.get("numerator")
            den = sdata.get("denominator")
            if ts is None or num is None or den is None:
                continue
            try:
                num_f = float(num)
                den_f = float(den)
            except (TypeError, ValueError):
                continue
            if not (math.isfinite(num_f) and math.isfinite(den_f) and num_f > 0 and den_f > 0):
                continue
            ex_d = datetime.fromtimestamp(int(ts), tz=IST).date()
            splits[ex_d] = splits.get(ex_d, 1.0) * num_f / den_f
    return splits


def _parse_yahoo_chart(
    payload: dict, recorded_splits: Mapping[date, float]
) -> tuple[list[tuple[date, Decimal]], list[date]]:
    """Closes as they were traded, and the days of the splits that Yahoo adjusts them for.

    Yahoo lists one event for a split and a bonus on the same day but adjusts for both, so the
    actions recorded for that day count when they give more units.
    """
    result = (payload.get("chart") or {}).get("result") or []
    if not result:
        return [], []
    entry = result[0]
    timestamps = entry.get("timestamp") or []
    closes = ((entry.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    splits = {
        day: max(factor, recorded_splits.get(day, 0.0))
        for day, factor in _yahoo_splits(entry).items()
    }

    out_by_date: dict[date, Decimal] = {}
    for ts, close in zip(timestamps, closes, strict=False):
        if ts is None or close is None:
            continue
        try:
            close_f = float(close)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(close_f) or close_f <= 0:
            continue
        d = datetime.fromtimestamp(int(ts), tz=IST).date()
        # Reverse Yahoo's backward split adjustment so prices match pre-split units in FIFO replay
        unadj = close_f
        for ex_d, factor in splits.items():
            if d < ex_d:
                unadj *= factor
        if math.isfinite(unadj) and unadj > 0:
            out_by_date[d] = Decimal(str(round(unadj, 2)))

    return sorted(out_by_date.items()), sorted(splits)


def _recorded_splits(conn: sqlite3.Connection, ids: Collection[int]) -> dict[date, float]:
    """The recorded splits and bonuses of a share: ex-date -> units after for one unit before."""
    factors: dict[date, float] = {}
    for r in conn.execute(
        "SELECT action_kind, ex_date, ratio_num, ratio_den FROM corporate_actions "
        "WHERE retired_at IS NULL AND action_kind IN ('SPLIT', 'BONUS') "
        f"AND instrument_id IN ({','.join('?' for _ in ids)})",
        tuple(ids),
    ):
        try:
            day = date.fromisoformat(str(r["ex_date"])[:10])
            ratio = float(r["ratio_num"]) / float(r["ratio_den"])
        except (ValueError, ZeroDivisionError):
            continue
        factors[day] = factors.get(day, 1.0) * (ratio if r["action_kind"] == "SPLIT" else 1 + ratio)
    return factors


def _own_prices(conn: sqlite3.Connection, ids: Collection[int]) -> list[tuple[date, Decimal]]:
    """Prices of the user's own trades and statement balances of a share, by day."""
    out: list[tuple[date, Decimal]] = []
    for r in conn.execute(
        f"""
        SELECT le.trade_date, le.amount, le.quantity FROM ledger_events le
        WHERE le.event_type IN ('BUY', 'SELL', 'OPENING_LOT')
          AND le.instrument_id IN ({','.join('?' for _ in ids)})
          AND NOT EXISTS (
              SELECT 1 FROM ledger_events rev
              WHERE rev.event_type = 'REVERSAL' AND rev.related_event_id = le.id
          )
        """,
        tuple(ids),
    ):
        try:
            day = date.fromisoformat(str(r["trade_date"])[:10])
            out.append((day, Decimal(str(r["amount"])) / abs(Decimal(str(r["quantity"])))))
        except (ValueError, ArithmeticError):
            continue
    return sorted(out)


def _believable_prices(
    prices: list[tuple[date, Decimal]],
    yahoo_splits: list[date],
    recorded_splits: Collection[date],
    own_prices: list[tuple[date, Decimal]],
    *,
    isin_current_on: date | None,
) -> list[tuple[date, Decimal]]:
    """Leave out the days when a split makes Yahoo's prices wrong for this share's units.

    - Before a split that Yahoo reports too small or not at all: the user's own price of that time
      is then far above the close.
    - From the first split after the last trade, unless it is recorded or a price file had this ISIN
      since (`isin_current_on`): a split gives a share a new ISIN, and the ticker follows that one.
    """
    splits = sorted({*yahoo_splits, *recorded_splits})
    if not splits:
        return prices
    closes = dict(prices)
    unlisted = max(set(recorded_splits) - set(yahoo_splits), default=date.min)
    right_since: date | None = None  # an own price that fits: every split after it is right
    wrong: list[date] = []
    for day, own in own_prices:
        near = next((closes[d] for n in range(5) if (d := day - timedelta(days=n)) in closes), None)
        if near is None or own <= 0:
            continue
        # Half as much again is surely not a day's price move. Less is enough when a recorded
        # split or bonus is missing from Yahoo's list and can explain it.
        if own > near * Decimal("1.2" if day < unlisted else "1.5"):
            wrong.append(day)
        elif right_since is None:
            right_since = day
    start = max(
        (s for s in splits for day in wrong if day < s and (right_since is None or s <= right_since)),
        default=date.min,
    )
    end = date.max
    if own_prices:
        last_trade = own_prices[-1][0]
        end = next(
            (
                s
                for s in splits
                if s > last_trade
                and s not in recorded_splits
                and (isin_current_on is None or isin_current_on < s)
            ),
            date.max,
        )
    return [(d, px) for d, px in prices if start <= d < end]


def _has_history_gap(first_trade: date, price_days: Collection[date]) -> bool:
    """Whether a time after the first trade has no price: no history, or prices of only a few days."""
    known = first_trade
    for day in sorted(price_days):
        if (day - known).days > HISTORY_GAP_DAYS:
            return True
        known = max(known, day)
    return not price_days


def sync_historical_equity_prices(
    conn: sqlite3.Connection,
    http: httpx.Client | None = None,
    *,
    only_gaps: bool = False,
    as_of: date | None = None,
    instrument_ids: set[int] | list[int] | tuple[int, ...] | None = None,
) -> dict[str, object]:
    """Backfill historical daily closes for held equities, ETFs, and SGBs.

    Yahoo Finance is asked about one ticker at a time, so it learns what is held. Nothing is sent
    when the `per_holding_lookups_enabled` setting is off. `only_gaps` skips a share whose stored
    prices already cover the time since its first trade.

    Raises `HistoryUnavailableError` when every request failed, so the job isn't shown as done.
    """
    today = as_of or today_ist()
    matter = instruments_that_matter(conn).priced
    allowed = {int(i) for i in instrument_ids} if instrument_ids is not None else None
    held = [
        r
        for r in conn.execute(
            """
            SELECT i.id, i.isin, i.ticker, i.exchange, MIN(le.trade_date) AS first_trade
            FROM instruments i
            JOIN ledger_events le ON le.instrument_id = i.id
            WHERE i.kind IN ('equity', 'etf', 'sgb')
              AND i.ticker IS NOT NULL AND trim(i.ticker) != ''
            GROUP BY i.id, i.isin, i.ticker, i.exchange
            """
        )
        if int(r["id"]) in matter and (allowed is None or int(r["id"]) in allowed)
    ]

    if not held:
        return {
            "held_instruments": 0,
            "synced_instruments": 0,
            "prices_upserted": 0,
            "failed_tickers": [],
        }

    if not per_holding_lookups_enabled(conn):
        return {
            "held_instruments": len(held),
            "synced_instruments": 0,
            "prices_upserted": 0,
            "failed_tickers": [],
            "skipped": f"Per-holding lookups are off ({PER_HOLDING_LOOKUPS_KEY} = false); "
            "Yahoo Finance was not asked about any ticker.",
        }

    held_ids = [int(r["id"]) for r in held]
    existing_bhav_dates = {
        (int(r["instrument_id"]), str(r["as_of"]))
        for r in conn.execute(
            f"SELECT instrument_id, as_of FROM prices WHERE source IN {_BHAVCOPY_SOURCES} "
            f"AND instrument_id IN ({','.join('?' for _ in held_ids)})",
            tuple(held_ids),
        ).fetchall()
    }

    own_client = http is None
    client = http or httpx.Client(timeout=20.0, follow_redirects=True, headers=HEADERS)
    synced_instruments = 0
    prices_upserted = 0
    failed_tickers: list[str] = []
    errored_instruments: list[int] = []
    asked = 0

    period2 = int(datetime.combine(today + timedelta(days=1), datetime.min.time(), tzinfo=UTC).timestamp())

    try:
        for r in held:
            inst_id = int(r["id"])
            ticker = str(r["ticker"]).strip().upper()
            group = instrument_group_ids(conn, inst_id)
            price_days: set[date] = set()
            isin_current_on: date | None = None if r["isin"] else date.max
            for p in conn.execute(
                f"SELECT as_of, source FROM prices WHERE instrument_id IN ({','.join('?' for _ in group)})",
                group,
            ):
                day = date.fromisoformat(str(p["as_of"])[:10])
                price_days.add(day)
                if p["source"] in _BHAVCOPY_SOURCES and (
                    isin_current_on is None or day > isin_current_on
                ):
                    isin_current_on = day

            try:
                first_trade = date.fromisoformat(str(r["first_trade"])[:10])
                start_d = first_trade - timedelta(days=7)
            except ValueError:
                first_trade = start_d = today - timedelta(days=365 * 5)
            if only_gaps and not _has_history_gap(first_trade, price_days):
                continue
            asked += 1
            period1 = int(datetime.combine(start_d, datetime.min.time(), tzinfo=UTC).timestamp())

            exch = str(r["exchange"] or "NSE").strip().upper()
            suffixes = (".BO", ".NS") if exch == "BSE" else (".NS", ".BO")

            recorded_splits = _recorded_splits(conn, group)
            parsed: list[tuple[date, Decimal]] = []
            splits: list[date] = []
            had_network_error = False
            for suf in suffixes:
                sym = ticker if ("." in ticker) else f"{ticker}{suf}"
                url = YAHOO_CHART_URL.format(symbol=sym, period1=period1, period2=period2)
                try:
                    resp = client.get(url)
                    if resp.status_code != 200:
                        if resp.status_code in (401, 403, 429) or resp.status_code >= 500:
                            had_network_error = True
                        continue
                    parsed, splits = _parse_yahoo_chart(resp.json(), recorded_splits)
                    if parsed:
                        break
                except Exception:
                    had_network_error = True
                    continue

            if not parsed:
                failed_tickers.append(ticker)
                if had_network_error:
                    errored_instruments.append(inst_id)
                continue

            believable = _believable_prices(
                parsed,
                splits,
                recorded_splits,
                _own_prices(conn, group),
                isin_current_on=isin_current_on,
            )
            batch = [
                (inst_id, d.isoformat(), str(px))
                for d, px in believable
                if (inst_id, d.isoformat()) not in existing_bhav_dates
            ]
            kept = {d for d, _px in believable}
            left_out = [(inst_id, d.isoformat()) for d, _px in parsed if d not in kept]
            if batch or left_out:
                with write_tx(conn):
                    # A price stored before the split was known is wrong too.
                    conn.executemany(
                        "DELETE FROM prices WHERE instrument_id = ? AND as_of = ? "
                        "AND source = 'yahoo_historical'",
                        left_out,
                    )
                    conn.executemany(
                        """
                        INSERT INTO prices (instrument_id, as_of, source, price, currency)
                        VALUES (?, ?, 'yahoo_historical', ?, 'INR')
                        ON CONFLICT(instrument_id, as_of, source) DO UPDATE SET price = excluded.price
                        """,
                        batch,
                    )
                prices_upserted += len(batch)
            synced_instruments += 1
    finally:
        if own_client:
            client.close()

    if asked and len(errored_instruments) == asked:
        shares = "the share" if asked == 1 else f"any of the {asked} shares"
        raise HistoryUnavailableError(
            f"Yahoo Finance gave no price history for {shares} it was asked about. "
            "Chavanni tries again at the next sync."
        )
    return {
        "held_instruments": len(held),
        "synced_instruments": synced_instruments,
        "prices_upserted": prices_upserted,
        "failed_tickers": failed_tickers,
        "errored_instruments": errored_instruments,
    }
