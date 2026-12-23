"""Fixed-deposit balance snapshots from synthetic Universal CSV statements."""

import asyncio
from datetime import date, timedelta
from decimal import Decimal

import pytest

from chavanni.core.clock import today_ist
from chavanni.core.ingest.models import IngestionError
from chavanni.core.ingest.parsers.chavanni_csv import parse_chavanni_csv
from chavanni.core.ingest.parsers.standard_statement import parse_standard_statement_dict
from chavanni.core.ingest.pipeline import commit_import, preview_import, reverse_import
from chavanni.core.ledger.engine import load_ledger
from chavanni.core.ledger.fixed_deposits import FD_STALE_INTEREST_DAYS, fd_balance_estimate_reason
from chavanni.core.ledger.quality import COST_UNKNOWN, FD_BALANCE_ESTIMATED, FD_SNAPSHOT_ONLY
from chavanni.core.ledger_export import export_ledger_archive
from chavanni.mcp.server import create_mcp_server

from .test_manual_account_ownership import ORIGIN, PAN, chavanni, client_for, import_file, setup

HEADER = (
    "account,pan,kind,name,event_type,trade_date,amount,fd_reference,"
    "annual_rate_pct,opening_date,maturity_date,principal,projected_maturity_value\n"
)


def snapshot(day: date, amount: str, *terms: str) -> tuple[str, ...]:
    return (
        "Test Bank", PAN, "fixed_deposit", "Sample FD", "VALUATION",
        day.isoformat(), amount, "FD-SNAP-0001", *terms, *(("",) * (5 - len(terms))),
    )


def get_deposit(client, instrument_id: int) -> dict:
    (deposit,) = client.get(f"/api/holdings/{instrument_id}").json()["fixed_deposits"]
    return deposit


@pytest.mark.parametrize(("kind", "event_type"), [("fixed_deposit", "CONTRIBUTION"), ("custom", "VALUATION")])
@pytest.mark.parametrize(
    "field", ["annual_rate_pct", "opening_date", "maturity_date", "principal", "projected_maturity_value"],
)
def test_fd_summary_columns_require_a_fixed_deposit_valuation(kind, event_type, field):
    columns = HEADER.strip().split(",")
    data = dict.fromkeys(columns, "")
    data.update(account="Test Bank", pan=PAN, kind=kind, name="Sample Asset",
                event_type=event_type, trade_date="2026-04-10", amount="10000")
    data[field] = "2026-04-10" if field.endswith("_date") else "0"
    with pytest.raises(IngestionError, match=rf"Chavanni CSV line 2: Use {field} only on fixed-deposit VALUATION"):
        parse_chavanni_csv(chavanni(tuple(data.values()), header=HEADER))


def test_fd_snapshot_terms_match_across_csv_and_statement_v1():
    day = date(2026, 4, 10)
    row = snapshot(day, "10150.50", "7", day.isoformat(), "2027-04-10", "10000", "10700")
    fields = {key: value for key, value in zip(HEADER.strip().split(","), row, strict=True) if value}
    parsed_json = parse_standard_statement_dict({"format": "statement-v1", "events": [fields]})
    parsed_csv = parse_chavanni_csv(chavanni(row, header=HEADER))

    assert parsed_json.instruments == parsed_csv.instruments
    (json_event,) = parsed_json.events
    (csv_event,) = parsed_csv.events
    assert json_event.detail == csv_event.detail
    assert json_event.dedup_key == csv_event.dedup_key


