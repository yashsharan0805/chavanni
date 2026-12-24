"""Issue #200: previews, names, CSV headings and Reconcile notes that misled or stayed silent.

All names and figures are made up; the expected units and costs are worked out by hand.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

import tests.ingest.test_import_guidance as base
from chavanni.core.feeds.nse_bhavcopy import BhavcopyRow, _upsert_latest
from chavanni.core.ingest.models import IngestionError
from chavanni.core.ingest.parsers import mapped_columns
from chavanni.core.ingest.parsers.chavanni_csv import parse_chavanni_csv
from chavanni.core.ingest.parsers.mapped import analyze_mapping
from chavanni.core.ingest.parsers.zerodha import parse_zerodha_tradebook
from chavanni.core.ingest.pipeline import commit_import, preview_import
from chavanni.core.ledger.account_links import set_account_link
from chavanni.core.ledger.engine import compute_reconcile
from tests.ingest.test_csv_quotation_handling import (
    CH_HEAD,
    ZERODHA_HEADING,
    _chavanni_row,
    _zerodha_row,
)
from tests.ingest.test_import_batch_edge_cases import (
    HDFC,
    PAN,
    SOURCE_BO,
    TARGET_BO,
    _add_pan,
    _confirm,
    _holding,
    _insert_event,
    _own_demat_preview,
    _setup,
    _udiff_file,
)
from tests.ledger.test_demat_statement_balances import _statement_spec
from tests.ledger.test_same_day_units_and_part_settlement import (
    PAN_A,
    World,
    _add_demat,
    _import,
    _ledger,
    _total_units,
    chavanni_file,
)

D = Decimal
DEMAT = "1208160011111111"

# --------------------------------------------------------------------------- opening balances


def _broker_file(name: str, rows: list[tuple[str, str, int]]) -> bytes:
    return chavanni_file(
        [
            (name, PAN_A, "equity", HDFC, "", "HDFC BANK LTD", side, day, units, 100, 100 * units, 0)
            for side, day, units in rows
        ]
    )


def _demat_rows(rows: list[tuple[str, str, int, str]]) -> bytes:
    head = (
        f'"BO ID","{DEMAT}"\n"PAN","{PAN_A}"\n"Period","01-01-2025 to 31-03-2025"\n\n'
        '"Txn Date","Settlement ID","ISIN","Security Description","Debit/Credit","Quantity",'
        '"Current Balance","Counter Party BO ID","Description"\n'
    )
    return (
        head
        + "".join(
            f'"{day}","S{n}","{HDFC}","HDFC BANK LTD","{side}","{units}.000","0.000",'
            f'"1208160000000000","{words}"\n'
            for n, (day, side, units, words) in enumerate(rows)
        )
    ).encode()


def _statement(w: World, day: str, units: int):
    spec, model = _statement_spec(f"st-{day}-{units}", day, "11111111", HDFC, "HDFC BANK LTD", units)
    return _import(w, spec["raw"], spec["name"], model)[0]


def test_a_balance_that_changes_nothing_is_not_said_to_remove_units(tmp_path: Path) -> None:
    """22 bought, 12 sent away on 21 Jan, 5 more bought and not settled yet: the demat has 10.

    The balance is compared before the unsettled purchase, when the records still held 22.
    """
    w = World(tmp_path)
    try:
        _add_demat(w, DEMAT)
        trades = [("BUY", "2025-01-02", 22), ("BUY", "2025-01-20", 5)]
        _import(w, _broker_file("A", trades), "a.csv", None)
        rows = [
            ("03-01-2025", "CR", 22, "Market Purchase"),
            ("21-01-2025", "DR", 12, "Off Market Transfer"),
            ("23-01-2025", "CR", 5, "Market Purchase"),
        ]
        _import(w, _demat_rows(rows), "cdsl.csv", None)
        assert _total_units(*_ledger(w)) == D("15")
        prev = _statement(w, "22-01-2025", 10)
        assert _total_units(*_ledger(w)) == D("15")

        (row,) = [d for d in prev.diff_events if d.event_type == "OPENING_LOT"]
        (line,) = [text for text in prev.warnings if text.startswith("Opening balance")]
        # The Inbox labels a zero-unit balance "Already counted"; the line must say the same.
        assert row.quantity == 0
        assert (row.statement_units, row.statement_explained) == (D("10"), D("10"))
        assert row.reason == line
        assert line.endswith("Statement says 10 units, 10 already in your records. Already counted.")
    finally:
        w.conn.close()


def test_a_lowered_older_balance_says_its_units_are_explained_now(tmp_path: Path) -> None:
    w = World(tmp_path)
    try:
        _add_demat(w, DEMAT)
        _statement(w, "31-03-2025", 22)
        raw = _broker_file("A", [("BUY", "2025-01-02", 12)])
        prev = preview_import(w.conn, raw, "a.csv", pan_confirmations={})
        (line,) = [text for text in prev.warnings if text.startswith("Opening balance")]
        assert "removes 12 units it added before, because your other records now explain them" in line
        assert "It now adds 10 units" in line
        assert not any(text.startswith("Holdings for") for text in prev.warnings)
    finally:
        w.conn.close()


# --------------------------------------------------------------------------- names

INFY = "INE009A01021"


def _price_list(conn, symbol: str = "INFY") -> None:
    row = BhavcopyRow(date(2025, 9, 1), symbol, "EQ", INFY, D("1500"), D("1490"))
    _upsert_latest(conn, [row])


def _chavanni_buy(name: str, day: str, ticker: str = "INFY") -> bytes:
    return (
        f"{CH_HEAD}\nBroker,{PAN},equity,{INFY},{ticker},{name},BUY,{day},3,1500,4500,0\n"
    ).encode()


def _commit(cfg, conn, raw: bytes, filename: str) -> None:
    prev = preview_import(conn, raw, filename)
    commit_import(
        conn, cfg, prev, raw, pan_confirmations=_confirm(prev),
        depository_answers={g.group_key: "add" for g in prev.depository_groups if g.needs_answer},
    )


def _name(conn) -> str:
    return str(conn.execute("SELECT name FROM instruments WHERE isin = ?", (INFY,)).fetchone()[0])


def test_price_list_ticker_name_becomes_the_full_name_and_stays(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    _price_list(conn)
    assert _name(conn) == "INFY"
    # A tradebook only knows the ticker.
    _commit(cfg, conn, base.zerodha(("INFY", INFY, "2025-09-10", "buy", "3", "1500.00", "T1")), "t.csv")
    assert _name(conn) == "INFY"
    _commit(cfg, conn, _chavanni_buy("Infosys Ltd", "2025-09-11"), "a.csv")
    assert _name(conn) == "Infosys Ltd"
    # Neither a ticker, another spelling nor the price list replaces a full name.
    _commit(cfg, conn, _chavanni_buy("INFY", "2025-09-12"), "b.csv")
    _commit(cfg, conn, _chavanni_buy("INFOSYS LIMITED", "2025-09-13"), "c.csv")
    _price_list(conn)
    assert _name(conn) == "Infosys Ltd"
    conn.close()


def test_a_demat_statement_gives_the_full_name(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    _price_list(conn)
    raw = _udiff_file(
        bo=TARGET_BO, pan=PAN, day="12-09-2025", qty="4.000", narration="Market Purchase", counter_bo=""
    )
    raw = raw.replace(HDFC.encode(), INFY.encode()).replace(b"HDFC BANK LTD EQ", b"INFOSYS LIMITED")
    _commit(cfg, conn, raw, "cdsl.csv")
    assert _name(conn) == "INFOSYS LIMITED"
    conn.close()


@pytest.mark.parametrize(
    ("stored", "incoming", "expected"),
    [
        ("", "Infosys Ltd", "Infosys Ltd"),
        (" infy ", "Infosys Ltd", "Infosys Ltd"),
        ("My IT share", "Infosys Ltd", "My IT share"),
        ("INFY", "INFY-EQ", "INFY"),
        ("INFY", INFY, "INFY"),
        ("INFY", f"Security {INFY}", "INFY"),
        ("INFY", "500209", "INFY"),
        ("INFY", "N/A", "INFY"),
        ("INFY", "--", "INFY"),
        ("N/A", "Infosys Ltd", "Infosys Ltd"),
        ("unknown", "Infosys Ltd", "Infosys Ltd"),
        (f"Security {INFY}", "Infosys Ltd", "Infosys Ltd"),
        ("Infosys Ltd", "N/A", "Infosys Ltd"),
    ],
)
def test_only_a_ticker_or_empty_name_is_replaced(
    tmp_path: Path, stored: str, incoming: str, expected: str
) -> None:
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    _price_list(conn)
    conn.execute("UPDATE instruments SET name = ? WHERE isin = ?", (stored, INFY))
    _commit(cfg, conn, _chavanni_buy(incoming, "2025-09-11"), "a.csv")
    assert _name(conn) == expected
    conn.close()


@pytest.mark.parametrize("placeholder", ["N/A", "na", "None", "NULL", "-", "--", "Unknown", "n.a."])
def test_a_placeholder_name_never_blocks_the_full_name(tmp_path: Path, placeholder: str) -> None:
    """The placeholder comes first, both for a listed share and for one not seen before."""
    for case, listed in enumerate([True, False]):
        cfg, conn = _setup(tmp_path / str(case))
        _add_pan(conn, PAN, "Asha")
        if listed:
            _price_list(conn)
        _commit(cfg, conn, _chavanni_buy(placeholder, "2025-09-11"), "a.csv")
        assert _name(conn) == ("INFY" if listed else placeholder)
        _commit(cfg, conn, _chavanni_buy("Infosys Ltd", "2025-09-12"), "b.csv")
        assert _name(conn) == "Infosys Ltd"
        _commit(cfg, conn, _chavanni_buy(placeholder, "2025-09-13"), "c.csv")
        assert _name(conn) == "Infosys Ltd"
        conn.close()


@pytest.mark.parametrize(
    ("stored", "heading", "rows", "expected"),
    [
        ("INFY", "ISIN,Company", [f"{INFY},Infosys Ltd"], "Infosys Ltd"),
        ("INFY", "Symbol,Company", ["INFY,Infosys Ltd"], "Infosys Ltd"),
        ("N/A", "ISIN,Company", [f"{INFY},Infosys Ltd"], "Infosys Ltd"),
        # The first row has no name; the second gives it.
        ("INFY", "ISIN,Company", [f"{INFY},", f"{INFY},Infosys Ltd"], "Infosys Ltd"),
        ("INFY", "ISIN,Company", [f"{INFY},N/A"], "INFY"),
        ("My IT share", "ISIN,Company", [f"{INFY},Infosys Ltd"], "My IT share"),
    ],
)
def test_a_mapped_csv_gives_the_full_name(
    tmp_path: Path, stored: str, heading: str, rows: list[str], expected: str
) -> None:
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    _price_list(conn)
    conn.execute("UPDATE instruments SET name = ? WHERE isin = ?", (stored, INFY))
    raw = "".join(
        f"{line}\n"
        for line in [
            f"Date,{heading},Type,Quantity,Price",
            *(f"2025-09-1{n},{row},buy,3,1500" for n, row in enumerate(rows)),
        ]
    ).encode()
    mapping = {
        "fields": ["date", "isin" if "ISIN" in heading else "ticker", "name", "type", "quantity", "price"],
        "columns": raw.decode().splitlines()[0].split(","),
        "kind": "shares_etf",
        "account_name": "Made Up",
    }
    plan = analyze_mapping(conn, raw, "m.csv", mapping=mapping)
    assert plan["can_preview"], (plan["errors"], plan["missing"])
    prev = preview_import(conn, raw, "m.csv", mapping=plan["mapping"])
    assert {d.instrument_name for d in prev.diff_events} == {expected}
    commit_import(conn, cfg, prev, raw, pan_confirmations=_confirm(prev))
    assert _name(conn) == expected
    assert conn.execute("SELECT count(*) FROM instruments WHERE ticker = 'INFY'").fetchone()[0] == 1
    conn.close()


# --------------------------------------------------------------------------- outside broker note


@pytest.mark.parametrize(
    ("in_demat", "link", "second_demat", "hint"),
    [
        (12, "outside", False, True),
        (10, "outside", False, True),
        (8, "outside", False, False),  # the demat holds fewer: the broker's 10 can't be in it
        (12, "demat", False, False),
        (12, "outside", True, False),  # with two demats this statement alone says nothing
    ],
)
def test_reconcile_points_out_an_outside_broker_the_only_demat_may_include(
    tmp_path: Path, in_demat: int, link: str, second_demat: bool, hint: bool
) -> None:
    w = World(tmp_path)
    try:
        _add_demat(w, DEMAT)
        if second_demat:
            _add_demat(w, "1208160022222222")
        _import(w, _broker_file("A", [("BUY", "2025-01-10", 10)]), "a.csv", None)
        ids = {r[0]: int(r[1]) for r in w.conn.execute("SELECT external_id, id FROM accounts")}
        if link == "outside":
            set_account_link(w.conn, ids["A"], None, outside=True)
        else:
            set_account_link(w.conn, ids["A"], ids[DEMAT])
        _statement(w, "31-03-2025", in_demat)
        ledger, rep = _ledger(w)
        # The note never changes the units: an outside broker's 10 are still counted on top.
        assert _total_units(ledger, rep) == (D(in_demat + 10) if link == "outside" else D(12))
        (row,) = compute_reconcile(ledger)
        assert row.status == "match"
        if hint:
            text = row.outside_broker_hint or ""
            assert "May be counted twice" in text and "A (10 units)" in text
            assert f"on top of the {in_demat} in this statement" in text
        else:
            assert row.outside_broker_hint is None
    finally:
        w.conn.close()


@pytest.mark.parametrize(
    ("linked", "outside", "named", "words"),
    [
        # The linked broker explains all 12, so the outside broker's 10 are other units.
        (12, {"A": 10}, [], []),
        # It explains 5: there is room for 7.
        (5, {"A": 10}, [], []),
        (5, {"A": 7}, ["A"], ["the 7 in this statement that no other broker's trades explain"]),
        # Together they fit in 12; or each fits but not both; or only the smaller one fits.
        (0, {"A": 7, "B": 5}, ["A", "B"], ["are marked", "already includes them"]),
        (0, {"A": 10, "B": 5}, ["A", "B"], ["the units of one of them (there is no room for all)"]),
        (0, {"A": 13, "B": 5}, ["B"], ["is marked"]),
    ],
)
def test_the_outside_note_leaves_out_units_other_brokers_explain(
    tmp_path: Path, linked: int, outside: dict[str, int], named: list[str], words: list[str]
) -> None:
    w = World(tmp_path)
    try:
        _add_demat(w, DEMAT)
        for name, units in {**({"L": linked} if linked else {}), **outside}.items():
            _import(w, _broker_file(name, [("BUY", "2025-01-10", units)]), f"{name}.csv", None)
        ids = {r[0]: int(r[1]) for r in w.conn.execute("SELECT external_id, id FROM accounts")}
        for name in outside:
            set_account_link(w.conn, ids[name], None, outside=True)
        if linked:
            set_account_link(w.conn, ids["L"], ids[DEMAT])
        _statement(w, "31-03-2025", 12)
        ledger, rep = _ledger(w)
        assert _total_units(ledger, rep) == D(12 + sum(outside.values()))
        (row,) = compute_reconcile(ledger)
        assert row.status == "match"
        text = row.outside_broker_hint or ""
        assert [n for n, units in outside.items() if f"{n} ({units} units)" in text] == named
        assert bool(text) is bool(named)
        assert all(word in text for word in words), text
    finally:
        w.conn.close()


# --------------------------------------------------------------------------- damaged CSV heading

MAPPED_HEAD = "Stock Name,ISIN,Date,Buy/Sell,Quantity,Price"


def _swallow(heading: str, rows: list[str]) -> bytes:
    """The last heading and the first cell of the first row become one quoted cell."""
    before, last = heading.rsplit(",", 1)
    first, rest = rows[0].split(",", 1)
    return "\n".join([f'{before},"{last}', f'{first}",{rest}', *rows[1:], ""]).encode()


def _mapped_row(name: str) -> str:
    return f"{name},INE002A01018,2026-04-01,buy,1,100"


@pytest.mark.parametrize("count", [1, 3])
@pytest.mark.parametrize(
    ("heading", "make", "read", "last"),
    [
        (
            ZERODHA_HEADING,
            _zerodha_row,
            lambda raw: parse_zerodha_tradebook(raw, is_xlsx=False, filename="t.csv"),
            "order_execution_time",
        ),
        (CH_HEAD, lambda name: _chavanni_row(account=name), parse_chavanni_csv, "fees"),
        (MAPPED_HEAD, _mapped_row, lambda raw: mapped_columns.load_table(raw, "g.csv"), "Price"),
    ],
    ids=["zerodha", "chavanni", "mapped"],
)
def test_heading_that_swallowed_a_plain_text_cell_is_refused(heading, make, read, last, count) -> None:
    raw = _swallow(heading, [make(name) for name in ["DAYA", "DAYB", "DAYC"][:count]])
    with pytest.raises(IngestionError) as exc:
        read(raw)
    text = str(exc.value)
    assert f"line 1: a damaged quotation mark in the heading row joins the heading '{last}'" in text
    assert "that row would be lost" in text and "Excel or LibreOffice" in text


QUARTERS = "31-03-2025,30-06-2025,30-09-2025,31-12-2025"


@pytest.mark.parametrize(
    ("heading", "row"),
    [
        ('Date,Buy/Sell,"Stock\nName",31-03-2025,Quantity,Price', "2026-04-01,buy,Aaa,5,1,100"),
        # 12 capital letters are not an ISIN.
        ('Date,Buy/Sell,Quantity,"Net\nPrice",SECURITYNAME', "2026-04-01,buy,1,100,Aaa"),
        ('Date,Buy/Sell,Quantity,"Net\nPrice",SECURITYNAME', "2026-04-01,buy,1,100,"),
        # A date column with no values, with and without its trailing comma.
        ('Date,Name,Buy/Sell,Quantity,"Net\nPrice",31-03-2025', "2026-04-01,Aaa,buy,1,100,"),
        ('Date,Name,Buy/Sell,Quantity,"Net\nPrice",31-03-2025', "2026-04-01,Aaa,buy,1,100"),
        (
            'Date,Name,Buy/Sell,Quantity,"Net\nPrice",31-03-2025,30-06-2025',
            "2026-04-01,Aaa,buy,1,100,,",
        ),
        # Four empty quarters, with the trailing commas left out: as many cells as a trade has.
        (f'Date,Name,Buy/Sell,Quantity,"Net\nPrice",{QUARTERS}', "2026-04-01,Aaa,buy,1,100"),
        (f'Name,Date,Buy/Sell,Quantity,"Net\nPrice",{QUARTERS}', "Aaa,2026-04-01,buy,1,100"),
        ('Name,Date,Buy/Sell,Quantity,"Net\nPrice",2022,2023,2024', "Aaa,2026-04-01,buy,1,100"),
        ('Name,Quantity,Buy/Sell,Date,"Net\nPrice",2023,2024', "Aaa,1,buy,2026-04-01,100"),
    ],
)
def test_wrapped_heading_of_a_valid_file_is_still_read(heading: str, row: str) -> None:
    table = mapped_columns.load_table(f"{heading}\n{row}\n{row}\n".encode(), "g.csv")
    assert len(table.rows) == 2
    assert {"Stock Name", "Net Price"} & set(table.columns)


def test_swallowed_row_is_refused_when_rows_end_with_an_extra_comma() -> None:
    raw = _swallow(MAPPED_HEAD, [_mapped_row(name) + "," for name in ("DAYA", "DAYB")])
    with pytest.raises(IngestionError, match="that row would be lost"):
        mapped_columns.load_table(raw, "g.csv")


@pytest.mark.parametrize(
    ("heading", "first", "below"),
    [
        # Run-together headings, and the empty remarks field at the end of the row left out.
        (heading, first, below)
        for heading, first in [
            ("Stock,TradeDate,Side,TradeQty,TradePrice,Remarks", "DAYA,2026-04-01,buy,1,100"),
            ("Stock,TradeDate,SettleDate,Side,TradeQty,TradePrice,Remarks", "DAYA,2026-04-01,,buy,1,100"),
            ("Stock,TradeDate,Side,TradeQty,TradePrice,Remarks", "DAYA,2026-04-01,buy,1 Nos,Rs 100"),
        ]
        for below in (
            [first.replace("DAYA", "DAYB").replace(",,", ",2026-04-02,")] * 2,
            [first.replace("DAYA", "DAYB") + ",ok, later"] + [first.replace("DAYA", "DAYC")],
            *([[], ["Total,,,1,100"]] if "Nos" not in first else []),
        )
    ],
)
def test_swallowed_row_without_its_last_field_is_refused(
    heading: str, first: str, below: list[str]
) -> None:
    with pytest.raises(IngestionError, match="'Remarks' to the next row, so that row would be lost"):
        mapped_columns.load_table(_swallow(heading, [first, *below]), "g.csv")


# --------------------------------------------------------------------------- own-demat credits


def _source_debit(narration: str) -> bytes:
    return _udiff_file(
        bo=SOURCE_BO, pan=PAN, day="11-09-2025", qty="4.000", narration=narration, counter_bo=TARGET_BO
    ).replace(b'"CR"', b'"DR"')


@pytest.mark.parametrize("narration", ["Market Purchase", "ON-CR", "MCR 2025123"])
def test_skip_is_not_suggested_after_a_debit_whose_words_say_purchase(
    tmp_path: Path, narration: str
) -> None:
    """8 held and 4 already taken off: a debit can't be a purchase, so it may be this transfer."""
    cfg, conn, _source, raw, _prev, group = _own_demat_preview(tmp_path, held_units="8")
    assert group.suggested_answer == "skip"
    _commit(cfg, conn, _source_debit(narration), "source.csv")
    again = preview_import(conn, raw, "target.csv")
    assert all(g.suggested_answer is None for g in again.depository_groups)
    conn.close()


