"""ISIN changes and links, share mergers and demergers (issue #26).

All PANs, names, ISINs and statements are made up. Every expected figure is worked out by hand
from docs/tax-rules.md#corporate-actions-and-transfers.
"""

from __future__ import annotations

import csv
import io
import zipfile
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from chavanni.core import clock
from chavanni.core.analytics.data_health import build_data_health
from chavanni.core.analytics.returns import (
    portfolio_totals,
    returns_left_out,
    twr_and_series,
)
from chavanni.core.db.connect import write_tx
from chavanni.core.feeds.nse_bhavcopy import BhavcopyRow, _upsert_latest
from chavanni.core.ingest.models import IngestionError
from chavanni.core.ingest.pipeline import commit_import, preview_import, reverse_import
from chavanni.core.ledger.corporate_actions import (
    CorporateActionError,
    create_action,
    parse_draft,
)
from chavanni.core.ledger.engine import (
    compute_holdings,
    compute_reconcile,
    load_ledger,
    replay_lots,
)
from chavanni.core.ledger.isin_history import resolve_isin_id
from chavanni.core.ledger_export import export_ledger_archive
from chavanni.core.tax.gains import realized_gains
from tests.support.corporate_action_world import PAN_A, World
from tests.support.statement_import_helpers import zerodha_file

TODAY = date(2026, 12, 10)
ORIGIN = {"Origin": "https://localhost"}
D = Decimal
FY = "2025-26"


@pytest.fixture(autouse=True)
def _pinned_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    fixed = datetime(2026, 12, 10, 6, 0, tzinfo=UTC)
    monkeypatch.setattr(clock, "now_utc", lambda: fixed)


@pytest.fixture
def world(tmp_path: Path):
    w = World(tmp_path)
    yield w
    w.conn.close()


def _csv(rows: list[tuple[Any, ...]], pan: str = PAN_A) -> bytes:
    header = "account,pan,kind,isin,ticker,name,event_type,trade_date,quantity,price,amount,fees,institution\n"
    lines = []
    for row in rows:
        acc, kind, isin, ticker, name, etype, day, qty, px, amt, fees = row[:11]
        institution = row[11] if len(row) > 11 else ""
        lines.append(
            f"{acc},{pan},{kind},{isin},{ticker},{name},{etype},{day},{qty},{px},{amt},{fees},{institution}\n"
        )
    return (header + "".join(lines)).encode()


def _import(conn, cfg, raw: bytes, name: str):
    prev = preview_import(conn, raw, name)
    return commit_import(conn, cfg, prev, raw), prev


def _snapshot(conn, account_id: int, instrument_id: int, as_of: str, units: str) -> None:
    with write_tx(conn):
        file_id = int(
            conn.execute(
                "INSERT INTO import_files (sha256, filename, parser_version, source_kind, imported_at, status) "
                "VALUES (?, ?, 'test', 'cas_cdsl', '2026-01-01T00:00:00+00:00', 'committed')",
                (f"test-{account_id}-{instrument_id}-{as_of}", f"snap-{as_of}.pdf"),
            ).lastrowid
        )
        conn.execute(
            "INSERT INTO statement_snapshots (import_file_id, account_id, instrument_id, as_of, "
            "reported_units, reported_value, source_kind) VALUES (?, ?, ?, ?, ?, NULL, 'cas_cdsl')",
            (file_id, account_id, instrument_id, as_of, units),
        )


def _body(inst: int, **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "instrument_id": inst,
        "action_kind": "BONUS",
        "ex_date": "2021-03-01",
        "ratio_num": "1",
        "ratio_den": "1",
    }
    body.update(over)
    return body


# ---------------------------------------------------------------------------------------
# 1. ISIN change in place and old ISINs resolving to the same instrument
# ---------------------------------------------------------------------------------------


def test_isin_change_keeps_old_isin_on_old_instrument_and_resolves_to_the_new_one(world: World) -> None:
    old = world.instrument(name="Alpha Ltd", isin="INE000A01011")
    world.price(old, "100", on="2020-01-10")
    old_csv = _csv(
        [("A1", "equity", "INE000A01011", "ALPHA", "Alpha Ltd", "BUY", "2020-01-10", "100", "100", "10000", "0")]
    )
    _import(world.conn, world.cfg, old_csv, "old.csv")
    with world.client() as client:
        r = client.post(
            "/api/corporate-actions",
            json=_body(
                old,
                action_kind="ISIN_CHANGE",
                ex_date="2025-01-01",
                new_isin="INE000A01019",
            ),
            headers=ORIGIN,
        )
        assert r.status_code == 200, r.text
        new = r.json().get("instrument_id")
        if new is None:
            new = resolve_isin_id(world.conn, "INE000A01019")
        # Catalog search by the old ISIN and the new ISIN both find one surviving instrument.
        old_hits = client.get("/api/instruments/search?q=INE000A01011").json()
        new_hits = client.get("/api/instruments/search?q=INE000A01019").json()
        assert [h["id"] for h in old_hits] == [new] == [h["id"] for h in new_hits]
        assert new_hits[0]["isin"] == "INE000A01019"
    assert resolve_isin_id(world.conn, "INE000A01011") == new
    # The old instrument keeps its own ISIN; the link row joins it to the new instrument.
    old_row = world.conn.execute("SELECT isin FROM instruments WHERE id = ?", (old,)).fetchone()
    new_row = world.conn.execute("SELECT isin FROM instruments WHERE id = ?", (new,)).fetchone()
    assert old_row["isin"] == "INE000A01011" and new_row["isin"] == "INE000A01019"
    (link,) = world.conn.execute("SELECT * FROM instrument_links").fetchall()
    assert (link["old_instrument_id"], link["new_instrument_id"], link["changed_on"], link["source"]) == (
        old,
        new,
        "2025-01-01",
        "manual",
    )
    # No ledger row was moved or reversed: the import stayed on the old instrument.
    assert world.conn.execute("SELECT count(*) FROM ledger_events WHERE event_type = 'REVERSAL'").fetchone()[0] == 0
    assert {r["instrument_id"] for r in world.conn.execute("SELECT instrument_id FROM ledger_events")} == {old}
    # The old statement with the old ISIN is a duplicate, not a new holding.
    prev = preview_import(world.conn, old_csv, "old.csv")
    assert [d.status for d in prev.diff_events] == ["duplicate"]
    assert compute_holdings(load_ledger(world.conn))[0].units == D(100)
    # A price file row under the old ISIN and under the new ISIN both update the surviving instrument.
    _upsert_latest(
        world.conn,
        [
            BhavcopyRow(TODAY, "ALPHA", "EQ", "INE000A01011", D("150"), D("149")),
            BhavcopyRow(TODAY, "ALPHA", "EQ", "INE000A01019", D("151"), D("150")),
        ],
    )
    prices = world.conn.execute(
        "SELECT instrument_id, price FROM prices WHERE as_of = ? AND source = 'nse_bhavcopy'",
        (TODAY.isoformat(),),
    ).fetchall()
    assert [int(p["instrument_id"]) for p in prices] == [new]
    assert D(prices[0]["price"]) in (D("150"), D("151"))


