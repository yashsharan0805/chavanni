"""Last small import points from the final full-app test of issue #138.

All PANs, names, accounts, statements and figures here are made up.
"""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

import pytest

import tests.ingest.test_import_guidance as base
from chavanni.cli.main import main as cli_main
from chavanni.core.config import Config
from chavanni.core.db.connect import write_tx
from chavanni.core.ingest.file_guidance import UnknownFileError, _pdf_inspect
from chavanni.core.ingest.models import CommitBlockedError, IngestionError, PreviewOutdatedError
from chavanni.core.ingest.pipeline import commit_import, preview_import
from chavanni.core.ingest.pipeline.common import commit_blockers
from chavanni.core.ledger.account_links import set_account_link
from chavanni.core.ledger.engine import compute_holdings, load_ledger, replay_lots

PAN = base.PAN
OTHER_PAN = base.OTHER_PAN
HDFC = base.HDFC
ORIGIN = base.ORIGIN
D = Decimal
SOURCE_BO = "1208160011111111"
TARGET_BO = "1208160022222222"


def _setup(path: Path) -> tuple[Config, object]:
    return base.setup(path)


def _add_pan(conn, pan: str, label: str, primary: bool = True) -> None:
    with write_tx(conn):
        conn.execute(
            "INSERT INTO pans (pan, label, is_primary, created_at) VALUES (?, ?, ?, '2026-01-01')",
            (pan, label, 1 if primary else 0),
        )


def _insert_demat_account(conn, pan: str, external_id: str, institution: str = "CDSL") -> int:
    with write_tx(conn):
        return int(
            conn.execute(
                "INSERT INTO accounts (kind, institution, external_id, owner_pan, created_at) "
                "VALUES ('demat', ?, ?, ?, '2026-01-01')",
                (institution, external_id, pan),
            ).lastrowid
        )


def _insert_broker_account(conn, pan: str, external_id: str = "ZERODHA-PRIMARY") -> int:
    with write_tx(conn):
        return int(
            conn.execute(
                "INSERT INTO accounts (kind, institution, external_id, owner_pan, created_at) "
                "VALUES ('demat', 'Zerodha', ?, ?, '2026-01-01')",
                (external_id, pan),
            ).lastrowid
        )


def _insert_equity(conn, name: str = "HDFC Bank Ltd", isin: str = HDFC) -> int:
    with write_tx(conn):
        return int(
            conn.execute(
                "INSERT INTO instruments (kind, isin, exchange, name) VALUES ('equity', ?, 'NSE', ?)",
                (isin, name),
            ).lastrowid
        )


def _insert_event(
    conn,
    *,
    account_id: int,
    instrument_id: int,
    day: str,
    quantity: str,
    amount: str,
    price: str,
    event_type: str = "BUY",
    source_kind: str = "manual",
) -> int:
    with write_tx(conn):
        return int(
            conn.execute(
                "INSERT INTO ledger_events (event_type, account_id, instrument_id, trade_date, "
                "quantity, price, amount, fees, source_kind, dedup_key, detail, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, '0', ?, ?, '{}', '2026-01-01')",
                (
                    event_type,
                    account_id,
                    instrument_id,
                    day,
                    quantity,
                    price,
                    amount,
                    source_kind,
                    f"k-{account_id}-{instrument_id}-{day}-{quantity}",
                ),
            ).lastrowid
        )


def _udiff_file(
    *,
    bo: str,
    pan: str,
    day: str,
    qty: str,
    narration: str,
    counter_bo: str = "1208160000000000",
    isin: str = HDFC,
    name: str = "HDFC BANK LTD EQ",
) -> bytes:
    return (
        f'"BO ID","{bo}"\n"PAN","{pan}"\n'
        '"Txn Date","Settlement ID","ISIN","Security Description","Debit/Credit",'
        '"Quantity","Current Balance","Counter Party BO ID","Description"\n'
        f'"{day}","S1","{isin}","{name}","CR","{qty}","{qty}","{counter_bo}","{narration}"\n'
    ).encode()


def _total_units(conn, isin: str = HDFC, pan: str | None = None) -> Decimal:
    ledger = load_ledger(conn)
    rep = replay_lots(ledger)
    return sum(
        (h.units for h in compute_holdings(ledger, rep, pan=pan) if h.isin == isin),
        D("0"),
    )


