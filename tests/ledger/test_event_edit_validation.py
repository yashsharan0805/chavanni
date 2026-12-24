"""Review fixes for event edit validation (#74).

Every test here reproduces a finding from the two reviews of PR #102 (head 48e7fc8).
"""

from __future__ import annotations

import json
import random
import re
from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from chavanni.core.config import Config
from chavanni.core.db.connect import connect_rw
from chavanni.core.db.migrate import migrate
from chavanni.core.seed_demo import seed_demo_data
from chavanni.web.app import create_app
from chavanni.web.auth import create_session, session_cookie_name

ORIGIN = {"Origin": "https://localhost"}
PAN = "ABCDE1234F"


@pytest.fixture
def demo(tmp_path: Path):
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "cfg")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    conn = connect_rw(cfg.db_path)
    seed_demo_data(conn)
    sess = create_session(conn, scope="full")
    client = TestClient(create_app(cfg), base_url="https://localhost")
    client.cookies.set(session_cookie_name(cfg), sess.session_id)
    with client:
        yield cfg, conn, client
    conn.close()


def _rows(conn) -> int:
    return int(conn.execute("SELECT COUNT(*) FROM ledger_events").fetchone()[0])


def _active_id(conn, event_type: str) -> int:
    row = conn.execute(
        """
        SELECT le.id FROM ledger_events le
        WHERE le.event_type = ?
          AND NOT EXISTS (
              SELECT 1 FROM ledger_events r
              WHERE r.event_type = 'REVERSAL' AND r.related_event_id = le.id
          )
        ORDER BY le.id ASC LIMIT 1
        """,
        (event_type,),
    ).fetchone()
    assert row is not None, event_type
    return int(row["id"])


def _manual(client: TestClient, **overrides: object) -> int:
    body: dict[str, object] = {
        "pan": PAN,
        "account_institution": "Manual Test",
        "account_external_id": "EDIT-VALIDATION",
        "kind": "equity",
        "isin": "INE467B01029",
        "name": "TCS Ltd",
        "event_type": "BUY",
        "trade_date": "2025-01-10",
        "quantity": "10",
        "price": "100",
        "amount": "1000.00",
        "fees": "0",
    }
    body.update(overrides)
    r = client.post("/api/manual-events", json=body, headers=ORIGIN)
    assert r.status_code == 200, r.text
    return int(r.json()["event_id"])


def _patch(client: TestClient, event_id: int, body: dict[str, object]):
    return client.patch(f"/api/events/{event_id}", json=body, headers=ORIGIN)


# --------------------------------------------------------------------------------------
# Large/tiny numbers, bounds and no arithmetic 500s
# --------------------------------------------------------------------------------------