def test_linking_old_isin_to_existing_instrument_joins_and_delete_undoes(world: World) -> None:
    old = world.instrument(name="Alpha Ltd", isin="INE000A01011")
    new = world.instrument(name="Alpha Ltd", isin="INE000A01012")
    world.price(old, "100", on="2025-01-05")
    world.price(new, "120", on="2026-12-09")
    old_csv = _csv(
        [("A1", "equity", "INE000A01011", "ALPHA", "Alpha Ltd", "BUY", "2020-01-10", "10", "100", "1000", "0")]
    )
    _import(world.conn, world.cfg, old_csv, "old.csv")
    original = world.conn.execute("SELECT * FROM ledger_events WHERE event_type = 'BUY'").fetchone()
    prices_before = {
        (int(r["instrument_id"]), r["as_of"], D(r["price"]))
        for r in world.conn.execute("SELECT instrument_id, as_of, price FROM prices")
    }
    with world.client() as client:
        r = client.post(
            "/api/corporate-actions",
            json=_body(
                old,
                action_kind="ISIN_CHANGE",
                ex_date="2025-06-01",
                new_isin="INE000A01012",
                new_instrument_id=new,
            ),
            headers=ORIGIN,
        )
        assert r.status_code == 200, r.text
        action_id = r.json()["id"]
    # The link moves nothing: no reversal, no copied row, prices stay where they were stored.
    assert world.conn.execute("SELECT count(*) FROM ledger_events").fetchone()[0] == 1
    assert tuple(world.conn.execute("SELECT * FROM ledger_events WHERE id = ?", (int(original["id"]),)).fetchone()) == tuple(original)
    prices_after = {
        (int(r["instrument_id"]), r["as_of"], D(r["price"]))
        for r in world.conn.execute("SELECT instrument_id, as_of, price FROM prices")
    }
    assert prices_after == prices_before
    active = load_ledger(world.conn).events
    # Reading resolves the old row to the surviving instrument, with both stored prices.
    assert [(e.instrument_id, e.quantity, e.amount) for e in active] == [(new, D(10), D(1000))]
    (holding,) = compute_holdings(load_ledger(world.conn))
    assert (holding.instrument_id, holding.units, holding.cost_basis) == (new, D(10), D(1000))
    assert holding.latest_price == D(120)
    # Re-importing the old statement under the old ISIN finds the duplicate after the link.
    assert [d.status for d in preview_import(world.conn, old_csv, "old.csv").diff_events] == ["duplicate"]
    # Delete the ISIN change: the link is undone as one step, exact because nothing moved.
    with world.client() as client:
        assert client.delete(f"/api/corporate-actions/{action_id}", headers=ORIGIN).status_code == 200
    restored = compute_holdings(load_ledger(world.conn))
    assert [(h.instrument_id, h.units, h.cost_basis) for h in restored] == [(old, D(10), D(1000))]
    assert world.conn.execute("SELECT isin FROM instruments WHERE id = ?", (old,)).fetchone()["isin"] == "INE000A01011"
    link = world.conn.execute("SELECT undone_at FROM instrument_links").fetchone()
    assert link["undone_at"] is not None