def test_skip_is_still_suggested_after_an_earlier_market_sale(tmp_path: Path) -> None:
    cfg, conn, _source, raw, _prev, _group = _own_demat_preview(tmp_path, held_units="8")
    _commit(cfg, conn, _source_debit("Market Sale"), "source.csv")
    again = preview_import(conn, raw, "target.csv")
    group = next(g for g in again.depository_groups if g.needs_answer)
    assert group.suggested_answer == "skip"
    conn.close()


@pytest.mark.parametrize("cost_known", [True, False])
@pytest.mark.parametrize("by_hand", [False, True])
def test_credit_question_says_whether_add_keeps_the_cost(
    tmp_path: Path, by_hand: bool, cost_known: bool
) -> None:
    """8 units at the source, 4 of them moved: the words must fit the cost that Add gives."""
    cfg, conn, source, raw, _prev, group = _own_demat_preview(
        tmp_path, held=cost_known, held_units="8"
    )
    assert group.add_keeps_cost is False  # no transfer out is recorded yet
    inst = int(conn.execute("SELECT instrument_id FROM ledger_events LIMIT 1").fetchone()[0])
    if not cost_known:
        _insert_event(
            conn, account_id=source, instrument_id=inst, day="2025-08-01", quantity="8",
            price="0", amount="0", event_type="OPENING_LOT",
        )
    if by_hand:
        _insert_event(
            conn, account_id=source, instrument_id=inst, day="2025-09-11", quantity="4",
            price="0", amount="0", event_type="TRANSFER_OUT",
        )
    else:
        _commit(cfg, conn, _source_debit("Off Market Transfer"), "source.csv")
    prev = preview_import(conn, raw, "target.csv")
    (group,) = [g for g in prev.depository_groups if g.needs_answer]
    assert group.add_keeps_cost is cost_known
    if cost_known:
        assert "add them with the cost already recorded in CDSL" in group.reason
        assert SOURCE_BO in group.reason and "cost unknown" not in group.reason
    else:
        assert "add them (cost unknown) or skip them." in group.reason
    _commit(cfg, conn, raw, "target.csv")
    # 8 bought for 8,000: all of the cost is still there after Add.
    assert _holding(conn).cost_basis == (D("8000.00") if cost_known else None)
    conn.close()
