"""Synthetic bank balances, identity, archive recovery and savings movements."""

from datetime import date
from decimal import Decimal

import pytest

from chavanni.core.ingest.models import IngestionError
from chavanni.core.ingest.pipeline import commit_import, preview_import, reverse_import
from chavanni.core.ledger.engine import load_ledger, replay_lots
from chavanni.core.ledger.fixed_deposits import fd_balance_estimate_reason
from chavanni.core.ledger_export import export_ledger_archive

from .test_manual_account_ownership import ORIGIN, OTHER_PAN, PAN, client_for, setup


def fd_summary(day, balance, *, name="Synthetic Summary FD", reference="TEST-FD-06", rate="7.25"):
    return (
        "account,pan,name,fd_reference,as_of,balance,annual_rate_pct,opening_date,maturity_date,"
        "principal,projected_maturity_value\n"
        f"Test Bank,{PAN},{name},{reference},{day},{balance},{rate},2026-04-01,2027-04-01,10000,10725\n"
    ).encode()


def save(conn, cfg, raw, filename, *, source_kind=None):
    preview = preview_import(conn, raw, filename, source_kind=source_kind)
    result = commit_import(
        conn,
        cfg,
        preview,
        raw,
        pan_confirmations={
            account.account_key: account.detected_pan for account in preview.unconfirmed_accounts
        },
    )
    return preview, result


def movement(client, *, kind, name, event, amount, day, pan=PAN, reference=None):
    payload = {
        "pan": pan,
        "account_external_id": "Test Bank",
        "name": name,
        "kind": kind,
        "event_type": event,
        "amount": amount,
        "trade_date": day,
        "quantity": "1",
        "price": "1",
    }
    if reference is not None:
        payload["fd_reference"] = reference
    return client.post("/api/manual-events", json=payload, headers=ORIGIN)


def test_fd_snapshot_and_detailed_stay_distinct_and_round_trip(tmp_path):
    cfg, conn = setup(tmp_path / "source")
    with conn, client_for(cfg, conn) as client:
        detailed = movement(
            client,
            kind="fixed_deposit",
            name="Detailed FD",
            event="CONTRIBUTION",
            amount="2500.00",
            day="2026-04-01",
            reference="DETAIL-02",
        )
        assert detailed.status_code == 200, detailed.text
        first = fd_summary("2026-04-30", "10125.12")
        assert (
            save(conn, cfg, first, "summary.csv", source_kind="fd_summary_csv")[1].inserted_events
            == 1
        )
        updated = fd_summary("2026-05-31", "10251.03")
        assert save(conn, cfg, updated, "new-summary.csv")[1].inserted_events == 1
        assert save(conn, cfg, first + b"\n", "repeat-summary.csv")[1].inserted_events == 0
        # A later import from an older statement leaves the newer as-of balance in force.
        save(conn, cfg, fd_summary("2026-04-15", "10060.01"), "older-summary.csv")
        rows = {row["name"]: row for row in client.get("/api/bank-accounts").json()}
        summary = rows["Synthetic Summary FD"]
        assert summary["tracking"] == "summary"
        assert summary["as_of"] == "2026-05-31"
        assert Decimal(summary["balance"]) == Decimal("10251.03")
        assert (
            summary["principal"] is summary["withdrawals"] is summary["interest_credited"] is None
        )
        assert Decimal(summary["reported_principal"]) == 10000
        assert Decimal(summary["projected_maturity_value"]) == 10725
        assert summary["rate_pct"] == "7.25"
        assert summary["reference_masked"].endswith("D-06")
        assert rows["Detailed FD"]["tracking"] == "detailed"
        assert Decimal(rows["Detailed FD"]["balance"]) == 2500
        assert Decimal(client.get("/api/income?fy=2026-27").json()["gross_interest"]) == 0
        holdings = client.get("/api/holdings").json()
        holding = next(row for row in holdings if row["instrument_id"] == summary["instrument_id"])
        assert holding["price_date"] == summary["as_of"]
        assert holding["cost_basis"] is holding["xirr_pct"] is None
        estimate = fd_balance_estimate_reason(
            load_ledger(conn), summary["instrument_id"], as_of=date(2028, 1, 1)
        )
        assert estimate and "Maturity date" in estimate
        mismatch = movement(
            client,
            kind="fixed_deposit",
            name="Synthetic Summary FD",
            event="INTEREST",
            amount="2.10",
            day="2026-05-31",
            reference="TEST-FD-06",
        )
        assert mismatch.status_code == 400
        assert "different mode" in mismatch.json()["detail"]
        with pytest.raises(IngestionError, match="different mode"):
            preview_import(
                conn,
                fd_summary("2026-05-31", "2502.00", reference="DETAIL-02"),
                "wrong-mode.csv",
            )
        with pytest.raises(IngestionError, match="different mode"):
            preview_import(
                conn,
                fd_summary("2026-05-31", "2502.00", name="Detailed FD", reference=""),
                "no-ref.csv",
            )
        archive = export_ledger_archive(conn)
    conn.close()
    restored_cfg, restored = setup(tmp_path / "restored")
    with restored:
        commit_import(
            restored, restored_cfg, preview_import(restored, archive, "ledger.zip"), archive
        )
        states = replay_lots(load_ledger(restored)).cash_balances.values()
        assert {s.balance for s in states} == {Decimal("10251.03"), Decimal("2500")}
        snap = next(s for s in states if s.returns_unknown)
        assert snap.total_contributions == snap.unknown_interest == 0
        assert snap.fd_summary_terms["maturity_date"] == "2027-04-01"
    restored.close()