def test_isin_link_refusals_circle_kind_and_two_held_shares(world: World) -> None:
    a = world.instrument(name="Alpha Ltd", isin="INE000A01011")
    b = world.instrument(name="Beta Ltd", isin="INE000A01012")
    world.instrument("mutual_fund", "Beta Fund", "INF000B01013")
    world.buy(world.acc_a, a, "2020-01-10", "10", "1000")
    world.buy(world.acc_a, b, "2020-02-10", "5", "500")
    _snapshot(world.conn, world.acc_a, a, "2021-01-01", "10")
    _snapshot(world.conn, world.acc_a, b, "2021-01-01", "5")
    with world.client() as client:
        # A free new ISIN gets its own linked instrument.
        r = client.post(
            "/api/corporate-actions",
            json=_body(a, action_kind="ISIN_CHANGE", ex_date="2024-01-01", new_isin="INE000A01019"),
            headers=ORIGIN,
        )
        assert r.status_code == 200, r.text
        a_new = resolve_isin_id(world.conn, "INE000A01019")
        # Linking the new instrument back to the old ISIN closes a circle.
        circle = client.post(
            "/api/corporate-actions",
            json=_body(
                int(a_new),
                action_kind="ISIN_CHANGE",
                ex_date="2024-02-01",
                new_isin="INE000A01011",
                new_instrument_id=a,
            ),
            headers=ORIGIN,
        )
        assert circle.status_code == 400 and "circle" in circle.json()["detail"]
        # Two different kinds.
        diff_kind = client.post(
            "/api/corporate-actions",
            json=_body(
                int(a_new),
                action_kind="ISIN_CHANGE",
                ex_date="2024-02-01",
                new_isin="INF000B01013",
            ),
            headers=ORIGIN,
        )
        assert diff_kind.status_code == 400 and "different kinds" in diff_kind.json()["detail"]
        # Statements showing both shares with units on one date are refused, whatever the link date.
        overlap = client.post(
            "/api/corporate-actions",
            json=_body(
                b,
                action_kind="ISIN_CHANGE",
                ex_date="2024-02-01",
                new_isin="INE000A01019",
                new_instrument_id=int(a_new),
            ),
            headers=ORIGIN,
        )
        assert overlap.status_code == 400
        detail = overlap.json()["detail"]
        assert "statement" in detail.lower() or "different shares" in detail.lower()


# ---------------------------------------------------------------------------------------
# 2. Merger of shares
# ---------------------------------------------------------------------------------------


def test_merger_moves_every_lot_at_the_ratio_keeping_cost_fees_dates_split_and_bonus(
    world: World,
) -> None:
    old = world.instrument(name="Old Ltd", isin="INE000A01011")
    new = world.instrument(name="New Ltd", isin="INE000A01012")
    world.event(world.acc_a, old, "BUY", "2020-01-10", "4", "401.00", fees="4")
    world.event(world.acc_a, old, "BUY", "2021-02-11", "6", "599.00", fees="6")
    world.action(old, "SPLIT", "2022-03-01", "2", "1")
    world.action(old, "BONUS", "2023-01-01", "1", "4")
    # After 2:1 split: lots are 8 and 12; 1:4 bonus adds 5 nil-cost shares (20/4 = 5).
    # Merger 1:1 on 2024-01-01: 8, 12 and 5 new shares keep costs 405, 605 and 0; total 1010.
    d = parse_draft(
        instrument_id=old,
        action_kind="MERGER",
        ex_date="2024-01-01",
        ratio_num="1",
        ratio_den="1",
        new_instrument_id=new,
    )
    create_action(world.conn, d)
    ledger = load_ledger(world.conn, as_of=TODAY)
    rep = replay_lots(ledger)
    moved = sorted(
        (
            (lot.remaining_units, lot.remaining_cost, lot.remaining_fees, lot.acq_date, lot.split_date, lot.bonus_action_id)
            for lot in rep.open_lots
            if lot.instrument_id == new
        ),
        key=lambda x: x[3],
    )
    assert [(u, c, f, d) for u, c, f, d, _s, _b in moved] == [
        (D(8), D(401), D(4), date(2020, 1, 10)),
        (D(12), D(599), D(6), date(2021, 2, 11)),
        (D(5), D(0), D(0), date(2023, 1, 1)),
    ]
    assert moved[0][4] == date(2022, 3, 1) and moved[1][4] == date(2022, 3, 1)
    assert moved[2][5] is not None
    assert sum((lot.cost_with_fees for lot in rep.open_lots), D(0)) == D(1010)
    assert not [lot for lot in rep.open_lots if lot.instrument_id == old]
    # A sale after the merger from the oldest lot uses the original purchase date (LTCG).
    world.sell(world.acc_a, new, "2025-06-01", "8", "800")
    gains = realized_gains(load_ledger(world.conn, as_of=TODAY), FY, PAN_A)
    (row,) = gains.rows
    assert row.acq_date == date(2020, 1, 10) and row.term == "LTCG"
    assert row.actual_cost == D("405.00") and row.gain == D("395.00")


def test_merger_refuses_cash_or_other_consideration_and_unsupported_kinds(world: World) -> None:
    old = world.instrument(name="Old Ltd", isin="INE000A01011")
    new = world.instrument(name="New Ltd", isin="INE000A01012")
    world.buy(world.acc_a, old, "2020-01-10", "10", "1000")
    with world.client() as client:
        for field in ("cash_consideration", "other_consideration"):
            r = client.post(
                "/api/corporate-actions",
                json=_body(
                    old,
                    action_kind="MERGER",
                    ex_date="2024-01-01",
                    new_instrument_id=new,
                    **{field: "100"},
                ),
                headers=ORIGIN,
            )
            assert r.status_code == 400, r.text
            assert "cash or other consideration" in r.json()["detail"].lower()
        r = client.post(
            "/api/corporate-actions",
            json=_body(
                old,
                action_kind="MERGER",
                ex_date="2024-01-01",
                new_instrument_id=new,
                consideration="cash",
            ),
            headers=ORIGIN,
        )
        assert r.status_code == 400
        bad = client.post(
            "/api/corporate-actions",
            json=_body(old, action_kind="SPIN_OFF", ex_date="2024-01-01"),
            headers=ORIGIN,
        )
        assert bad.status_code == 400 and "Unsupported" in bad.json()["detail"]
    with pytest.raises(CorporateActionError):
        parse_draft(
            instrument_id=old,
            action_kind="SPIN_OFF",
            ex_date="2024-01-01",
            ratio_num="1",
            ratio_den="1",
        )
    # Nothing was written by the refusals.
    assert world.conn.execute("SELECT count(*) FROM corporate_actions").fetchone()[0] == 0