def test_latest_snapshot_terms_replace_previous_ones_and_survive_archive(tmp_path):
    cfg, conn = setup(tmp_path / "source")
    first_day = today_ist() - timedelta(days=60)
    newer_day = first_day + timedelta(days=30)
    maturity = newer_day + timedelta(days=300)
    older = chavanni(snapshot(first_day, "10150", "7.25", first_day.isoformat(), maturity.isoformat(),
                              "10000", "10725"), header=HEADER)
    newer = chavanni(snapshot(newer_day, "10230"), header=HEADER)
    correction = chavanni(snapshot(newer_day, "10230", "8"), header=HEADER)
    with conn, client_for(cfg, conn) as client:
        _, imported = import_file(conn, cfg, older, "earlier.csv", pan=PAN)
        assert imported.inserted_events == 1
        instrument_id = conn.execute("SELECT id FROM instruments").fetchone()["id"]
        first = get_deposit(client, instrument_id)
        assert first["rate_pct"] == "7.25"

        # A statement that omits terms clears them even though earlier snapshots remain in history.
        import_file(conn, cfg, newer, "newer.csv", pan=PAN)
        latest = get_deposit(client, instrument_id)
        assert latest["as_of"] == newer_day.isoformat()
        assert Decimal(latest["balance"]) == 10230
        assert all(latest[key] is None for key in (
            "rate_pct", "opening_date", "maturity_date", "reported_principal", "projected_maturity_value",
            "principal", "interest_credited", "withdrawals",
        ))
        preview = preview_import(conn, correction, "correction.csv")
        assert preview.conflict_count == 1  # Same balance, changed reported terms.
        corrected = commit_import(conn, cfg, preview, correction, conflict_resolutions={0: "replace_existing"})
        assert get_deposit(client, instrument_id)["rate_pct"] == "8"
        assert preview_import(conn, correction + b"\n", "duplicate.csv").duplicate_count == 1

        archive = export_ledger_archive(conn)
        reverse_import(conn, corrected.import_file_id)
        assert get_deposit(client, instrument_id)["rate_pct"] is None
    conn.close()

    cfg, conn = setup(tmp_path / "restored")
    with conn, client_for(cfg, conn) as client:
        commit_import(conn, cfg, preview_import(conn, archive, "archive.zip"), archive)
        restored = get_deposit(client, instrument_id)
        assert restored["tracking"] == "summary" and restored["rate_pct"] == "8"
        assert restored["reported_principal"] is None
    conn.close()


def test_summary_fd_counts_toward_value_and_stays_out_of_cost_and_return_measures(tmp_path):
    cfg, conn = setup(tmp_path)
    day = today_ist() - timedelta(days=30)
    next_year = (day + timedelta(days=365)).isoformat()
    value = snapshot(day, "10150", "7", day.isoformat(), next_year, "10000", "10700")
    contribution = ("Test Bank", PAN, "fixed_deposit", "Detailed FD", "CONTRIBUTION",
                    day.isoformat(), "20000", "FD-DETAIL-0002", "", "", "", "", "")
    interest = (*contribution[:4], "INTEREST", (day + timedelta(days=10)).isoformat(), "250", *contribution[7:])
    with conn, client_for(cfg, conn) as client:
        import_file(conn, cfg, chavanni(value, contribution, interest, header=HEADER), "mixed.csv", pan=PAN)
        holdings = client.get("/api/holdings?bucket=fixed_gold").json()
        summary = next(row for row in holdings if row["name"] == "Sample FD")
        assert summary["quality"]["state"] == "exact"
        assert summary["cost_basis"] is summary["xirr_pct"] is None
        assert summary["xirr_left_out_reasons"] == [FD_SNAPSHOT_ONLY]
        assert summary["price_date"] == day.isoformat()
        overview = client.get("/api/overview?bucket=fixed_gold").json()
        assert Decimal(overview["net_worth"]) == 30400
        assert Decimal(overview["total_invested"]) == 20000
        assert Decimal(overview["total_gain"]) == 250
        assert overview["cost_unknown_count"] == 0
        assert FD_SNAPSHOT_ONLY in {item["code"] for item in overview["returns_left_out"]}
        assert not any(item["code"] in {COST_UNKNOWN, FD_SNAPSHOT_ONLY, FD_BALANCE_ESTIMATED}
                       for item in client.get("/api/data-health?bucket=fixed_gold").json()["items"])

    payload = asyncio.run(create_mcp_server(cfg).call_tool("get_holdings", {}))
    assert not payload.is_error
    holdings = payload.structured_content["result"]
    mcp_fd = next(row for row in holdings if row["name"] == "Sample FD")
    assert mcp_fd["fd_tracking"] == "summary"
    assert mcp_fd["fd_as_of"] == mcp_fd["fd_opening_date"] == day.isoformat()
    assert (mcp_fd["fd_reported_principal"], mcp_fd["fd_projected_maturity_value"]) == ("10000", "10700")
    assert mcp_fd["fd_maturity_date"] == next_year
    assert mcp_fd["fd_reference_masked"].endswith("0001")
    conn.close()