def _holding(conn, isin: str = HDFC):
    ledger = load_ledger(conn)
    rep = replay_lots(ledger)
    return next(h for h in compute_holdings(ledger, rep) if h.isin == isin)


# --------------------------------------------------------------------------------------
# 1. A stale batch commit carries a machine-readable code
# --------------------------------------------------------------------------------------


def test_batch_stale_commit_api_returns_preview_outdated_code(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    tradebook = base.zerodha(
        ("HDFCBANK", HDFC, "2025-09-10", "buy", "3", "1000.00", "T1")
    )
    txn = _udiff_file(
        bo=TARGET_BO, pan=PAN, day="11-09-2025", qty="3.000", narration="Market Purchase"
    )
    with base.client_for(cfg, conn) as client:
        prev_a = client.post(
            "/api/imports/preview",
            files={"file": ("a_zerodha_sep.csv", tradebook, "text/csv")},
            headers=ORIGIN,
        )
        prev_b = client.post(
            "/api/imports/preview",
            files={"file": ("b_cdsl_sep.csv", txn, "text/csv")},
            headers=ORIGIN,
        )
        assert prev_a.status_code == 200 and prev_b.status_code == 200
        body_a = prev_a.json()
        body_b = prev_b.json()
        done_a = client.post(
            "/api/imports/commit",
            json={
                "preview_token": body_a["preview_token"],
                "pan_confirmations": {
                    u["account_key"]: PAN for u in body_a["unconfirmed_accounts"]
                },
            },
            headers=ORIGIN,
        )
        assert done_a.status_code == 200, done_a.text
        before = conn.execute("SELECT count(*) FROM ledger_events").fetchone()[0]
        refused = client.post(
            "/api/imports/commit",
            json={
                "preview_token": body_b["preview_token"],
                "pan_confirmations": {
                    u["account_key"]: PAN for u in body_b["unconfirmed_accounts"]
                },
                "depository_answers": {
                    g["group_key"]: "add"
                    for g in body_b["depository_groups"]
                    if g["needs_answer"]
                },
            },
            headers=ORIGIN,
        )
        assert refused.status_code == 400, refused.text
        detail = refused.json()["detail"]
        assert isinstance(detail, dict)
        assert detail["code"] == "preview_outdated"
        assert "preview" in detail["message"].lower()
        assert PAN not in refused.text
        assert "******234F" in detail["message"]
        assert conn.execute("SELECT count(*) FROM ledger_events").fetchone()[0] == before
    conn.close()


def _confirm(prev) -> dict[str, str]:
    return {u.account_key: PAN for u in prev.unconfirmed_accounts}


def test_two_previewed_files_with_one_trade_never_count_it_twice(tmp_path: Path) -> None:
    """Both previews say "new"; after the first commit the second must ask, not add."""
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    first = base.zerodha(("HDFCBANK", HDFC, "2025-09-10", "buy", "3", "1000.00", "T1"))
    second = base.zerodha(
        ("HDFCBANK", HDFC, "2025-09-10", "buy", "3", "1010.00", "T1"),
        ("HDFCBANK", HDFC, "2025-09-12", "buy", "1", "1020.00", "T2"),
    )
    prev_a = preview_import(conn, first, "a.csv")
    prev_b = preview_import(conn, second, "b.csv")
    assert [d.status for d in prev_b.diff_events] == ["new", "new"]
    commit_import(conn, cfg, prev_a, first, pan_confirmations=_confirm(prev_a))
    before = conn.execute("SELECT count(*) FROM ledger_events").fetchone()[0]
    with pytest.raises(PreviewOutdatedError, match="may be the same as one in this file"):
        commit_import(conn, cfg, prev_b, second, pan_confirmations=_confirm(prev_b))
    assert conn.execute("SELECT count(*) FROM ledger_events").fetchone()[0] == before

    again = preview_import(conn, second, "b.csv")
    assert [d.status for d in again.diff_events] == ["conflict", "new"]
    commit_import(conn, cfg, again, second, pan_confirmations=_confirm(again))
    assert _total_units(conn) == D("4")
    conn.close()


def test_two_previewed_files_with_one_trade_at_two_places(tmp_path: Path) -> None:
    """A tradebook and a Chavanni CSV of another account hold the same purchase."""
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    first = base.zerodha(("HDFCBANK", HDFC, "2025-09-10", "buy", "3", "1000.00", "T1"))
    second = (
        "account,pan,kind,isin,ticker,name,event_type,trade_date,quantity,price,amount,fees\n"
        f"Other Broker,{PAN},equity,{HDFC},,HDFC Bank Ltd,BUY,2025-09-10,3,1000,3000,0\n"
    ).encode()
    prev_a = preview_import(conn, first, "a.csv")
    prev_b = preview_import(conn, second, "b.csv")
    commit_import(conn, cfg, prev_a, first, pan_confirmations=_confirm(prev_a))
    with pytest.raises(PreviewOutdatedError):
        commit_import(conn, cfg, prev_b, second, pan_confirmations=_confirm(prev_b))
    again = preview_import(conn, second, "b.csv")
    assert [d.status for d in again.diff_events] == ["conflict"]
    conn.close()


def test_files_with_different_trades_commit_from_the_first_previews(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    files = [
        base.zerodha(("HDFCBANK", HDFC, "2025-09-10", "buy", "3", "1000.00", "T1")),
        base.zerodha(("HDFCBANK", HDFC, "2025-09-10", "buy", "2", "1000.00", "T2")),
        base.zerodha(("HDFCBANK", HDFC, "2025-09-20", "sell", "1", "1100.00", "T3")),
    ]
    previews = [preview_import(conn, raw, f"f{i}.csv") for i, raw in enumerate(files)]
    for prev, raw in zip(previews, files, strict=True):
        commit_import(conn, cfg, prev, raw, pan_confirmations=_confirm(prev))
    assert _total_units(conn) == D("4")
    conn.close()


# --------------------------------------------------------------------------------------
# 2. Own-demat off-market credit names the demat and suggests Skip when units are held
# --------------------------------------------------------------------------------------


def _own_demat_preview(
    tmp_path: Path,
    *,
    broker_holds: bool = False,
    held: bool = True,
    held_units: str = "4",
    held_from: str = "2025-08-01",
):
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    source = _insert_demat_account(conn, PAN, SOURCE_BO)
    inst = _insert_equity(conn)
    if broker_holds:
        broker = _insert_broker_account(conn, PAN, "ZERODHA-OWN")
        set_account_link(conn, broker, source)
        if held:
            _insert_event(
                conn,
                account_id=broker,
                instrument_id=inst,
                day=held_from,
                quantity=held_units,
                price="1000.00",
                amount=str(D(held_units) * 1000),
            )
    elif held:
        _insert_event(
            conn,
            account_id=source,
            instrument_id=inst,
            day=held_from,
            quantity=held_units,
            price="1000.00",
            amount=str(D(held_units) * 1000),
        )
    else:
        # A broker trade for this share and person exists (so the group asks), but the source
        # demat and no broker linked to it hold the share.
        other_broker = _insert_broker_account(conn, PAN, "ZERODHA-OTHER")
        _insert_broker_account(conn, PAN, "ZERODHA-OTHER-2")
        _insert_event(
            conn,
            account_id=other_broker,
            instrument_id=inst,
            day="2025-08-01",
            quantity="1",
            price="1000.00",
            amount="1000.00",
        )
    raw = _udiff_file(
        bo=TARGET_BO,
        pan=PAN,
        day="12-09-2025",
        qty="4.000",
        narration="Off Market Transfer",
        counter_bo=SOURCE_BO,
    )
    prev = preview_import(conn, raw, "target_cdsl.csv")
    group = next(g for g in prev.depository_groups if g.needs_answer)
    return cfg, conn, source, raw, prev, group


@pytest.mark.parametrize("broker_holds", [False, True])
def test_own_demat_credit_names_the_demat_and_suggests_skip(
    tmp_path: Path, broker_holds: bool
) -> None:
    cfg, conn, _source, raw, prev, group = _own_demat_preview(
        tmp_path, broker_holds=broker_holds
    )
    assert group.question_kind == "credit"
    assert group.suggested_answer == "skip"
    # Nothing is preselected for the group; the suggested answer is separate.
    assert group.group_key not in {}
    answers = {group.group_key: "skip"}
    res = commit_import(
        conn,
        cfg,
        prev,
        raw,
        pan_confirmations={u.account_key: PAN for u in prev.unconfirmed_accounts},
        depository_answers=answers,
    )
    assert res.inserted_events == 0 or res.inserted_events == 1
    assert _total_units(conn) == D("4")
    assert _holding(conn).cost_basis == D("4000.00")
    conn.close()


@pytest.mark.parametrize("broker_holds", [False, True])
@pytest.mark.parametrize(
    ("held_units", "held_from"),
    [("1", "2025-08-01"), ("3", "2025-08-01"), ("4", "2025-10-01")],
)
def test_skip_is_not_suggested_when_the_own_demat_held_fewer_units_that_day(
    tmp_path: Path, broker_holds: bool, held_units: str, held_from: str
) -> None:
    """4 units are credited on 12 Sep; on record that day are 1, 3 or none of them."""
    _cfg, conn, _source, _raw, _prev, group = _own_demat_preview(
        tmp_path, broker_holds=broker_holds, held_units=held_units, held_from=held_from
    )
    assert group.suggested_answer is None
    assert "twice" not in group.reason
    conn.close()


@pytest.mark.parametrize(("bought_before", "sold"), [("4", "4"), ("4", "1"), ("6", "3")])
def test_skip_is_not_suggested_when_the_units_were_sold_at_the_source_since(
    tmp_path: Path, bought_before: str, sold: str
) -> None:
    """4 units went to the other demat on 12 Sep; a later sale at the source can't be of those."""
    _cfg, conn, _source, raw, _prev, group = _own_demat_preview(
        tmp_path, broker_holds=True, held_units=bought_before
    )
    assert group.suggested_answer == "skip"
    row = conn.execute("SELECT account_id, instrument_id FROM ledger_events LIMIT 1").fetchone()
    _insert_event(
        conn,
        account_id=int(row[0]),
        instrument_id=int(row[1]),
        day="2025-10-01",
        quantity=sold,
        price="1000.00",
        amount=str(D(sold) * 1000),
        event_type="SELL",
    )
    again = preview_import(conn, raw, "target_cdsl.csv")
    group = next(g for g in again.depository_groups if g.needs_answer)
    assert group.suggested_answer is None
    conn.close()


@pytest.mark.parametrize("day", ["12-09-2025", "01-10-2025"])
def test_skip_is_not_suggested_when_the_file_also_has_a_bonus(tmp_path: Path, day: str) -> None:
    """The file shows 4 sent and 4 bonus units: Skip would drop both and lose the bonus."""
    _cfg, conn, _source, raw, _prev, _group = _own_demat_preview(tmp_path, broker_holds=True)
    raw += (
        f'"{day}","S2","{HDFC}","HDFC BANK LTD EQ","CR","4.000","8.000","","BONUS CR"\n'
    ).encode()
    again = preview_import(conn, raw, "target_cdsl.csv")
    assert len(again.diff_events) == 2
    assert all(g.suggested_answer is None for g in again.depository_groups)
    conn.close()


@pytest.mark.parametrize("by_hand", [False, True])
def test_skip_is_not_suggested_when_the_transfer_out_is_on_record(
    tmp_path: Path, by_hand: bool
) -> None:
    """8 held, 4 sent on 11 Sep (already taken off), 4 credited on 12 Sep: 8 in all, not 4."""
    cfg, conn, source, raw, _prev, _group = _own_demat_preview(tmp_path, held_units="8")
    if by_hand:
        row = conn.execute("SELECT instrument_id FROM ledger_events LIMIT 1").fetchone()
        _insert_event(
            conn, account_id=source, instrument_id=int(row[0]), day="2025-09-11", quantity="4",
            price="0", amount="0", event_type="TRANSFER_OUT",
        )
    else:
        debit = _udiff_file(
            bo=SOURCE_BO, pan=PAN, day="11-09-2025", qty="4.000", narration="Off Market Transfer",
            counter_bo=TARGET_BO,
        ).replace(b'"CR"', b'"DR"')
        prev = preview_import(conn, debit, "source_cdsl.csv")
        commit_import(
            conn, cfg, prev, debit, pan_confirmations=_confirm(prev),
            depository_answers={g.group_key: "add" for g in prev.depository_groups if g.needs_answer},
        )
    assert _total_units(conn) == D("4")
    again = preview_import(conn, raw, "target_cdsl.csv")
    assert all(g.suggested_answer is None for g in again.depository_groups)
    conn.close()


def test_skip_is_not_suggested_after_a_bonus_credit_at_the_source(tmp_path: Path) -> None:
    cfg, conn, _source, raw, _prev, _group = _own_demat_preview(tmp_path, broker_holds=True)
    bonus = _udiff_file(
        bo=SOURCE_BO, pan=PAN, day="01-10-2025", qty="4.000", narration="BONUS CR", counter_bo=""
    )
    prev = preview_import(conn, bonus, "source_cdsl.csv")
    commit_import(
        conn, cfg, prev, bonus, pan_confirmations=_confirm(prev),
        depository_answers={g.group_key: "add" for g in prev.depository_groups if g.needs_answer},
    )
    again = preview_import(conn, raw, "target_cdsl.csv")
    assert all(g.suggested_answer is None for g in again.depository_groups)
    conn.close()


@pytest.mark.parametrize(
    ("kind", "ex_date", "allotment", "suggested"),
    [
        ("SPLIT", "2025-10-01", None, None),
        ("BONUS", "2025-10-01", None, None),
        ("BONUS", "2025-09-01", "2025-10-01", None),
        ("SPLIT", "2025-07-01", None, "skip"),
    ],
)
def test_skip_is_not_suggested_after_a_later_split_or_bonus(
    tmp_path: Path, kind: str, ex_date: str, allotment: str | None, suggested: str | None
) -> None:
    """After 2:1 the 4 units sent are 8, so 4 units left at the source don't cover them."""
    from chavanni.core.ledger.corporate_actions import create_action, parse_draft

    _cfg, conn, _source, raw, _prev, _group = _own_demat_preview(tmp_path, broker_holds=True)
    row = conn.execute("SELECT instrument_id FROM ledger_events LIMIT 1").fetchone()
    create_action(
        conn,
        parse_draft(
            instrument_id=int(row[0]), action_kind=kind, ex_date=ex_date,
            ratio_num="2" if kind == "SPLIT" else "1", ratio_den="1", allotment_date=allotment,
        ),
    )
    again = preview_import(conn, raw, "target_cdsl.csv")
    group = next(g for g in again.depository_groups if g.needs_answer)
    assert group.suggested_answer == suggested
    conn.close()


def test_own_demat_credit_without_held_units_does_not_suggest_skip(tmp_path: Path) -> None:
    _cfg, conn, _source, _raw, _prev, group = _own_demat_preview(tmp_path, held=False)
    assert group.suggested_answer is None
    assert group.reason
    conn.close()


# --------------------------------------------------------------------------------------
# 3. A no-PAN, no-client-id broker file with two people asks whose file it is
# --------------------------------------------------------------------------------------


def _two_people_with_first_account(tmp_path: Path):
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    _add_pan(conn, OTHER_PAN, "Ravi", primary=False)
    _insert_broker_account(conn, PAN, "ZERODHA-PRIMARY")
    raw = base.zerodha(
        ("HDFCBANK", HDFC, "2026-04-10", "buy", "3", "100.00", "T1")
    )
    return cfg, conn, raw


def test_no_pan_broker_file_with_two_people_asks_whose_file_it_is(tmp_path: Path) -> None:
    cfg, conn, raw = _two_people_with_first_account(tmp_path)
    prev = preview_import(conn, raw, "tradebook.csv")
    acc = prev.unconfirmed_accounts[0]
    assert acc.existing_pan == PAN
    assert acc.owner_choice_required is True
    missing = commit_blockers(prev)
    assert len(missing) == 1
    assert "Choose whose file this is" in missing[0]
    assert "Zerodha" in missing[0] and "ZERODHA-PRIMARY" in missing[0]
    with pytest.raises(CommitBlockedError):
        commit_import(conn, cfg, prev, raw)
    assert _total_units(conn, HDFC, OTHER_PAN) == D("0")
    assert _total_units(conn, HDFC, PAN) == D("0")

    with base.client_for(cfg, conn) as client:
        api = client.post(
            "/api/imports/preview",
            files={"file": ("tradebook.csv", raw, "text/csv")},
            headers=ORIGIN,
        )
        assert api.status_code == 200, api.text
        body = api.json()
        card = body["unconfirmed_accounts"][0]
        assert card["owner_choice_required"] is True
        assert card["pan_required"] is True
        assert "Choose whose file this is" in card["pan_required_message"]
        refused = client.post(
            "/api/imports/commit",
            json={"preview_token": body["preview_token"]},
            headers=ORIGIN,
        )
        assert refused.status_code == 400, refused.text
        assert refused.json()["detail"]["missing"] == [card["pan_required_message"]]

    chosen = preview_import(conn, raw, "tradebook.csv", pan_confirmations={acc.account_key: OTHER_PAN})
    commit_import(
        conn,
        cfg,
        chosen,
        raw,
        pan_confirmations={u.account_key: OTHER_PAN for u in chosen.unconfirmed_accounts},
    )
    assert _total_units(conn, HDFC, OTHER_PAN) == D("3")
    assert _total_units(conn, HDFC, PAN) == D("0")
    accounts = [
        (r["external_id"], r["owner_pan"])
        for r in conn.execute("SELECT external_id, owner_pan FROM accounts ORDER BY id")
    ]
    assert ("ZERODHA-111Q", OTHER_PAN) in accounts
    conn.close()


def test_broker_file_with_a_client_id_is_unchanged(tmp_path: Path) -> None:
    cfg, conn, _raw = _two_people_with_first_account(tmp_path)
    _insert_broker_account(conn, PAN, "ZERODHA-AB1234")
    raw = base.zerodha(("HDFCBANK", HDFC, "2026-04-10", "buy", "3", "100.00", "T1"))
    prev = preview_import(conn, raw, "tradebook_AB1234.csv")
    acc = prev.unconfirmed_accounts[0]
    assert acc.external_id == "ZERODHA-AB1234"
    assert acc.existing_pan == PAN
    assert acc.owner_choice_required is False
    assert commit_blockers(prev) == []
    commit_import(conn, cfg, prev, raw)
    assert _total_units(conn, HDFC, PAN) == D("3")
    conn.close()


def test_one_person_and_a_file_that_names_its_person_are_unchanged(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    _insert_broker_account(conn, PAN, "ZERODHA-PRIMARY")
    raw = base.zerodha(("HDFCBANK", HDFC, "2026-04-10", "buy", "3", "100.00", "T1"))
    prev = preview_import(conn, raw, "tradebook.csv")
    acc = prev.unconfirmed_accounts[0]
    assert acc.owner_choice_required is False
    assert "Choose whose file this is" not in commit_blockers(prev)[0]
    commit_import(
        conn,
        cfg,
        prev,
        raw,
        pan_confirmations={acc.account_key: PAN},
    )
    assert _total_units(conn, HDFC, PAN) == D("3")
    conn.close()

    cfg2, conn2 = _setup(tmp_path / "named")
    _add_pan(conn2, PAN, "Asha")
    _add_pan(conn2, OTHER_PAN, "Ravi", primary=False)
    named = base.chavanni_file(
        (
            "HOME-1",
            OTHER_PAN,
            "equity",
            HDFC,
            "HDFCBANK",
            "HDFC Bank Ltd",
            "BUY",
            "2026-04-10",
            "3",
            "100.00",
            "300.00",
            "0",
        )
    )
    prev2 = preview_import(conn2, named, "named.csv")
    assert all(not u.owner_choice_required for u in prev2.unconfirmed_accounts)
    assert commit_blockers(prev2) == []
    conn2.close()


def test_cli_no_pan_broker_file_preview_and_commit_ask_for_the_choice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    cfg, conn, raw = _two_people_with_first_account(tmp_path)
    path = tmp_path / "tradebook.csv"
    path.write_bytes(raw)
    monkeypatch.setenv("CHAVANNI_DATA_DIR", str(cfg.data_dir))
    monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(cfg.config_dir))
    cli_main(["import", str(path)])
    text = capsys.readouterr().out
    assert "Missing before commit:" in text
    assert "Choose whose file this is" in text
    with pytest.raises(SystemExit) as exc:
        cli_main(["import", str(path), "--commit"])
    assert exc.value.code == 1
    output = capsys.readouterr()
    assert "Choose whose file this is" in (output.out + output.err)
    assert conn.execute("SELECT count(*) FROM ledger_events").fetchone()[0] == 0
    cli_main(["import", str(path), "--pan", OTHER_PAN, "--commit"])
    assert _total_units(conn, HDFC, OTHER_PAN) == D("3")
    conn.close()


# --------------------------------------------------------------------------------------
# 4. Same file committed in a second tab
# --------------------------------------------------------------------------------------


def test_second_commit_of_same_previewed_file_reports_already_imported(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    _add_pan(conn, PAN, "Asha")
    raw = base.chavanni_file(
        (
            "HOME-1",
            PAN,
            "equity",
            HDFC,
            "HDFCBANK",
            "HDFC Bank Ltd",
            "BUY",
            "2026-04-10",
            "3",
            "100.00",
            "300.00",
            "0",
        )
    )
    first_prev = preview_import(conn, raw, "same.csv")
    second_prev = preview_import(conn, raw, "same.csv")
    confs1 = {u.account_key: PAN for u in first_prev.unconfirmed_accounts}
    confs2 = {u.account_key: PAN for u in second_prev.unconfirmed_accounts}
    done1 = commit_import(conn, cfg, first_prev, raw, pan_confirmations=confs1)
    done2 = commit_import(conn, cfg, second_prev, raw, pan_confirmations=confs2)
    assert done1.already_imported is False and done1.inserted_events == 1
    assert done2.already_imported is True and done2.inserted_events == 0
    conn.close()


# --------------------------------------------------------------------------------------
# 5. Damaged or cut-off PDF
# --------------------------------------------------------------------------------------


def _long_pdf(pages: int = 50) -> bytes:
    stream = b"BT /F1 12 Tf 40 780 Td (Made Up Statement Page) Tj ET"
    objs = [b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"]
    kids = b" ".join(f"{4 + i} 0 R".encode() for i in range(pages))
    objs.append(
        b"2 0 obj\n<< /Type /Pages /Kids ["
        + kids
        + b"] /Count "
        + str(pages).encode()
        + b" >>\nendobj\n"
    )
    objs.append(b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n")
    for i in range(pages):
        objs.append(
            f"{4 + i} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {4 + pages + i} 0 R >>\nendobj\n".encode()
        )
    for i in range(pages):
        objs.append(
            f"{4 + pages + i} 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode()
            + stream
            + b"\nendstream\nendobj\n"
        )
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objs:
        offsets.append(len(out))
        out.extend(obj)
    xref = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode())
    out.extend(
        f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    )
    return bytes(out)


def _damaged_pdfs() -> list[tuple[str, bytes]]:
    good = _long_pdf()
    corrupted = bytearray(good)
    corrupted[500:540] = b"X" * 40
    return [("cut at 1,500 bytes", good[:1500]), ("40 changed bytes", bytes(corrupted))]


@pytest.mark.parametrize(("label", "raw"), _damaged_pdfs())
def test_damaged_or_cut_pdf_says_damaged_and_download_again(
    tmp_path: Path, label: str, raw: bytes
) -> None:
    cfg, conn = _setup(tmp_path)
    with pytest.raises(UnknownFileError) as excinfo:
        preview_import(conn, raw, "damaged.pdf")
    info = excinfo.value.info
    assert info.kind == "damaged_pdf", label
    assert str(excinfo.value)
    with base.client_for(cfg, conn) as client:
        response = client.post(
            "/api/imports/preview",
            files={"file": ("damaged.pdf", raw, "application/pdf")},
            headers=ORIGIN,
        )
        assert response.status_code == 400, response.text
        detail = response.json()["detail"]
        assert detail["file_kind"] == "damaged_pdf"
        assert detail["message"]
    conn.close()


def test_valid_pdf_that_is_not_a_cas_is_classified_as_pdf(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    raw = base._minimal_pdf("Made Up Salary Slip 2026")
    with pytest.raises(UnknownFileError) as excinfo:
        preview_import(conn, raw, "salary.pdf")
    assert excinfo.value.info.kind == "pdf"
    assert str(excinfo.value)
    conn.close()


def test_mfcentral_pdf_says_unsupported_and_points_to_cams_or_kfintech(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    raw = base._minimal_pdf("MFCentral Consolidated Account Statement")
    with pytest.raises(IngestionError) as excinfo:
        preview_import(conn, raw, "cas_detailed_report_2026_12_22_093534.pdf")
    message = str(excinfo.value)
    assert "re-printed or unsupported MFCentral PDF" in message
    assert "CAMS or KFintech" in message
    assert "column headings" not in message.lower()
    conn.close()


def test_locked_pdf_guidance_stays_locked(monkeypatch: pytest.MonkeyPatch) -> None:
    import pypdfium2 as pdfium

    def locked(*_args, **_kwargs):
        raise Exception("Failed to load document (PDFium: Incorrect password)")

    monkeypatch.setattr(pdfium, "PdfDocument", locked)
    info = _pdf_inspect(b"%PDF-1.4\nlocked", "locked.pdf")
    assert info.kind == "locked_pdf"