def test_merger_carries_2018_value_scaled_and_labels_it_not_verified(world: World) -> None:
    old = world.instrument(name="Old Ltd", isin="INE000A01011")
    new = world.instrument(name="New Ltd", isin="INE000A01012")
    world.buy(world.acc_a, old, "2017-01-10", "10", "100")
    with write_tx(world.conn):
        world.conn.execute(
            "INSERT INTO nav_2018_01_31 (instrument_id, fmv, source) VALUES (?, '40', 'user')",
            (old,),
        )
    d = parse_draft(
        instrument_id=old,
        action_kind="MERGER",
        ex_date="2024-01-01",
        ratio_num="2",
        ratio_den="1",
        new_instrument_id=new,
    )
    create_action(world.conn, d)
    ledger = load_ledger(world.conn, as_of=TODAY)
    rep = replay_lots(ledger)
    (lot,) = [lot for lot in rep.open_lots if lot.instrument_id == new]
    assert lot.remaining_units == D(20)
    # Old value total 40 x 10 = 400 spread over 20 new shares = 20 each.
    assert lot.fmv_2018_carried is True
    assert lot.fmv_2018_per_unit == D(20)
    assert lot.fmv_2018_source_instrument_id == old
    assert "fmv_2018_merger_demerger" in lot.transfer_rule_ids
    # Cost 100 actual; 31-Jan value total 400; sale 600 -> cost is max(100, min(400, 600)) = 400.
    world.price(new, "30", on="2026-12-09")
    world.sell(world.acc_a, new, "2026-12-10", "20", "600")
    gains = realized_gains(load_ledger(world.conn, as_of=TODAY), "2026-27", PAN_A)
    (row,) = gains.rows
    assert row.fmv_2018_total == D("400.00")
    assert row.cost_of_acquisition == D("400.00")
    assert row.rule_evidence == "unverified"
    assert "not verified" in (row.rule_note or "").lower()


# ---------------------------------------------------------------------------------------
# 3. Demerger
# ---------------------------------------------------------------------------------------


def test_demerger_splits_cost_to_the_paisa_and_keeps_dates(world: World) -> None:
    old = world.instrument(name="Parent Ltd", isin="INE000A01011")
    new = world.instrument(name="Result Ltd", isin="INE000A01012")
    world.buy(world.acc_a, old, "2020-01-10", "3", "100.00")
    world.buy(world.acc_a, old, "2021-01-10", "2", "66.67")
    # Ratio 1 new for 5 old: 0.6 and 0.4 new shares. 33% of cost goes to the new company:
    # 100 x 33% = 33.00 (parent 67.00); 66.67 x 33% = 22.0011 -> 22.00 (parent 44.67).
    d = parse_draft(
        instrument_id=old,
        action_kind="DEMERGER",
        ex_date="2024-01-01",
        ratio_num="1",
        ratio_den="5",
        new_instrument_id=new,
        new_cost_pct="33",
    )
    create_action(world.conn, d)
    ledger = load_ledger(world.conn, as_of=TODAY)
    rep = replay_lots(ledger)
    parent = sorted(
        (
            (lot.remaining_units, lot.remaining_cost, lot.acq_date)
            for lot in rep.open_lots
            if lot.instrument_id == old
        ),
        key=lambda x: x[2],
    )
    child = sorted(
        (
            (lot.remaining_units, lot.remaining_cost, lot.acq_date)
            for lot in rep.open_lots
            if lot.instrument_id == new
        ),
        key=lambda x: x[2],
    )
    assert parent == [
        (D(3), D("67.00"), date(2020, 1, 10)),
        (D(2), D("44.67"), date(2021, 1, 10)),
    ]
    # 5 old at 1 for 5 gives 1 whole new share; each purchase keeps its own part, cost and date.
    assert child == [
        (D("0.6"), D("33.00"), date(2020, 1, 10)),
        (D("0.4"), D("22.00"), date(2021, 1, 10)),
    ]
    assert sum(c for _u, c, _d in parent) + sum(c for _u, c, _d in child) == D("166.67")
    effects = [e for e in rep.share_action_effects if e.action_kind == "DEMERGER"]
    assert len(effects) == 1
    assert effects[0].cost_before == D("166.67")
    assert effects[0].new_cost_total == D("55.00")
    assert effects[0].units_after == D(1)
    assert effects[0].dropped_units == D(0)


def test_demerger_without_new_company_stays_parent_only_and_says_new_holding_missing(
    world: World,
) -> None:
    inst = world.instrument(name="Parent Ltd", isin="INE000A01011")
    world.buy(world.acc_a, inst, "2020-01-10", "10", "1000")
    with world.client() as client:
        p = client.post(
            "/api/corporate-actions/preview",
            json=_body(
                inst,
                action_kind="DEMERGER",
                ex_date="2024-01-01",
                retained_cost_pct="80",
            ),
            headers=ORIGIN,
        )
        assert p.status_code == 200, p.text
        assert any("new holding is missing" in w for w in p.json()["warnings"])
        r = client.post(
            "/api/corporate-actions",
            json=_body(
                inst,
                action_kind="DEMERGER",
                ex_date="2024-01-01",
                retained_cost_pct="80",
            ),
            headers=ORIGIN,
        )
        assert r.status_code == 200, r.text
        # Naming a new company without giving the cost share is refused (never guessed).
        bad = client.post(
            "/api/corporate-actions",
            json=_body(
                inst,
                action_kind="DEMERGER",
                ex_date="2024-02-01",
                new_isin="INE000A01012",
                new_name="Result Ltd",
            ),
            headers=ORIGIN,
        )
        assert bad.status_code == 400 and "share of the cost" in bad.json()["detail"]
    (lot,) = replay_lots(load_ledger(world.conn)).open_lots
    assert lot.instrument_id == inst and lot.remaining_cost == D("800.00")