def test_patch_large_or_tiny_numbers_are_400_and_overview_stays_up(demo) -> None:
    _cfg, conn, client = demo
    buy = _active_id(conn, "BUY")
    before = _rows(conn)

    bad_bodies = [
        {"amount": "1000000000000000000000000", "quantity": "1"},
        {"quantity": "0.000000000000000000001", "amount": "10000"},
        {"amount": "123456789012345678901234567890", "price": "1"},
        {"amount": "1000000000000000"},  # 16 integer digits
        {"amount": "1.123456789"},  # 9 decimal places
        {"amount": "999999999999999", "quantity": "0.00000001"},  # derived price too large
    ]
    for body in bad_bodies:
        r = _patch(client, buy, body)
        assert r.status_code == 400, (body, r.status_code, r.text)
        assert r.json()["detail"]
        assert _rows(conn) == before
        ov = client.get("/api/overview")
        assert ov.status_code == 200, ov.text

    # Exactly at the bounds is accepted (15 integer digits, 8 decimal places).
    r = _patch(
        client, buy, {"quantity": "1", "amount": "100000000000000", "price": "100000000000000"}
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert Decimal(body["amount"]) == Decimal("100000000000000")
    assert _rows(conn) == before + 2
    assert client.get("/api/overview").status_code == 200

    # A fresh event can take exactly 8 decimal places.
    ev = _manual(client)
    r = _patch(client, ev, {"fees": "0.12345678"})
    assert r.status_code == 200, r.text
    row = conn.execute("SELECT fees FROM ledger_events WHERE id = ?", (r.json()["id"],)).fetchone()
    assert row["fees"] == "0.12345678"


# --------------------------------------------------------------------------------------
# Plain ASCII decimals only
# --------------------------------------------------------------------------------------


def test_patch_rejects_underscores_unicode_whitespace_and_commas(demo) -> None:
    _cfg, conn, client = demo
    buy = _active_id(conn, "BUY")
    before = _rows(conn)

    cases: list[tuple[str, str, str]] = [
        ("1_0e5", "exponent"),
        ("1e1_0", "exponent"),
        ("1_0e50", "exponent"),
        ("1e5", "exponent"),
        ("1E+5", "exponent"),
        ("1_000", "underscores"),
        ("१२३४५", "ASCII"),
        ("١٢٣٤٥.٥٠", "ASCII"),
        ("１２３４", "ASCII"),
        ("1 000", "spaces"),
        (" 12 .5 ", "spaces"),
        ("12,34", "commas"),
        ("NaN", "finite"),
        ("Infinity", "finite"),
        ("-Infinity", "finite"),
        ("abc", "number"),
    ]
    for raw, needle in cases:
        r = _patch(client, buy, {"amount": raw})
        assert r.status_code == 400, (raw, r.status_code, r.text)
        assert needle in r.json()["detail"], (raw, r.json()["detail"])
        assert _rows(conn) == before

    # Empty values are not plain decimals either.
    for field in ("amount", "quantity", "price", "fees"):
        r = _patch(client, buy, {field: ""})
        assert r.status_code == 400, (field, r.text)
        assert "number" in r.json()["detail"]
        assert _rows(conn) == before

    # Leading/trailing whitespace is trimmed.
    r = _patch(client, buy, {"fees": " 12.50 "})
    assert r.status_code == 200, r.text
    assert _rows(conn) == before + 2


def test_patch_normalizes_negative_zero_in_storage_and_response(demo) -> None:
    _cfg, conn, client = demo
    buy = _active_id(conn, "BUY")

    r = _patch(client, buy, {"amount": "-0", "fees": "-0.00"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["amount"] == "0.00"
    assert body["fees"] == "0.00"
    assert body["price"] == "0.00"
    row = conn.execute(
        "SELECT quantity, price, amount, fees FROM ledger_events WHERE id = ?", (body["id"],)
    ).fetchone()
    for field in ("price", "amount", "fees"):
        assert row[field] == "0", (field, row[field])
        assert "-" not in str(row[field])
    assert "-" not in body["quantity"] and "-" not in body["price"]

    r = _patch(client, body["id"], {"price": "-0.00"})
    assert r.status_code == 200, r.text
    body2 = r.json()
    assert body2["amount"] == "0.00" and body2["price"] == "0.00"
    row2 = conn.execute(
        "SELECT price, amount FROM ledger_events WHERE id = ?", (body2["id"],)
    ).fetchone()
    assert row2["price"] == "0" and row2["amount"] == "0"


def test_unquoted_nan_and_infinity_json_literals_return_4xx(demo) -> None:
    _cfg, conn, client = demo
    buy = _active_id(conn, "BUY")
    before = _rows(conn)
    headers = {**ORIGIN, "Content-Type": "application/json"}
    for raw in (
        b'{"amount": NaN}',
        b'{"amount": Infinity}',
        b'{"fees": -Infinity}',
    ):
        r = client.patch(f"/api/events/{buy}", content=raw, headers=headers)
        assert 400 <= r.status_code < 500, (raw, r.status_code, r.text)
        r.json()  # Error response is valid JSON, never a serialization crash.
        assert _rows(conn) == before


# --------------------------------------------------------------------------------------
# acquired_on and trade_date
# --------------------------------------------------------------------------------------


def test_blank_acquired_on_on_buy_is_rejected_and_does_not_clear_knowledge(demo) -> None:
    _cfg, conn, client = demo
    buy = _active_id(conn, "BUY")
    before = _rows(conn)
    ev_before = next(e for e in client.get("/api/events").json() if e["id"] == buy)
    assert ev_before["acquired_known"] is True

    for blank in ("", "   "):
        r = _patch(client, buy, {"acquired_on": blank})
        assert r.status_code == 400, (blank, r.text)
        assert "purchase date" in r.json()["detail"]
        assert _rows(conn) == before
        ev_after = next(e for e in client.get("/api/events").json() if e["id"] == buy)
        assert ev_after["id"] == buy
        assert ev_after["acquired_known"] is True
        assert ev_after["quality_reasons"] == []


def test_acquired_on_and_trade_date_require_strict_iso_and_store_isoformat(demo) -> None:
    _cfg, conn, client = demo
    transfer = _active_id(conn, "TRANSFER_IN")
    before = _rows(conn)

    for raw in ("20200115", "2020-W03-1"):
        r = _patch(client, transfer, {"acquired_on": raw})
        assert r.status_code == 400, (raw, r.text)
        assert "YYYY-MM-DD" in r.json()["detail"]
        assert _rows(conn) == before

        r = _patch(client, transfer, {"trade_date": raw})
        assert r.status_code == 400, (raw, r.text)
        assert "YYYY-MM-DD" in r.json()["detail"]
        assert _rows(conn) == before

    r = _patch(client, transfer, {"acquired_on": "2020-01-15"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["acquired_on"] == "2020-01-15"
    detail = json.loads(
        conn.execute("SELECT detail FROM ledger_events WHERE id = ?", (body["id"],)).fetchone()[
            "detail"
        ]
    )
    assert detail["original_acq_date"] == "2020-01-15"


# --------------------------------------------------------------------------------------
# No-op PATCH
# --------------------------------------------------------------------------------------


def test_noop_patch_appends_no_rows_and_returns_event_unchanged(demo) -> None:
    _cfg, conn, client = demo
    buy = _active_id(conn, "BUY")
    before = _rows(conn)
    orig = next(e for e in client.get("/api/events").json() if e["id"] == buy)

    r = _patch(client, buy, {})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["id"] == buy
    assert body["source_kind"] == orig["source_kind"]
    assert body["amount"] == orig["amount"]
    assert body["quantity"] == orig["quantity"]
    assert _rows(conn) == before

    same = {
        "event_type": orig["event_type"],
        "trade_date": orig["trade_date"],
        "quantity": orig["quantity"],
        "price": orig["price"],
        "amount": orig["amount"],
        "fees": orig["fees"],
        "cost_known": orig["cost_known"],
    }
    r = _patch(client, buy, same)
    assert r.status_code == 200, r.text
    assert r.json()["id"] == buy
    assert _rows(conn) == before


# --------------------------------------------------------------------------------------
# quantity x price = amount for BUY and SELL
# --------------------------------------------------------------------------------------


def test_buy_sell_edit_rules_keep_quantity_times_price_equal_amount(demo) -> None:
    _cfg, conn, client = demo

    # Quantity only: amount stays, price is recomputed.
    ev = _manual(client)
    r = _patch(client, ev, {"quantity": "20"})
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["amount"] == "1000.00" and b["price"] == "50.00"
    assert b["fees"] == "0.00"

    # Amount only: price is recomputed.
    r = _patch(client, b["id"], {"amount": "2500"})
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["price"] == "125.00" and b["amount"] == "2500.00"

    # Price only: amount = quantity x price.
    r = _patch(client, b["id"], {"price": "100"})
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["amount"] == "2000.00" and b["price"] == "100.00"

    # Quantity and price without amount: amount = quantity x price.
    r = _patch(client, b["id"], {"quantity": "4", "price": "125"})
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["amount"] == "500.00" and b["price"] == "125.00"

    # All three agree within the fixed rounding tolerance.
    r = _patch(
        client,
        b["id"],
        {"quantity": "1000.0000", "price": "1.00004", "amount": "1000.04"},
    )
    assert r.status_code == 200, r.text
    row = conn.execute(
        "SELECT quantity, price, amount FROM ledger_events WHERE id = ?", (r.json()["id"],)
    ).fetchone()
    assert Decimal(row["quantity"]) * Decimal(row["price"]) == Decimal(row["amount"])

    # The tolerance is q x 0.00005 + price x 0.0005 + 0.01, independent of typed precision.
    # Here q=1, price=100: 0.00005 + 0.05 + 0.01 = 0.06005.
    r = _patch(
        client, r.json()["id"], {"quantity": "1", "price": "100", "amount": "100.05"}
    )
    assert r.status_code == 200, r.text
    ev_tol = r.json()["id"]
    r = _patch(
        client, ev_tol, {"quantity": "2", "price": "101", "amount": "202.07"}
    )
    assert r.status_code == 400, r.text
    assert "match" in r.json()["detail"].lower()

    # All three disagree: refused, nothing appended.
    ev = _manual(client, quantity="7", price="77", amount="539")
    before = _rows(conn)
    r = _patch(client, ev, {"quantity": "10.0000", "price": "101.0000", "amount": "1001.00"})
    assert r.status_code == 400, r.text
    assert "match" in r.json()["detail"].lower()
    assert _rows(conn) == before

    # Quantity 0 on BUY and SELL is refused; negative already is.
    for kind in ("BUY", "SELL"):
        e = _manual(client, event_type=kind, quantity="5", price="100", amount="500")
        before = _rows(conn)
        for qty in ("0", "0.0000", "-1"):
            r = _patch(client, e, {"quantity": qty})
            assert r.status_code == 400, (kind, qty, r.text)
            assert _rows(conn) == before

    # A SELL quantity-only edit keeps amount and recomputes price.
    se = _manual(client, event_type="SELL", quantity="10", price="100", amount="1000", fees="5")
    r = _patch(client, se, {"quantity": "5"})
    assert r.status_code == 200, r.text
    sb = r.json()
    assert sb["amount"] == "1000.00" and sb["price"] == "200.00" and sb["fees"] == "5.00"


def test_patch_404_detail_has_no_extra_quotes(demo) -> None:
    _cfg, _conn, client = demo
    r = _patch(client, 999999, {})
    assert r.status_code == 404, r.text
    assert r.json()["detail"] == "Active event #999999 not found."


# --------------------------------------------------------------------------------------
# Seeded property test for arbitrary PATCH payloads
# --------------------------------------------------------------------------------------

PLAIN_DECIMAL = re.compile(r"^[0-9]+(?:\.[0-9]*)?$")


def _check_stored_numbers(conn) -> None:
    for row in conn.execute("SELECT id, quantity, price, amount, fees FROM ledger_events"):
        for field in ("quantity", "price", "amount", "fees"):
            text = str(row[field])
            assert PLAIN_DECIMAL.match(text), (row["id"], field, text)
            int_part, _dot, frac = text.partition(".")
            assert len(int_part) <= 15, (row["id"], field, text)
            assert len(frac) <= 8, (row["id"], field, text)


def _dec_places(text: str) -> int:
    frac = text.partition(".")[2]
    return len(frac)


def _check_buy_sell_consistency(conn) -> None:
    rows = conn.execute(
        """
        SELECT le.id, le.quantity, le.price, le.amount
        FROM ledger_events le
        WHERE le.event_type IN ('BUY', 'SELL')
          AND NOT EXISTS (
              SELECT 1 FROM ledger_events r
              WHERE r.event_type = 'REVERSAL' AND r.related_event_id = le.id
          )
        """
    ).fetchall()
    for row in rows:
        q = Decimal(row["quantity"])
        p = Decimal(row["price"])
        a = Decimal(row["amount"])
        tolerance = q * Decimal("0.00005") + p * Decimal("0.0005") + Decimal("0.01")
        assert abs(q * p - a) <= tolerance, (row["id"], q, p, a, abs(q * p - a), tolerance)
        if a > 0:
            assert p > 0, (row["id"], q, p, a)

def test_seeded_patch_payload_property(demo) -> None:
    _cfg, conn, client = demo
    rng = random.Random(20261218)
    meta = client.get("/api/meta").json()
    fy = meta["current_fy"]
    pan_ids = [p["pan_id"] for p in meta["pans"]]

    def check_reads() -> None:
        r = client.get("/api/overview")
        assert r.status_code == 200, ("/api/overview", r.status_code, r.text[:300])
        r = client.get("/api/holdings")
        assert r.status_code == 200, ("/api/holdings", r.status_code, r.text[:300])
        for holding in r.json()[:2]:
            path = f"/api/holdings/{holding['instrument_id']}"
            rr = client.get(path)
            assert rr.status_code == 200, (path, rr.status_code, rr.text[:300])
        r = client.get("/api/analytics/look-through")
        assert r.status_code == 200, ("/api/analytics/look-through", r.status_code, r.text[:300])
        for pid in pan_ids:
            for path in (
                f"/api/gains?fy={fy}&pan_id={pid}",
                f"/api/gains/harvest?fy={fy}&pan_id={pid}",
                f"/api/gains/schedule-112a.csv?fy={fy}&pan_id={pid}",
            ):
                r = client.get(path)
                assert r.status_code == 200, (path, r.status_code, r.text[:300])

    numbers = [
        "1",
        "2",
        "3",
        "10",
        "70",
        "100",
        "300",
        "1000",
        "6200.00",
        "0",
        "-1",
        "0.00",
        "0.00000000",
        "0.00000001",
        "999999999999999",
        "1000000000000000",
        "123456789012345.12345678",
        "1.12345678",
        "1.123456789",
        "1e5",
        "1_0e5",
        "1_000",
        "NaN",
        "Infinity",
        "१२३",
        "1 000",
        " 25.50 ",
        "12,34",
        "",
    ]
    large_numbers = ["999999999999999", "0.00000001", "100000000000000", "999999999999999.99999999"]
    qty_numbers = [
        "1", "3", "10", "70", "300", "100000", "100000.0000", "0.00000001", "999999999999999",
    ]
    price_numbers = [
        "0.00", "0.00000000", "0.00000001", "1", "100", "185.45", "1000", "6200.00",
        "100000", "999999999999999",
    ]
    amount_numbers = [
        "0", "0.00", "1", "1000", "1000.06", "50000", "110000.00", "500000", "999999999999999",
    ]
    dates = ["2025-01-10", "2026-04-01", "2027-01-01", "20260115", "2020-W03-1", "bad"]
    acquired = ["", "   ", "2020-01-15", "20200115", "2030-01-01", "03/06/2024"]

    def stored_variant(text: str) -> str:
        variants = [text, format(Decimal(text), "f")]
        if "." in text:
            if _dec_places(text) < 8:
                variants.append(text + "0" * rng.randint(1, min(8 - _dec_places(text), 3)))
        else:
            variants.append(text + ".00")
        return rng.choice(variants)

    count_prev = _rows(conn)
    check_reads()
    for _ in range(120):
        active = conn.execute(
            """
            SELECT le.id, le.event_type, le.trade_date, le.quantity, le.price, le.amount, le.fees
            FROM ledger_events le
            WHERE le.event_type != 'REVERSAL'
              AND NOT EXISTS (
                  SELECT 1 FROM ledger_events r
                  WHERE r.event_type = 'REVERSAL' AND r.related_event_id = le.id
              )
            ORDER BY le.id
            """
        ).fetchall()
        # Picked from the seed, so a failure can be repeated (issue #201).
        active = rng.choice(active)
        event_id = int(active["id"])
        if rng.random() < 0.25:
            # Re-sending the stored values (with harmless formatting changes) must be a no-op.
            # A statement balance shows the units it adds, so its stored units aren't sent back.
            body: dict[str, object] = {
                field: stored_variant(str(active[field]))
                for field in ("quantity", "price", "amount", "fees")
                if not (field == "quantity" and active["event_type"] == "OPENING_LOT")
            }
            if rng.random() < 0.5:
                body["event_type"] = active["event_type"]
            if rng.random() < 0.35:
                body["trade_date"] = active["trade_date"]
            r = _patch(client, event_id, body)
            assert r.status_code == 200, (body, r.status_code, r.text)
            assert r.json()["id"] == event_id, (body, r.json())
            assert _rows(conn) == count_prev, (body, _rows(conn), count_prev)
            check_reads()
            continue

        body = {}
        for field in ("quantity", "price", "amount", "fees"):
            if rng.random() < 0.60:
                if field == "quantity" and rng.random() < 0.55:
                    value = rng.choice(qty_numbers)
                elif field == "price" and rng.random() < 0.55:
                    value = rng.choice(price_numbers)
                elif field == "amount" and rng.random() < 0.55:
                    value = rng.choice(amount_numbers)
                elif rng.random() < 0.25:
                    value = rng.choice(large_numbers)
                else:
                    value = rng.choice(numbers)
                body[field] = value
        if rng.random() < 0.35:
            body["trade_date"] = rng.choice(dates)
        if rng.random() < 0.45:
            body["event_type"] = rng.choice(
                ["BUY", "SELL", "OPENING_LOT", "TRANSFER_IN", "DIVIDEND", "SWITCH_OUT"]
            )
        if rng.random() < 0.25:
            body["cost_known"] = rng.choice([True, False])
        if rng.random() < 0.35:
            body["acquired_on"] = rng.choice(acquired)

        r = _patch(client, event_id, body)
        assert r.status_code != 500, (body, r.text)
        assert r.status_code in (200, 400, 404, 409, 422), (body, r.status_code, r.text)

        count_now = _rows(conn)
        if r.status_code == 200:
            if r.json()["id"] == event_id:
                assert count_now == count_prev, (body, r.json(), count_now, count_prev)
            else:
                assert count_now == count_prev + 2, (body, r.status_code, count_now, count_prev)
        else:
            assert count_now == count_prev, (body, r.status_code, r.text)
        count_prev = count_now

        _check_stored_numbers(conn)
        _check_buy_sell_consistency(conn)
        check_reads()


# --------------------------------------------------------------------------------------
# Round-2 review repros: stored values, no-ops, tolerance, switches, deep JSON, overflow
# --------------------------------------------------------------------------------------


def test_cas_opening_lot_with_long_stored_price_can_be_edited(demo) -> None:
    from chavanni.core.db.connect import write_tx

    _cfg, conn, client = demo
    acc = int(conn.execute("SELECT id FROM accounts LIMIT 1").fetchone()["id"])
    inst = int(conn.execute("SELECT id FROM instruments LIMIT 1").fetchone()["id"])
    long_prices = [
        "3333.333333333333333333333333",
        "6666.666666666666666666666667",
        "3333.333333333333333333333333",
    ]
    ids: list[int] = []
    with write_tx(conn):
        for idx, px in enumerate(long_prices):
            ids.append(
                int(
                    conn.execute(
                        """
                        INSERT INTO ledger_events (
                            event_type, account_id, instrument_id, trade_date, settle_date,
                            quantity, price, amount, fees, currency, source_kind,
                            dedup_key, occurrence_index, detail, created_at
                        ) VALUES (
                            'OPENING_LOT', ?, ?, '2025-03-31', NULL,
                            '3', ?, '10000', '0', 'INR', 'cas_nsdl',
                            ?, 0,
                            '{"opening_balance_only": true, "demat_opening_balance": true,
                              "cost_known": false, "acquired_known": false}',
                            '2025-04-01T00:00:00+00:00'
                        )
                        """,
                        (acc, inst, px, f"long-price-{idx}"),
                    ).lastrowid,
                )
            )

    # Summary CAS opening balance: Enter cost & date must work.
    r = _patch(
        client,
        ids[0],
        {"amount": "9000", "cost_known": True, "acquired_on": "2022-01-15"},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["price"] == "3000.00"
    assert body["amount"] == "9000.00"
    assert body["acquired_on"] == "2022-01-15"
    assert body["cost_known"] is True

    # Demat bond/SGB opening balance: supplying a clean price within 2% must work.
    r = _patch(client, ids[1], {"price": "3333.33"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["price"] == "3333.33"
    assert body["amount"] == "10000.00"

    # An untouched long stored price is carried as-is, not re-validated.
    before = _rows(conn)
    r = _patch(client, ids[2], {"acquired_on": "2022-01-15"})
    assert r.status_code == 200, r.text
    new_row = conn.execute(
        "SELECT price, amount FROM ledger_events WHERE id = ?", (r.json()["id"],)
    ).fetchone()
    assert Decimal(new_row["price"]) == Decimal(long_prices[2])
    assert Decimal(new_row["amount"]) == Decimal("10000")
    assert _rows(conn) == before + 2


def test_unchanged_numeric_fields_are_noops_and_derived_price_round_trips(demo) -> None:
    _cfg, conn, client = demo
    before = _rows(conn)
    row2 = conn.execute(
        "SELECT quantity, price, amount, fees FROM ledger_events WHERE id = 2"
    ).fetchone()

    for body in (
        {"price": "57.20"},
        {"price": "57.2000"},
        {"quantity": str(row2["quantity"])},
        {"quantity": str(Decimal(str(row2["quantity"])))},
        {"amount": "120000"},
        {"amount": "120000.0000"},
        {"fees": str(row2["fees"])},
        {"fees": "6.0000"},
    ):
        r = _patch(client, 2, body)
        assert r.status_code == 200, (body, r.text)
        assert r.json()["id"] == 2, (body, r.json())
        assert _rows(conn) == before
        stored = conn.execute(
            "SELECT quantity, price, amount, fees FROM ledger_events WHERE id = 2"
        ).fetchone()
        assert tuple(stored) == tuple(row2)

    ev = _manual(client, quantity="6", price="16.6667", amount="100.00")
    r = _patch(client, ev, {"quantity": "3"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["amount"] == "100.00"
    assert body["price"] == "33.33333333"
    stored = conn.execute(
        "SELECT quantity, price, amount FROM ledger_events WHERE id = ?", (body["id"],)
    ).fetchone()
    assert Decimal(stored["price"]) == Decimal("33.33333333")
    frac = str(stored["price"]).partition(".")[2]
    assert len(frac) <= 8

    count = _rows(conn)
    for returned_price in (body["price"], str(Decimal(str(stored["price"])))):
        r2 = _patch(client, body["id"], {"price": returned_price})
        assert r2.status_code == 200, (returned_price, r2.text)
        assert r2.json()["id"] == body["id"]
        assert _rows(conn) == count
        stored_after = conn.execute(
            "SELECT quantity, price, amount FROM ledger_events WHERE id = ?", (body["id"],)
        ).fetchone()
        assert tuple(stored_after) == tuple(stored)


def test_all_seed_buy_sell_events_accept_own_values_as_noop(demo) -> None:
    _cfg, conn, client = demo
    rows = conn.execute(
        """
        SELECT le.id, le.quantity, le.price, le.amount, le.fees
        FROM ledger_events le
        WHERE le.event_type IN ('BUY', 'SELL')
          AND NOT EXISTS (
              SELECT 1 FROM ledger_events r
              WHERE r.event_type = 'REVERSAL' AND r.related_event_id = le.id
          )
        ORDER BY le.id
        """
    ).fetchall()
    assert len(rows) == 104
    api_events = {e["id"]: e for e in client.get("/api/events?limit=5000").json()}
    before = _rows(conn)
    for row in rows:
        eid = int(row["id"])
        body = {
            "quantity": str(row["quantity"]),
            "price": str(row["price"]),
            "amount": str(row["amount"]),
            "fees": str(row["fees"]),
        }
        r = _patch(client, eid, body)
        assert r.status_code == 200, (eid, body, r.text)
        assert r.json()["id"] == eid
        assert _rows(conn) == before
        ev = api_events[eid]
        api_body = {k: ev[k] for k in ("quantity", "price", "amount", "fees")}
        r2 = _patch(client, eid, api_body)
        assert r2.status_code == 200, (eid, api_body, r2.text)
        assert r2.json()["id"] == eid
        assert _rows(conn) == before


def test_all_three_tolerance_is_fixed(demo) -> None:
    _cfg, conn, client = demo
    ev = _manual(client)
    # 3-decimal MF units with a 2-decimal NAV: tolerance covers q * 0.00005 + p * 0.0005 + 0.01.
    r = _patch(
        client,
        ev,
        {"quantity": "593.1520", "price": "185.45", "amount": "110000.00"},
    )
    assert r.status_code == 200, r.text

    def fresh() -> int:
        return _manual(client, quantity="7", price="77", amount="539")

    # q=10, p=100: tolerance = 10*0.00005 + 100*0.0005 + 0.01 = 0.0605.
    r = _patch(
        client, fresh(), {"quantity": "10", "price": "100", "amount": "1000.06"}
    )
    assert r.status_code == 200, r.text
    ev = fresh()
    before = _rows(conn)
    r = _patch(
        client, ev, {"quantity": "10", "price": "100", "amount": "1000.07"}
    )
    assert r.status_code == 400, r.text
    assert "match" in r.json()["detail"].lower()
    assert _rows(conn) == before

    # Same tolerance whatever precision was typed: q=1, p=100 -> 0.06005.
    r = _patch(
        client, fresh(), {"quantity": "1.0000", "price": "100.0000", "amount": "100.06"}
    )
    assert r.status_code == 200, r.text
    ev = fresh()
    before = _rows(conn)
    r = _patch(
        client, ev, {"quantity": "1.0000", "price": "100.0000", "amount": "100.07"}
    )
    assert r.status_code == 400, r.text
    assert "match" in r.json()["detail"].lower()
    assert _rows(conn) == before


def test_event_type_switch_to_buy_checks_final_invariant(demo) -> None:
    from chavanni.core.db.connect import write_tx

    _cfg, conn, client = demo
    # An inconsistent old imported OPENING_LOT (manual entry now refuses this mismatch).
    acc = int(conn.execute("SELECT id FROM accounts LIMIT 1").fetchone()["id"])
    inst = int(conn.execute("SELECT id FROM instruments LIMIT 1").fetchone()["id"])
    with write_tx(conn):
        opening = int(
            conn.execute(
                """
                INSERT INTO ledger_events (
                    event_type, account_id, instrument_id, trade_date, settle_date,
                    quantity, price, amount, fees, currency, source_kind,
                    dedup_key, occurrence_index, detail, created_at
                ) VALUES (
                    'OPENING_LOT', ?, ?, '2025-01-10', NULL, '10', '100', '5000', '0', 'INR',
                    'manual', 'inconsistent-opening-test', 0, '{}',
                    '2025-01-10T00:00:00+00:00'
                )
                """,
                (acc, inst),
            ).lastrowid
        )
    before = _rows(conn)
    for target in ("BUY", "SELL"):
        r = _patch(client, opening, {"event_type": target})
        assert r.status_code == 400, (target, r.text)
        assert f"Give the amount (or price) too when changing to {target}" in r.json()["detail"]
        assert _rows(conn) == before

    # Supplying enough fields resolves the invariant.
    r = _patch(client, opening, {"event_type": "BUY", "amount": "1000"})
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["event_type"] == "BUY" and b["price"] == "100.00" and b["amount"] == "1000.00"

    # An inconsistent existing BUY (such as an old imported row) cannot be stored by changing
    # only fees/date. Manual entry now refuses inconsistent BUY rows, so insert one directly.
    seed_row = conn.execute(
        "SELECT account_id, instrument_id FROM ledger_events WHERE id = ?", (b["id"],)
    ).fetchone()
    with write_tx(conn):
        bad_buy = int(
            conn.execute(
                """
                INSERT INTO ledger_events (
                    event_type, account_id, instrument_id, trade_date, settle_date,
                    quantity, price, amount, fees, currency, source_kind,
                    dedup_key, occurrence_index, detail, created_at
                ) VALUES (
                    'BUY', ?, ?, '2025-01-10', NULL, '10', '100', '5000', '0', 'INR', 'manual',
                    'inconsistent-buy-test', 0, '{}', '2025-01-10T00:00:00+00:00'
                )
                """,
                (seed_row["account_id"], seed_row["instrument_id"]),
            ).lastrowid
        )
    before = _rows(conn)
    r = _patch(client, bad_buy, {"fees": "1"})
    assert r.status_code == 400, r.text
    assert "match" in r.json()["detail"].lower()
    assert _rows(conn) == before
    # Supplying a consistent price resolves it.
    r = _patch(client, bad_buy, {"price": "500", "fees": "1"})
    assert r.status_code == 200, r.text
    assert r.json()["amount"] == "5000.00" and r.json()["price"] == "500.00"


def test_deeply_nested_json_returns_422(demo) -> None:
    _cfg, conn, client = demo
    buy = _active_id(conn, "BUY")
    before = _rows(conn)
    headers = {**ORIGIN, "Content-Type": "application/json"}

    for depth in (979, 2000):
        nested_list = "[" * depth + "1" + "]" * depth
        nested_dict = '{"a":' * depth + "1" + "}" * depth
        for raw_value in (nested_list, nested_dict):
            raw = ('{"quantity": ' + raw_value + "}").encode()
            r = client.patch(f"/api/events/{buy}", content=raw, headers=headers)
            assert r.status_code == 422, (depth, r.status_code, r.text[:200])
            r.json()  # Must be valid JSON, never a serialization 500.
    assert _rows(conn) == before


def test_large_dividend_edits_keep_read_endpoints_200(demo) -> None:
    _cfg, conn, client = demo
    for eid in (71, 21, 72, 92):
        r = _patch(client, eid, {"event_type": "DIVIDEND", "amount": "999999999999999"})
        assert r.status_code == 200, (eid, r.text)

    for path in (
        "/api/overview",
        "/api/overview?period=1Y",
        "/api/holdings",
        "/api/lots",
        "/api/events",
        "/api/income",
        "/api/income.csv",
        "/api/analytics/look-through",
        "/api/export/ledger.csv",
    ):
        r = client.get(path)
        assert r.status_code == 200, (path, r.status_code, r.text[:300])

    meta = client.get("/api/meta").json()
    fy = meta["current_fy"]
    for pan in meta["pans"]:
        pid = pan["pan_id"]
        for path in (
            f"/api/gains?fy={fy}&pan_id={pid}",
            f"/api/gains/harvest?fy={fy}&pan_id={pid}",
            f"/api/gains/schedule-112a.csv?fy={fy}&pan_id={pid}",
        ):
            r = client.get(path)
            assert r.status_code == 200, (path, r.status_code, r.text[:300])


def test_whitespace_acquired_on_is_rejected_and_empty_clears(demo) -> None:
    _cfg, conn, client = demo
    transfer = _active_id(conn, "TRANSFER_IN")
    r = _patch(client, transfer, {"acquired_on": "2020-01-15"})
    assert r.status_code == 200, r.text
    ev_id = r.json()["id"]
    before = _rows(conn)
    for blank in ("   ", "\t", " \n "):
        r = _patch(client, ev_id, {"acquired_on": blank})
        assert r.status_code == 400, (repr(blank), r.text)
        assert "YYYY-MM-DD" in r.json()["detail"]
        assert _rows(conn) == before
        ev = next(e for e in client.get("/api/events?limit=5000").json() if e["id"] == ev_id)
        assert ev["acquired_on"] == "2020-01-15"
        assert ev["acquired_known"] is True

    r = _patch(client, ev_id, {"acquired_on": ""})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["acquired_on"] is None
    assert body["acquired_known"] is False

# --------------------------------------------------------------------------------------
# Round-3 review repros: fixed tolerance, zero price/amount, XIRR overflow, long stored
# decimals, TWR annualisation and BUY purchase-date knowledge
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("event_id", "body"),
    [
        (102, {"price": "6200.00", "amount": "431000.00"}),
        (90, {"quantity": "1", "price": "100000", "amount": "50000"}),
        (90, {"quantity": "1", "price": "100000", "amount": "150000"}),
        (90, {"quantity": "100000.0000", "price": "0.00", "amount": "50000.00"}),
        (81, {"quantity": "3", "price": "0.00", "amount": "1"}),
        (81, {"quantity": "1000000", "price": "0.00000000", "amount": "500000"}),
        (81, {"quantity": "1000000000000", "price": "0.00000000", "amount": "500000000000"}),
    ],
)
def test_round3_fixed_tolerance_rejects_repros(demo, event_id: int, body: dict[str, object]) -> None:
    _cfg, conn, client = demo
    before = _rows(conn)
    r = _patch(client, event_id, body)
    assert r.status_code == 400, (event_id, body, r.status_code, r.text)
    assert _rows(conn) == before


def test_round3_switching_opening_lot_to_buy_rejects_mismatch(demo) -> None:
    _cfg, conn, client = demo
    opening = _manual(
        client,
        event_type="OPENING_LOT",
        quantity="10",
        price="1000",
        amount="10050",
    )
    before = _rows(conn)
    r = _patch(client, opening, {"event_type": "BUY"})
    assert r.status_code == 400, r.text
    assert "Give the amount (or price) too when changing to BUY" in r.json()["detail"]
    assert _rows(conn) == before


def test_round3_zero_price_and_derived_zero_are_rejected(demo) -> None:
    _cfg, conn, client = demo
    before = _rows(conn)
    # Quantity-only edit whose derived price rounds to zero (#85).
    r = _patch(client, 85, {"quantity": "999999999999999"})
    assert r.status_code == 400, r.text
    assert "price" in r.json()["detail"].lower()
    assert _rows(conn) == before

    # Explicit zero price with a non-zero amount is refused even when the fixed tolerance would
    # otherwise contain the difference (huge quantity).
    r = _patch(
        client,
        85,
        {"quantity": "999999999999999", "price": "0.00", "amount": "1000000000"},
    )
    assert r.status_code == 400, r.text
    assert "price" in r.json()["detail"].lower()
    assert _rows(conn) == before

    # Price-only edit whose derived amount rounds to zero while quantity and price are non-zero.
    ev = _manual(client, quantity="0.00000001", price="100000000000", amount="1000")
    before2 = _rows(conn)
    r = _patch(client, ev, {"price": "0.00000001"})
    assert r.status_code == 400, r.text
    assert "amount" in r.json()["detail"].lower()
    assert _rows(conn) == before2


def test_round3_extreme_opening_lot_keeps_read_endpoints_200(demo) -> None:
    _cfg, conn, client = demo
    r = _patch(
        client,
        59,
        {
            "event_type": "OPENING_LOT",
            "trade_date": "2026-10-01",
            "acquired_on": "2026-10-01",
            "cost_known": True,
            # The smallest price the API stores; a smaller one rounds to zero and is refused.
            "quantity": "999999999999999",
            "amount": "9999999.99999999",
            "fees": "0",
        },
    )
    assert r.status_code == 200, r.text
    for path in (
        "/api/overview",
        "/api/holdings",
        "/api/holdings/6",
        "/api/analytics/look-through",
    ):
        resp = client.get(path)
        assert resp.status_code == 200, (path, resp.status_code, resp.text[:300])


def test_round3_xirr_overflow_reports_unknown_not_raises() -> None:
    from chavanni.core.analytics.returns import xirr

    res = xirr(
        [
            (date(2025, 1, 1), Decimal("-1e-400")),
            (date(2025, 6, 1), Decimal("1e400")),
        ]
    )
    assert res.rate_pct is None
    assert res.annualised is False


def test_round3_twr_annualised_rate_non_finite_guard() -> None:
    from chavanni.core.analytics import returns as returns_mod

    assert returns_mod._annualised_twr_pct(Decimal("1e400"), 365) is None
    assert returns_mod._annualised_twr_pct(Decimal("1.21"), 730) == Decimal("10.0")


def test_round3_resending_long_stored_price_is_noop(demo) -> None:
    from chavanni.core.db.connect import write_tx

    _cfg, conn, client = demo
    acc = int(conn.execute("SELECT id FROM accounts LIMIT 1").fetchone()["id"])
    inst = int(conn.execute("SELECT id FROM instruments LIMIT 1").fetchone()["id"])
    long_price = "3333.333333333333333333333333"
    with write_tx(conn):
        eid = int(
            conn.execute(
                """
                INSERT INTO ledger_events (
                    event_type, account_id, instrument_id, trade_date, settle_date,
                    quantity, price, amount, fees, currency, source_kind,
                    dedup_key, occurrence_index, detail, created_at
                ) VALUES (
                    'OPENING_LOT', ?, ?, '2025-03-31', NULL,
                    '3', ?, '10000', '0', 'INR', 'cas_nsdl',
                    'long-price-roundtrip', 0,
                    '{"opening_balance_only": true, "demat_opening_balance": true,
                      "cost_known": false, "acquired_known": false}',
                    '2025-04-01T00:00:00+00:00'
                )
                """,
                (acc, inst, long_price),
            ).lastrowid,
        )
    ev = next(e for e in client.get("/api/events?limit=5000").json() if e["id"] == eid)
    assert ev["price"] == long_price
    before = _rows(conn)
    for price_text in (long_price, long_price + "00"):
        r = _patch(
            client,
            eid,
            {
                "quantity": ev["quantity"],
                "price": price_text,
                "amount": ev["amount"],
                "fees": ev["fees"],
            },
        )
        assert r.status_code == 200, (price_text, r.text)
        assert r.json()["id"] == eid
        assert _rows(conn) == before

    # A different value with more than 8 decimals is still refused.
    r = _patch(client, eid, {"price": long_price + "01"})
    assert r.status_code == 400, r.text
    assert "8 decimal places" in r.json()["detail"]
    assert _rows(conn) == before


def test_round3_switching_to_buy_clears_unknown_purchase_date(demo) -> None:
    from chavanni.core.db.connect import write_tx

    _cfg, conn, client = demo
    events = {e["id"]: e for e in client.get("/api/events?limit=5000").json()}
    assert events[98]["event_type"] == "OPENING_LOT"
    assert events[98]["acquired_known"] is False
    assert "purchase_date_unknown" in events[98]["quality_reasons"]

    # A statement's balance keeps its type (issue #201).
    r = _patch(
        client,
        98,
        {"event_type": "BUY", "cost_known": True, "amount": "288000", "price": "240"},
    )
    assert r.status_code == 400, r.text
    assert "type can't be changed" in r.json()["detail"]

    opening = _manual(
        client, event_type="OPENING_LOT", quantity="1200", price="240", amount="288000"
    )
    r = _patch(client, opening, {"acquired_on": ""})
    assert r.status_code == 200, r.text
    assert r.json()["acquired_known"] is False
    r = _patch(client, r.json()["id"], {"event_type": "BUY"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["event_type"] == "BUY"
    assert body["acquired_known"] is True
    assert body["acquired_on"] is None
    assert "purchase_date_unknown" not in body["quality_reasons"]
    detail = json.loads(
        conn.execute("SELECT detail FROM ledger_events WHERE id = ?", (body["id"],)).fetchone()[
            "detail"
        ]
    )
    assert detail.get("acquired_known") is True
    assert detail.get("original_acq_date") is None

    # Changing trade_date on the BUY still leaves the purchase date known.
    r = _patch(client, body["id"], {"trade_date": "2024-01-15"})
    assert r.status_code == 200, r.text
    body2 = r.json()
    assert body2["trade_date"] == "2024-01-15"
    assert body2["acquired_known"] is True
    assert body2["acquired_on"] is None
    assert "purchase_date_unknown" not in body2["quality_reasons"]
    detail2 = json.loads(
        conn.execute("SELECT detail FROM ledger_events WHERE id = ?", (body2["id"],)).fetchone()[
            "detail"
        ]
    )
    assert detail2.get("acquired_known") is True
    assert detail2.get("original_acq_date") is None

    # TRANSFER_IN with an unknown purchase date switching to BUY is cleared too.
    r = _patch(
        client,
        100,
        {
            "event_type": "BUY",
            "cost_known": True,
            "quantity": "50",
            "price": "240",
            "amount": "12000",
        },
    )
    assert r.status_code == 200, r.text
    tb = r.json()
    assert tb["event_type"] == "BUY"
    assert tb["acquired_known"] is True
    assert tb["acquired_on"] is None

    # An OPENING_LOT with a known separate purchase date drops it when switched to BUY.
    opening = _manual(client, event_type="OPENING_LOT", quantity="10", price="100", amount="1000")
    r = _patch(client, opening, {"acquired_on": "2020-01-15"})
    assert r.status_code == 200, r.text
    opened_id = r.json()["id"]
    r = _patch(client, opened_id, {"event_type": "BUY"})
    assert r.status_code == 200, r.text
    ob = r.json()
    assert ob["acquired_known"] is True
    assert ob["acquired_on"] is None
    odetail = json.loads(
        conn.execute("SELECT detail FROM ledger_events WHERE id = ?", (ob["id"],)).fetchone()[
            "detail"
        ]
    )
    assert odetail.get("original_acq_date") is None

    # A stored legacy BUY marked purchase-date-unknown is fixed by changing its trade date.
    acc = int(conn.execute("SELECT id FROM accounts LIMIT 1").fetchone()["id"])
    inst = int(conn.execute("SELECT id FROM instruments LIMIT 1").fetchone()["id"])
    with write_tx(conn):
        legacy_id = int(
            conn.execute(
                """
                INSERT INTO ledger_events (
                    event_type, account_id, instrument_id, trade_date, settle_date,
                    quantity, price, amount, fees, currency, source_kind,
                    dedup_key, occurrence_index, detail, created_at
                ) VALUES (
                    'BUY', ?, ?, '2025-01-10', NULL,
                    '10', '100', '1000', '0', 'INR', 'manual',
                    'legacy-buy-unknown-date', 0,
                    '{"cost_known": true, "acquired_known": false,
                      "original_acq_date": "2020-01-01"}',
                    '2025-01-10T00:00:00+00:00'
                )
                """,
                (acc, inst),
            ).lastrowid,
        )
    r = _patch(client, legacy_id, {"trade_date": "2025-02-10"})
    assert r.status_code == 200, r.text
    lb = r.json()
    assert lb["acquired_known"] is True
    assert lb["acquired_on"] is None
    assert "purchase_date_unknown" not in lb["quality_reasons"]
    ldetail = json.loads(
        conn.execute("SELECT detail FROM ledger_events WHERE id = ?", (lb["id"],)).fetchone()[
            "detail"
        ]
    )
    assert ldetail.get("acquired_known") is True
    assert ldetail.get("original_acq_date") is None


@pytest.mark.parametrize(
    "target",
    ["SWITCH_IN", "DIVIDEND_REINVEST", "SGB_ISSUE", "RSU_VEST"],
)
@pytest.mark.parametrize("source", ["OPENING_LOT", "TRANSFER_IN"])
def test_switching_unknown_date_acquisition_to_own_date_type_clears_unknown(
    demo, source: str, target: str
) -> None:
    from chavanni.core.db.connect import write_tx

    _cfg, conn, client = demo
    acc = int(conn.execute("SELECT id FROM accounts LIMIT 1").fetchone()["id"])
    target_kind = (
        "sgb" if target == "SGB_ISSUE" else "equity" if target == "RSU_VEST" else "mutual_fund"
    )
    inst_row = conn.execute(
        "SELECT id FROM instruments WHERE kind = ? LIMIT 1", (target_kind,)
    ).fetchone()
    if inst_row is not None:
        inst = int(inst_row["id"])
    else:
        with write_tx(conn):
            inst = int(
                conn.execute(
                    """
                    INSERT INTO instruments (kind, name, currency)
                    VALUES (?, ?, 'INR')
                    """,
                    (target_kind, f"Test {target_kind} {target}"),
                ).lastrowid
            )
    detail = {
        "cost_known": True,
        "acquired_known": False,
        "original_acq_date": "2020-01-01",
    }
    if source == "TRANSFER_IN":
        detail.update({"cdsl_depository_txn": True})
    with write_tx(conn):
        eid = int(
            conn.execute(
                """
                INSERT INTO ledger_events (
                    event_type, account_id, instrument_id, trade_date, settle_date,
                    quantity, price, amount, fees, currency, source_kind,
                    dedup_key, occurrence_index, detail, created_at
                ) VALUES (?, ?, ?, '2025-01-10', NULL, '10', '100', '1000', '0', 'INR',
                          'manual', ?, 0, ?, '2025-01-10T00:00:00+00:00')
                """,
                (source, acc, inst, f"unknown-date-{source}-{target}", json.dumps(detail)),
            ).lastrowid
        )
    r = _patch(client, eid, {"event_type": target})
    assert r.status_code == 200, (source, target, r.text)
    body = r.json()
    assert body["event_type"] == target
    assert body["acquired_known"] is True
    assert body["acquired_on"] is None
    assert "purchase_date_unknown" not in body["quality_reasons"]
    new_detail = json.loads(
        conn.execute("SELECT detail FROM ledger_events WHERE id = ?", (body["id"],)).fetchone()[
            "detail"
        ]
    )
    assert new_detail.get("acquired_known") is True
    assert "original_acq_date" not in new_detail