def test_fd_summary_validates_snapshot_identity_and_zero(tmp_path):
    cfg, conn = setup(tmp_path)
    zero = fd_summary("2026-04-30", "0")
    with conn, client_for(cfg, conn) as client:
        repeated = zero + zero.splitlines()[-1] + b"\n"
        with pytest.raises(IngestionError, match="one snapshot"):
            preview_import(conn, repeated, "repeat-date.csv")
        with pytest.raises(IngestionError, match="negative"):
            preview_import(conn, fd_summary("2026-04-30", "-0.01"), "negative.csv")
        with pytest.raises(IngestionError, match="opening date"):
            preview_import(conn, fd_summary("2026-03-01", "10000"), "early.csv")
        with pytest.raises(IngestionError, match="needs account, pan, name"):
            preview_import(
                conn,
                b"account,pan,name,trade_date,amount\n",
                "wrong.csv",
                source_kind="fd_summary_csv",
            )
        save(conn, cfg, zero, "zero.csv")
        (row,) = client.get("/api/bank-accounts").json()
        assert Decimal(row["balance"]) == 0
        assert row["as_of"] == "2026-04-30"
        correction = fd_summary("2026-04-30", "0", rate="7.5")
        preview = preview_import(conn, correction, "changed-terms.csv")
        assert preview.conflict_count == 1
        commit_import(conn, cfg, preview, correction, conflict_resolutions={0: "replace_existing"})
        (corrected,) = client.get("/api/bank-accounts").json()
        assert corrected["rate_pct"] == "7.5"
        assert Decimal(corrected["balance"]) == 0
        assert (
            sum(
                len(s.fd_summary_terms)
                for s in replay_lots(load_ledger(conn)).cash_balances.values()
            )
            == 5
        )
    conn.close()


def test_savings_manual_and_csv_share_balance_without_sharing_other_owners(tmp_path):
    cfg, conn = setup(tmp_path)
    name = "Synthetic Savings"
    with conn, client_for(cfg, conn) as client:
        for pan, amount in [(PAN, "1000.00"), (OTHER_PAN, "450.00")]:
            deposited = movement(
                client,
                kind="savings_account",
                name=name,
                event="CONTRIBUTION",
                amount=amount,
                day="2026-04-01",
                pan=pan,
            )
            assert deposited.status_code == 200, deposited.text
        raw = (
            "account,pan,name,kind,event_type,trade_date,amount\n"
            f"Test Bank,{PAN},{name},savings_account,CONTRIBUTION,2026-04-01,1000.00\n"
            f"Test Bank,{PAN},{name},savings_account,INTEREST,2026-04-07,1.25\n"
            f"Test Bank,{PAN},{name},savings_account,WITHDRAWAL,2026-04-07,15.07\n"
        ).encode()
        assert save(conn, cfg, raw, "savings.csv")[1].inserted_events == 2
        assert save(conn, cfg, raw + b"\n", "savings-repeat.csv")[1].inserted_events == 0
        rows = client.get("/api/bank-accounts").json()
        assert len(rows) == 2
        assert all(row["kind"] == "savings_account" for row in rows)
        assert len({row["instrument_id"] for row in rows}) == 2
        assert {Decimal(row["balance"]) for row in rows} == {Decimal("986.18"), Decimal("450.00")}
        meta = client.get("/api/meta").json()
        pan_id = next(row["pan_id"] for row in meta["pans"] if row["pan"] == PAN)
        (scoped,) = client.get("/api/bank-accounts", params={"pan_id": pan_id}).json()
        assert Decimal(scoped["interest_credited"]) == Decimal("1.25")
        assert Decimal(scoped["withdrawals"]) == Decimal("15.07")
        assert Decimal(client.get("/api/income?fy=2026-27").json()["gross_interest"]) == Decimal(
            "1.25"
        )
    conn.close()