def test_demerger_statement_balance_and_credit_do_not_double_count_in_any_order_and_after_undo(
    world: World,
) -> None:
    old = world.instrument(name="Parent Ltd", isin="INE000A01011")
    new = world.instrument(name="Result Ltd", isin="INE000A01012")
    world.buy(world.acc_a, old, "2020-01-10", "10", "1000")
    d = parse_draft(
        instrument_id=old,
        action_kind="DEMERGER",
        ex_date="2024-01-01",
        ratio_num="1",
        ratio_den="4",
        new_instrument_id=new,
        new_cost_pct="25",
    )
    # 10 old -> 2.5 new shares, credited as 2 whole shares; the fraction's cost stays on them.
    credit_csv = _csv(
        [
            (
                "A1",
                "equity",
                "INE000A01012",
                "RESULT",
                "Result Ltd",
                "BUY",
                "2024-01-05",
                "2",
                "0",
                "0",
                "0",
                "Example Broking",
            )
        ]
    )
    # Order A: import the statement credit first, then save the demerger action.
    res, _ = _import(world.conn, world.cfg, credit_csv, "credit.csv")
    create_action(world.conn, d)
    rep = replay_lots(load_ledger(world.conn))
    child = [lot for lot in rep.open_lots if lot.instrument_id == new]
    assert sum((lot.remaining_units for lot in child), D(0)) == D(2)
    assert sum((lot.cost_with_fees for lot in child), D(0)) == D("250")
    (holding,) = [h for h in compute_holdings(load_ledger(world.conn), rep) if h.instrument_id == new]
    assert "0.5" in (holding.quality_note or "") and "cash" in (holding.quality_note or "")
    # Undo the import and import it again: still 2, never 4 or 5.
    reverse_import(world.conn, res.import_file_id)
    assert sum((lot.remaining_units for lot in replay_lots(load_ledger(world.conn)).open_lots if lot.instrument_id == new), D(0)) == D(2)
    res2, _ = _import(world.conn, world.cfg, credit_csv, "credit.csv")
    assert sum((lot.remaining_units for lot in replay_lots(load_ledger(world.conn)).open_lots if lot.instrument_id == new), D(0)) == D(2)

    # Order B: a fresh database, action first and the credit metadata stored directly.
    w2 = World(world.cfg.data_dir.parent / "b")
    try:
        old2 = w2.instrument(name="Parent Ltd", isin="INE000A01011")
        new2 = w2.instrument(name="Result Ltd", isin="INE000A01012")
        w2.buy(w2.acc_a, old2, "2020-01-10", "10", "1000")
        create_action(
            w2.conn,
            parse_draft(
                instrument_id=old2,
                action_kind="DEMERGER",
                ex_date="2024-01-01",
                ratio_num="1",
                ratio_den="4",
                new_instrument_id=new2,
                new_cost_pct="25",
            ),
        )
        w2.event(
            w2.acc_a,
            new2,
            "TRANSFER_IN",
            "2024-01-05",
            "2",
            "0",
            detail={"narration": "Demerger Credit", "description": "Demerger Credit"},
        )
        rep2 = replay_lots(load_ledger(w2.conn))
        assert sum((lot.remaining_units for lot in rep2.open_lots if lot.instrument_id == new2), D(0)) == D(2)
        # The statement balance of 2 whole shares matches the action's 2 whole shares.
        _snapshot(w2.conn, w2.acc_a, new2, "2024-01-06", "2")
        ledger2 = load_ledger(w2.conn)
        rows = [r for r in compute_reconcile(ledger2) if r.instrument_id == new2]
        assert rows and rows[0].status == "match"
    finally:
        w2.conn.close()


def test_demerger_statement_balance_opening_lot_adds_only_the_difference(world: World) -> None:
    old = world.instrument(name="Parent Ltd", isin="INE000A01011")
    new = world.instrument(name="Result Ltd", isin="INE000A01012")
    world.buy(world.acc_a, old, "2020-01-10", "10", "1000")
    create_action(
        world.conn,
        parse_draft(
            instrument_id=old,
            action_kind="DEMERGER",
            ex_date="2024-01-01",
            ratio_num="1",
            ratio_den="2",
            new_instrument_id=new,
            new_cost_pct="25",
        ),
    )
    # 5 new shares from the action; a statement balance of 5 adds nothing.
    world.event(
        world.acc_a,
        new,
        "OPENING_LOT",
        "2024-01-05",
        "5",
        "100",
        detail={
            "opening_balance_only": True,
            "demat_opening_balance": True,
            "cost_known": False,
            "acquired_known": False,
        },
    )
    ledger = load_ledger(world.conn)
    rep = replay_lots(ledger)
    assert sum((lot.remaining_units for lot in rep.open_lots if lot.instrument_id == new), D(0)) == D(5)
    # The opening balance event adds 0 units because the action's 5 are already on record.
    opening = next(ev for ev in ledger.events if ev.event_type == "OPENING_LOT")
    assert opening.quantity == D(0) and opening.statement_units == D(5)