@pytest.mark.parametrize("days_ago, matured, message", [
    (30, True, "Maturity date"),
    (FD_STALE_INTEREST_DAYS, False, "may be out of date"),
])
def test_open_snapshot_freshness_and_zero_balance(tmp_path, days_ago, matured, message):
    today = today_ist()
    day = today - timedelta(days=days_ago)
    maturity = today - timedelta(days=1) if matured else today + timedelta(days=365)
    cfg, conn = setup(tmp_path)
    with conn, client_for(cfg, conn) as client:
        initial = snapshot(day, "10000", "7", day.isoformat(), maturity.isoformat())
        import_file(conn, cfg, chavanni(initial, header=HEADER), "older.csv", pan=PAN)
        (row,) = client.get("/api/holdings?bucket=fixed_gold").json()
        item = next(item for item in client.get("/api/data-health").json()["items"]
                    if item["code"] == FD_BALANCE_ESTIMATED)
        assert item["instrument_id"] == row["instrument_id"]
        assert message in item["detail"]
        import_file(conn, cfg, chavanni(snapshot(today, "0"), header=HEADER), "closed.csv", pan=PAN)
        assert fd_balance_estimate_reason(load_ledger(conn), row["instrument_id"]) is None
        assert not any(item["code"] in {FD_SNAPSHOT_ONLY, FD_BALANCE_ESTIMATED}
                       for item in client.get("/api/data-health").json()["items"])
    conn.close()


def test_summary_fd_changes_use_csv_and_cannot_mix_tracking_modes(tmp_path):
    cfg, conn = setup(tmp_path)
    day = today_ist() - timedelta(days=1)
    summary = snapshot(day, "10150")
    contribution = (*summary[:4], "CONTRIBUTION", *summary[5:])
    legacy = f"account,pan,name,as_of,balance\nTest Bank,{PAN},Sample FD,{day.isoformat()},10150\n".encode()
    with conn, client_for(cfg, conn) as client:
        assert parse_chavanni_csv(legacy).events[0].event_type == "VALUATION"
        with pytest.raises(IngestionError, match="cannot mix snapshots and transactions"):
            preview_import(conn, chavanni(summary, contribution, header=HEADER), "mixed.csv")
        import_file(conn, cfg, chavanni(summary, header=HEADER), "summary.csv", pan=PAN)
        with pytest.raises(IngestionError, match="different mode"):
            preview_import(conn, chavanni(contribution, header=HEADER), "detailed.csv")
        instrument_id, account_id, event_id = conn.execute(
            "SELECT instrument_id, account_id, id FROM ledger_events"
        ).fetchone()
        blocked_terms = client.patch(f"/api/fixed-deposits/{instrument_id}",
                                     json={"account_id": account_id, "rate_pct": "9"}, headers=ORIGIN)
        assert blocked_terms.status_code == 400 and "corrected FD snapshot" in blocked_terms.text
        blocked_balance = client.patch(f"/api/events/{event_id}", json={"amount": "20000"}, headers=ORIGIN)
        assert blocked_balance.status_code == 400 and "corrected FD snapshot" in blocked_balance.text
        assert Decimal(get_deposit(client, instrument_id)["balance"]) == 10150
    conn.close()