def test_undoing_latest_fd_summary_reveals_earlier_bank_balance(tmp_path):
    cfg, conn = setup(tmp_path)
    with conn:
        save(conn, cfg, fd_summary("2026-04-30", "10001.14"), "first.csv")
        latest = save(conn, cfg, fd_summary("2026-05-31", "10135.67"), "later.csv")[1]
        reverse_import(conn, latest.import_file_id)
        (state,) = replay_lots(load_ledger(conn)).cash_balances.values()
        assert state.balance == Decimal("10001.14")
        assert state.valuation_date.isoformat() == "2026-04-30"
        assert state.total_contributions == state.unknown_interest == 0
    conn.close()


def test_universal_csv_imports_snapshots_with_other_transactions(tmp_path):
    cfg, conn = setup(tmp_path)
    unified = (
        "account,pan,kind,name,event_type,trade_date,amount,fd_reference,annual_rate_pct,"
        "opening_date,maturity_date,principal,projected_maturity_value\n"
        f"Test Bank,{PAN},fixed_deposit,Synthetic Summary FD,VALUATION,2026-04-30,10125.12,"
        "TEST-FD-06,7.25,2026-04-01,2027-04-01,10000,10725\n"
        f"Test Bank,{PAN},fixed_deposit,Detailed FD,CONTRIBUTION,2026-04-01,20000,DETAIL-01,,,,,\n"
        f"Test Bank,{PAN},savings_account,Savings,CONTRIBUTION,2026-04-01,5000,,,,,,\n"
    ).encode()
    with conn, client_for(cfg, conn) as client:
        legacy = fd_summary("2026-04-30", "10125.12")
        assert save(conn, cfg, legacy, "legacy.csv", source_kind="fd_summary_csv")[1].inserted_events == 1
        preview, result = save(conn, cfg, unified, "universal.csv", source_kind="chavanni_csv")
        assert (preview.duplicate_count, result.inserted_events) == (1, 2)
        rows = {row["name"]: row for row in client.get("/api/bank-accounts").json()}
        assert rows["Synthetic Summary FD"]["tracking"] == "summary"
        assert rows["Synthetic Summary FD"]["as_of"] == "2026-04-30"
        assert Decimal(rows["Synthetic Summary FD"]["balance"]) == Decimal("10125.12")
        assert rows["Synthetic Summary FD"]["interest_credited"] is None
        assert rows["Detailed FD"]["tracking"] == rows["Savings"]["tracking"] == "detailed"
        assert Decimal(rows["Detailed FD"]["balance"]) == 20000
        assert Decimal(rows["Savings"]["balance"]) == 5000
    conn.close()


@pytest.mark.parametrize("detailed_reference", ["SAME-01", ""])
@pytest.mark.parametrize("snapshot_first", [True, False])
def test_universal_csv_rejects_mixed_tracking_for_the_same_fd(
    tmp_path, detailed_reference, snapshot_first,
):
    _, conn = setup(tmp_path)
    header = "account,pan,kind,name,event_type,trade_date,amount,fd_reference\n"
    snapshot = f"Test Bank,{PAN},fixed_deposit,Same FD,VALUATION,2026-05-31,10300,SAME-01\n"
    contribution = (
        f"Test Bank,{PAN},fixed_deposit,Same FD,CONTRIBUTION,2026-05-01,10000,{detailed_reference}\n"
    )
    ordered = snapshot + contribution if snapshot_first else contribution + snapshot
    with conn, pytest.raises(IngestionError, match="cannot mix snapshots and transactions"):
        preview_import(conn, (header + ordered).encode(), "mixed-fd.csv")
    conn.close()