# ---------------------------------------------------------------------------------------
# 4. Split with a new ISIN, no duplicate, live price
# ---------------------------------------------------------------------------------------


def test_split_with_a_new_isin_keeps_units_history_and_a_live_price_without_duplicate(
    world: World,
) -> None:
    old = world.instrument(name="Split Ltd", isin="INE000A01011")
    new = world.instrument(name="Split Ltd", isin="INE000A01012")
    world.price(new, "60", on="2026-12-09")
    old_csv = _csv(
        [("A1", "equity", "INE000A01011", "SPLIT", "Split Ltd", "BUY", "2020-01-10", "100", "100", "10000", "0")]
    )
    _import(world.conn, world.cfg, old_csv, "split-buy.csv")
    world.action(old, "SPLIT", "2024-01-01", "10", "1")
    # The new ISIN exists with a live price; link the old instrument to it.
    create_action(
        world.conn,
        parse_draft(
            instrument_id=old,
            action_kind="ISIN_CHANGE",
            ex_date="2025-01-01",
            new_isin="INE000A01012",
            new_instrument_id=new,
        ),
    )
    ledger = load_ledger(world.conn, as_of=TODAY)
    holdings = compute_holdings(ledger)
    assert len(holdings) == 1
    h = holdings[0]
    assert (h.instrument_id, h.units, h.cost_basis) == (new, D(1000), D(10000))
    assert h.latest_price == D(60) and h.price_date == date(2026, 12, 9)
    # Old statement with old ISIN is a duplicate, and the old instrument has no holding row.
    assert [d.status for d in preview_import(world.conn, old_csv, "split-buy.csv").diff_events] == ["duplicate"]


# ---------------------------------------------------------------------------------------
# 5. Returns
# ---------------------------------------------------------------------------------------


def test_merger_is_return_neutral_when_both_sides_are_counted_and_unknown_when_one_side(
    world: World,
) -> None:
    old = world.instrument(name="Old Ltd", isin="INE000A01011")
    new = world.instrument(name="New Ltd", isin="INE000A01012")
    world.buy(world.acc_a, old, "2020-01-10", "10", "1000")
    world.price(old, "100", on="2023-12-31")
    world.price(new, "200", on="2024-01-02")
    world.price(new, "200", on="2026-12-09")
    create_action(
        world.conn,
        parse_draft(
            instrument_id=old,
            action_kind="MERGER",
            ex_date="2024-01-01",
            ratio_num="1",
            ratio_den="2",
            new_instrument_id=new,
        ),
    )
    ledger = load_ledger(world.conn, as_of=TODAY)
    rep = replay_lots(ledger)
    holdings = compute_holdings(ledger, rep)
    totals = portfolio_totals(ledger, holdings, replay=rep)
    left = returns_left_out(ledger, rep)
    assert old not in left.reasons and new not in left.reasons
    # One purchase of 1,000 and one terminal value of 10 x 200 / 2 = 1,000 -> 0%.
    assert totals.xirr.rate_pct == D("0.0")
    twr = twr_and_series(ledger, date(2020, 1, 10), TODAY)
    assert twr.twr_pct == D("0.0")
    # Counting only the new company (its own holding view) leaves the return unknown with a reason.
    single = returns_left_out(ledger, rep, instrument_id=new)
    assert "corporate_action_side" in single.reasons.get(new, ())
    assert "corporate_action_side" in single.twr_reasons.get(new, ())
    # Counting only the old company is unknown too.
    single_old = returns_left_out(ledger, rep, instrument_id=old)
    assert "corporate_action_side" in single_old.reasons.get(old, ())


def test_switch_in_merger_with_entered_cost_counts_money_in_once(world: World) -> None:
    old = world.instrument("mutual_fund", "Old Fund", "INF000A01011")
    new = world.instrument("mutual_fund", "New Fund", "INF000A01012")
    # An unmatched merged-out fund exists for the person, so the merged holding is left out of
    # XIRR with a reason and no other holding is left out (docs/tax-rules.md).
    world.event(world.acc_a, old, "SWITCH_OUT_MERGER", "2019-05-01", "100", "800")
    world.event(world.acc_a, new, "BUY", "2024-01-01", "100", "1000")
    world.event(
        world.acc_a,
        new,
        "SWITCH_IN_MERGER",
        "2019-05-03",
        "200",
        "800",
        detail={
            "cost_known": True,
            "acquired_known": True,
            "original_acq_date": "2019-05-01",
            "description": "Scheme merger allotment",
        },
    )
    world.event(world.acc_a, new, "SELL", "2026-12-19", "300", "2700")
    ledger = load_ledger(world.conn, as_of=date(2026, 12, 19))
    holdings = compute_holdings(ledger, pan=PAN_A)
    totals = portfolio_totals(ledger, holdings, pan=PAN_A)
    left = returns_left_out(ledger, pan=PAN_A)
    assert "corporate_action_side" in left.reasons.get(new, ())
    assert "corporate_action_side" not in left.reasons.get(old, ())
    assert totals.xirr.rate_pct is None


def test_switch_in_merger_with_ordinary_other_fund_purchase_stays_known(world: World) -> None:
    old = world.instrument("mutual_fund", "Old Fund", "INF000A01011")
    new = world.instrument("mutual_fund", "New Fund", "INF000A01012")
    world.event(world.acc_a, old, "BUY", "2019-05-01", "100", "800")
    world.event(world.acc_a, new, "BUY", "2024-01-01", "100", "1000")
    world.event(
        world.acc_a,
        new,
        "SWITCH_IN_MERGER",
        "2025-06-15",
        "200",
        "800",
        detail={
            "cost_known": True,
            "acquired_known": True,
            "original_acq_date": "2019-05-01",
            "description": "Scheme merger allotment",
        },
    )
    world.price(new, "1", on="2024-01-01")
    world.price(new, "1.5", on="2025-06-15")
    ledger = load_ledger(world.conn, as_of=date(2025, 6, 15))
    left = returns_left_out(ledger, pan=PAN_A)
    assert "corporate_action_side" not in left.reasons.get(new, ())
    twr = twr_and_series(ledger, date(2024, 1, 1), date(2025, 6, 15), pan=PAN_A)
    # The merger units arrive at market value on their arrival day (#164), not at the old cost.
    assert twr.twr_pct == D("32.1")


def test_switch_in_merger_flow_is_not_free_growth_in_twr(world: World) -> None:
    old = world.instrument("mutual_fund", "Old Fund", "INF000A01011")
    new = world.instrument("mutual_fund", "New Fund", "INF000A01012")
    world.event(
        world.acc_a,
        old,
        "OPENING_LOT",
        "2019-05-01",
        "100",
        "0",
        detail={"cost_known": False, "acquired_known": False},
    )
    world.event(world.acc_a, new, "BUY", "2024-01-01", "1000", "1000", detail={"cost_known": True})
    world.event(
        world.acc_a,
        new,
        "SWITCH_IN_MERGER",
        "2025-06-15",
        "200",
        "800",
        detail={
            "cost_known": True,
            "acquired_known": True,
            "original_acq_date": "2019-05-01",
            "description": "Scheme merger allotment",
        },
    )
    world.price(new, "1", on="2024-01-01")
    world.price(new, "1.5", on="2025-06-15")
    ledger = load_ledger(world.conn, as_of=date(2025, 6, 15))
    twr = twr_and_series(ledger, date(2024, 1, 1), date(2025, 6, 15), pan=PAN_A)
    # Value 1,000 -> 1,800 with a +300 market-value arrival on the last day (#164):
    # (1,800 - 300) / 1,000 = 1.5, annualised 32.1%.
    assert twr.twr_pct == D("32.1")


# ---------------------------------------------------------------------------------------
# 6. Data Health suggestion, never linked automatically
# ---------------------------------------------------------------------------------------


def test_data_health_suggests_and_confirms_an_isin_link_without_linking_automatically(
    world: World,
) -> None:
    old = world.instrument(name="Alpha Ltd", isin="INE000A01011")
    world.buy(world.acc_a, old, "2020-01-10", "10", "1000")
    world.price(old, "100", on="2026-11-30")
    with write_tx(world.conn):
        world.conn.execute("UPDATE instruments SET ticker = 'ALPHA' WHERE id = ?", (old,))
    for day in ("2026-12-01", "2026-12-02"):
        _upsert_latest(
            world.conn,
            [BhavcopyRow(date.fromisoformat(day), "ALPHA", "EQ", "INE000A01012", D("110"), D("100"))],
        )
    new = world.conn.execute("SELECT id FROM instruments WHERE isin = 'INE000A01012'").fetchone()["id"]
    # No price was stored for a share nobody held.
    assert world.conn.execute(
        "SELECT count(*) FROM prices WHERE instrument_id = ?", (new,)
    ).fetchone()[0] == 0
    ledger = load_ledger(world.conn, as_of=TODAY)
    health = build_data_health(ledger, world.conn, world.cfg, today=TODAY)
    items = [it for it in health["items"] if it["code"] == "isin_link_suggestion"]
    assert len(items) == 1
    from urllib.parse import parse_qs, urlsplit

    qs = parse_qs(urlsplit(items[0]["link_path"]).query)
    suggestion = {
        "old_instrument_id": int(qs["isin_link_old_id"][0]),
        "new_instrument_id": int(qs["isin_link_new_id"][0]),
        "old_isin": qs["isin_link_old"][0],
        "new_isin": qs["isin_link_new"][0],
        "changed_on": qs["isin_link_on"][0],
    }
    assert suggestion["old_instrument_id"] == old
    assert suggestion["new_instrument_id"] == new
    assert suggestion["old_isin"] == "INE000A01011" and suggestion["new_isin"] == "INE000A01012"
    assert suggestion["changed_on"] == "2026-12-01"
    # Nothing was linked by the suggestion.
    assert world.conn.execute("SELECT count(*) FROM instrument_links").fetchone()[0] == 0
    assert compute_holdings(load_ledger(world.conn))[0].instrument_id == old
    # Confirming the link uses the ordinary corporate action API.
    with world.client() as client:
        r = client.post(
            "/api/corporate-actions",
            json={
                "instrument_id": suggestion["old_instrument_id"],
                "action_kind": "ISIN_CHANGE",
                "ex_date": suggestion["changed_on"],
                "ratio_num": "1",
                "ratio_den": "1",
                "new_isin": suggestion["new_isin"],
                "new_instrument_id": suggestion["new_instrument_id"],
            },
            headers=ORIGIN,
        )
        assert r.status_code == 200, r.text
    ledger2 = load_ledger(world.conn, as_of=TODAY)
    (holding,) = compute_holdings(ledger2)
    assert (holding.instrument_id, holding.units, holding.cost_basis) == (new, D(10), D(1000))
    health2 = build_data_health(ledger2, world.conn, world.cfg, today=TODAY)
    assert not [it for it in health2["items"] if it["code"] == "isin_link_suggestion"]


def test_file_with_the_old_isin_is_not_moved_to_the_new_one_by_its_ticker(world: World) -> None:
    """A purchase from before a face-value split keeps the ISIN in the file.

    The catalogue already has the new ISIN with the same ticker, as after the first price update.
    Counting the 10 old shares as 10 new ones gave a value that was wrong by the split factor and
    said to be exact.
    """

    def update_prices(day: str) -> None:
        row = BhavcopyRow(date.fromisoformat(day), "ALPHA", "EQ", "INE000A01012", D("110"), D("100"))
        _upsert_latest(world.conn, [row])

    update_prices("2026-12-08")
    raw = zerodha_file([("ALPHA", "INE000A01011", "2021-06-01", "buy", "10", "1100.00", "T1")])
    (account,) = preview_import(world.conn, raw, "tradebook.csv").unconfirmed_accounts
    confirmed = {account.account_key: PAN_A}
    preview = preview_import(world.conn, raw, "tradebook.csv", pan_confirmations=confirmed)
    commit_import(world.conn, world.cfg, preview, raw, pan_confirmations=confirmed)
    update_prices("2026-12-09")
    ledger = load_ledger(world.conn, as_of=TODAY)
    (holding,) = compute_holdings(ledger)
    assert (holding.isin, holding.units, holding.market_value) == ("INE000A01011", D(10), None)
    health = build_data_health(ledger, world.conn, world.cfg, today=TODAY)
    assert [it["code"] for it in health["items"]].count("isin_link_suggestion") == 1


# ---------------------------------------------------------------------------------------
# 7. Archive round trip and unsupported kinds refused in archive
# ---------------------------------------------------------------------------------------


def test_archive_keeps_former_isins_links_and_new_company_of_actions(world: World, tmp_path: Path) -> None:
    old = world.instrument(name="Old Ltd", isin="INE000A01011")
    new = world.instrument(name="New Ltd", isin="INE000A01012")
    world.buy(world.acc_a, old, "2020-01-10", "10", "1000")
    create_action(
        world.conn,
        parse_draft(
            instrument_id=old,
            action_kind="ISIN_CHANGE",
            ex_date="2024-01-01",
            new_isin="INE000A01012",
            new_instrument_id=new,
        ),
    )
    old2 = world.instrument(name="Parent Ltd", isin="INE000A01013")
    new2 = world.instrument(name="Result Ltd", isin="INE000A01014")
    world.buy(world.acc_a, old2, "2020-01-10", "10", "1000")
    create_action(
        world.conn,
        parse_draft(
            instrument_id=old2,
            action_kind="DEMERGER",
            ex_date="2025-01-01",
            ratio_num="1",
            ratio_den="2",
            new_instrument_id=new2,
            new_cost_pct="40",
        ),
    )
    archive = export_ledger_archive(world.conn)
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        assert "instrument_links.csv" in zf.namelist()
        assert "instrument_former_isins.csv" not in zf.namelist()
        rows = list(csv.DictReader(io.StringIO(zf.read("corporate_actions.csv").decode())))
        assert any(r["action_kind"] == "ISIN_CHANGE" and r["new_instrument_id"] == str(new) for r in rows)
        assert any(r["action_kind"] == "DEMERGER" and r["new_instrument_id"] == str(new2) for r in rows)
    # Import into a fresh database and check the figures and old ISIN lookup survive.
    from chavanni.core.config import Config
    from chavanni.core.db.connect import connect_rw
    from chavanni.core.db.migrate import migrate

    cfg2 = Config.load(data_dir=tmp_path / "dst" / "data", config_dir=tmp_path / "dst" / "cfg")
    cfg2.ensure_dirs()
    migrate(cfg2.db_path)
    conn2 = connect_rw(cfg2.db_path)
    try:
        prev = preview_import(conn2, archive, "ledger.zip")
        commit_import(conn2, cfg2, prev, archive)
        assert resolve_isin_id(conn2, "INE000A01011") == new
        ledger2 = load_ledger(conn2, as_of=TODAY)
        holdings = {
            h.instrument_id: (h.units, h.cost_basis) for h in compute_holdings(ledger2)
        }
        assert holdings[new] == (D(10), D(1000))
        assert holdings[old2] == (D(10), D("600.00"))
        assert holdings[new2] == (D(5), D("400.00"))
    finally:
        conn2.close()


def test_archive_refuses_an_unsupported_corporate_action_kind(world: World) -> None:
    inst = world.instrument(name="Alpha Ltd", isin="INE000A01011")
    world.buy(world.acc_a, inst, "2020-01-10", "10", "1000")
    create_action(world.conn, parse_draft(instrument_id=inst, action_kind="BONUS", ex_date="2021-03-01", ratio_num="1", ratio_den="2"))
    archive = export_ledger_archive(world.conn)
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        files = {n: zf.read(n) for n in zf.namelist()}
    rows = list(csv.reader(io.StringIO(files["corporate_actions.csv"].decode())))
    rows[1][rows[0].index("action_kind")] = "SPIN_OFF"
    buf = io.StringIO()
    csv.writer(buf, lineterminator="\n").writerows(rows)
    files["corporate_actions.csv"] = buf.getvalue().encode()
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    with pytest.raises(IngestionError) as exc:
        preview_import(world.conn, out.getvalue(), "bad.zip")
    assert "action_kind is unknown" in str(exc.value)
