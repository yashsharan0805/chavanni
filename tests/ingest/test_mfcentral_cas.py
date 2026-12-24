"""Comprehensive tests for built-in MFCentral Detailed CAS PDF parser (Issue #221)."""

from __future__ import annotations

import io
from datetime import date
from decimal import Decimal
from pathlib import Path

import pypdfium2 as pdfium
import pytest

from chavanni.core.analytics.data_health import SOURCE_LABELS, build_data_health
from chavanni.core.analytics.overview import compute_overview
from chavanni.core.analytics.risk_notes import compute_risk_notes
from chavanni.core.config import Config
from chavanni.core.db.connect import connect_rw
from chavanni.core.db.migrate import migrate
from chavanni.core.ingest.file_guidance import UnknownFileError
from chavanni.core.ingest.models import IngestionError, PasswordRequiredError
from chavanni.core.ingest.parsers import cas_pdf, mfcentral_cas
from chavanni.core.ingest.parsers.cas_pdf import PARSER_VERSION, parse_cas_pdf
from chavanni.core.ingest.parsers.mfcentral_cas import (
    MFCENTRAL_PARSER_VERSION,
    MFCENTRAL_SUMMARY_MESSAGE,
    MFCENTRAL_UNSUPPORTED_MESSAGE,
    diagnose_mfcentral_failure,
    parse_mfcentral_detailed_cas,
    probe_mfcentral_document,
)
from chavanni.core.ingest.pipeline import (
    commit_import,
    preview_import,
    preview_import_with_auto_unlock,
    reverse_import,
)
from chavanni.core.ledger.engine import (
    compute_holdings,
    compute_reconcile,
    load_ledger,
    replay_lots,
)
from chavanni.core.secrets import set_secret
from chavanni.core.settings import effective_staleness_days, set_app_settings
from chavanni.core.tax.gains import realized_gains
from chavanni.core.tax.pack import _SOURCE_LABELS as TAX_PACK_SOURCE_LABELS
from tests.support.mfcentral_pdf_builder import (
    SyntheticScheme,
    SyntheticTxn,
    build_mfcentral_detailed_pdf,
    build_mfcentral_summary_pdf,
    build_positioned_pdf,
)


def _setup(tmp_path: Path):
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "cfg")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    conn = connect_rw(cfg.db_path)
    return cfg, conn


def _basic_detailed_scheme() -> SyntheticScheme:
    return SyntheticScheme(
        amc="PPFAS Mutual Fund",
        folio="10293847/01",
        header_lines=[
            "Parag Parikh Flexi Cap Fund - Direct Plan - Growth (Advisor: DIRECT) ISIN: INF879O01027"
        ],
        opening="0.000",
        txns=[
            SyntheticTxn(
                date="10-Jan-2024",
                description="Purchase - SIP",
                amount="10,000.00",
                units="100.000",
                nav="100.0000",
                balance="100.000",
            ),
            SyntheticTxn(
                date="10-Jan-2024",
                description="Stamp Duty",
                amount="0.50",
            ),
            SyntheticTxn(
                date="15-Feb-2024",
                description="Purchase - SIP",
                amount="20,000.00",
                units="160.000",
                nav="125.0000",
                balance="260.000",
            ),
            SyntheticTxn(
                date="15-Feb-2024",
                description="Stamp Duty",
                amount="1.00",
            ),
            SyntheticTxn(
                date="20-Jun-2024",
                description="Redemption",
                amount="(15,000.00)",
                units="(100.000)",
                nav="150.0000",
                balance="160.000",
            ),
            SyntheticTxn(
                date="20-Jun-2024",
                description="STT Paid",
                amount="0.15",
            ),
        ],
        closing="160.000",
        nav_date="31-Dec-2024",
        nav_value="160.0000",
        val_date="31-Dec-2024",
        val_value="25,600.00",
    )


def test_e2e_unencrypted_detailed_cas_fifo_taxes_reconcile(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        pdf_bytes = build_mfcentral_detailed_pdf([_basic_detailed_scheme()])

        # End-to-end through limited_child.py (unmocked).
        stmt = parse_cas_pdf(pdf_bytes)
        assert stmt.source_kind == "cas_mfcentral"
        assert stmt.parser_version == MFCENTRAL_PARSER_VERSION == "cas-mfcentral-v1"
        assert PARSER_VERSION == "cas-v3"
        assert len(stmt.accounts) == 1
        assert stmt.accounts[0].detected_pan == "ABCDE1234F"
        assert len(stmt.snapshots) == 1
        assert stmt.snapshots[0].reported_units == Decimal("160.000")

        prev = preview_import(conn, pdf_bytes, "mfcentral_detailed_2024.pdf")
        assert prev.source_kind == "cas_mfcentral"
        assert prev.parser_version == "cas-mfcentral-v1"
        assert prev.new_count == 3  # 2 SIP buys + 1 redemption (stamp/STT attached)
        commit_import(conn, cfg, prev, pdf_bytes)

        ledger = load_ledger(conn, as_of=date(2024, 12, 31))
        replay = replay_lots(ledger)
        holdings = compute_holdings(ledger, replay)
        assert len(holdings) == 1
        assert holdings[0].units == Decimal("160.000")

        # Check proportional stamp duty and STT attached to events.
        ev_rows = conn.execute(
            "SELECT event_type, fees, detail FROM ledger_events ORDER BY trade_date, id"
        ).fetchall()
        assert Decimal(ev_rows[0]["fees"]) == Decimal("0.50")
        assert Decimal(ev_rows[1]["fees"]) == Decimal("1.00")
        assert '"stt": "0.15"' in ev_rows[2]["detail"]

        # Realized gains on FY 2024-25 redemption (FIFO consumes first 100-unit lot @ 10,000 + 0.50).
        gains = realized_gains(ledger, "2024-25", "ABCDE1234F", replay=replay)
        assert len(gains.rows) == 1
        row = gains.rows[0]
        assert row.units == Decimal("100.000")
        assert row.sale_consideration == Decimal("15000.00")
        assert row.cost_of_acquisition == Decimal("10000.50")
        assert row.stt == Decimal("0.15")
        assert row.gain == Decimal("4999.50")

        # Reconcile matches closing balance.
        rec = compute_reconcile(ledger)
        assert len(rec) == 1
        assert rec[0].status == "match"
    finally:
        conn.close()


def test_encrypted_detailed_cas_password_required_and_auto_unlock(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        secret_pw = "MySecretCAS99!"
        pdf_bytes = build_mfcentral_detailed_pdf([_basic_detailed_scheme()], password=secret_pw)

        # Missing password -> PasswordRequiredError
        with pytest.raises(PasswordRequiredError):
            parse_cas_pdf(pdf_bytes)

        # Wrong password -> PasswordRequiredError
        with pytest.raises(PasswordRequiredError):
            parse_cas_pdf(pdf_bytes, password="wrong-password")

        # Null byte in password -> PasswordRequiredError
        with pytest.raises(PasswordRequiredError):
            parse_cas_pdf(pdf_bytes, password="abc\x00def")

        # Explicit right password succeeds through limited_child.py
        stmt = parse_cas_pdf(pdf_bytes, password=secret_pw)
        assert stmt.source_kind == "cas_mfcentral"
        assert stmt.parser_version == "cas-mfcentral-v1"

        # Saved cas_password* secret auto-unlocks in preview_import_with_auto_unlock
        set_secret(conn, cfg, "cas_password_aarav", secret_pw)
        prev = preview_import_with_auto_unlock(conn, cfg, pdf_bytes, "mfcentral_locked.pdf")
        assert prev.source_kind == "cas_mfcentral"
        assert prev.new_count == 3
    finally:
        conn.close()


def test_summary_and_reprinted_rejection_and_non_interference(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        # 1. Unencrypted Summary CAS -> clear IngestionError (NOT UnknownFileError)
        summary_pdf = build_mfcentral_summary_pdf()
        with pytest.raises(IngestionError) as excinfo:
            preview_import(conn, summary_pdf, "mfcentral_summary.pdf")
        assert not isinstance(excinfo.value, UnknownFileError)
        assert str(excinfo.value) == MFCENTRAL_SUMMARY_MESSAGE

        # 2. Password-protected Summary CAS: missing password -> PasswordRequiredError;
        #    with password -> summary IngestionError.
        summary_locked = build_mfcentral_summary_pdf(password="sum123")
        with pytest.raises(PasswordRequiredError):
            preview_import(conn, summary_locked, "mfcentral_summary_locked.pdf")
        with pytest.raises(IngestionError) as excinfo2:
            preview_import(conn, summary_locked, "mfcentral_summary_locked.pdf", password="sum123")
        assert not isinstance(excinfo2.value, UnknownFileError)
        assert str(excinfo2.value) == MFCENTRAL_SUMMARY_MESSAGE

        # 3. Re-printed MFCentral PDF (no MFCentralDetailCAS marker, mentions MFCentral)
        reprinted_pdf = build_positioned_pdf(
            [[(36.0, 740.0, "MFCentral Consolidated Account Statement", 11.0)]],
            producer="Chrome Print to PDF",
        )
        with pytest.raises(IngestionError) as excinfo3:
            preview_import(conn, reprinted_pdf, "reprinted_mfcentral.pdf")
        assert not isinstance(excinfo3.value, UnknownFileError)
        assert str(excinfo3.value) == MFCENTRAL_UNSUPPORTED_MESSAGE

        # 4. CAMS negative guard: PDF with CAMSCASWS mentioning "mfcentral" in narration/email
        #    must NOT be claimed by MFCentral probe or failure diagnosis!
        cams_like_pdf = build_positioned_pdf(
            [
                [
                    (36.0, 760.0, "CAMSCASWS", 9.0),
                    (36.0, 740.0, "Email: user@mfcentral.example.test", 9.0),
                    (36.0, 720.0, "MFCentralDetailCAS_v1.0", 9.0),
                ]
            ]
        )
        doc = pdfium.PdfDocument(io.BytesIO(cams_like_pdf), password="")
        try:
            assert probe_mfcentral_document(doc) is None
        finally:
            doc.close()
        assert diagnose_mfcentral_failure(cams_like_pdf, "") is None

        # 5. Stimulsoft Producer alone (without MFCentral text) is NOT treated as MFCentral
        stimulsoft_other = build_positioned_pdf(
            [[(36.0, 740.0, "Some Unrelated Broker Report", 10.0)]],
            producer="Stimulsoft Reports",
        )
        assert diagnose_mfcentral_failure(stimulsoft_other, "") is None
        with pytest.raises(UnknownFileError):
            preview_import(conn, stimulsoft_other, "unrelated_stimulsoft.pdf")
    finally:
        conn.close()


def test_layout_edge_cases_and_transaction_types(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        scheme1 = SyntheticScheme(
            amc="HDFC Mutual Fund",
            folio="99887766/12",
            kyc_line="KYC : OK",
            header_lines=[
                "HDFC Mid-Cap Opportunities Fund - Direct Plan - Growth",
                "(formerly HDFC Mid Cap Fund) (Advisor: ARN-12345 ISIN: INF179K01XQ0",
            ],
            opening="10.000",
            opening_inline=False,  # Opening Unit Balance on next line
            split_closing_lines=True,
            txns=[
                SyntheticTxn(
                    date="05-Jan-2024",
                    description="Systematic Investment",
                    continuation_lines=["Purchase - Direct Plan"],
                    amount="1,23,456.78",
                    units="100.000",
                    nav="1,234.5678",
                    balance="110.000",
                ),
                SyntheticTxn(
                    date="06-Jan-2024",
                    description="SIPCancelled",
                ),
                SyntheticTxn(
                    date="07-Jan-2024",
                    description="Address Updated",
                ),
                SyntheticTxn(
                    date="08-Jan-2024",
                    description="Registration of Nominee",
                ),
                SyntheticTxn(
                    date="10-Feb-2024",
                    description="IDCW Payout",
                    amount="500.00",
                ),
                SyntheticTxn(
                    date="10-Feb-2024",
                    description="TDS Deducted",
                    amount="50.00",
                ),
                SyntheticTxn(
                    date="15-Mar-2024",
                    description="IDCW Reinvestment",
                    amount="1,000.00",
                    units="1.000",
                    nav="1,000.0000",
                    balance="111.000",
                ),
                SyntheticTxn(
                    date="20-Apr-2024",
                    description="Switch Out to Liquid",
                    amount="-11,000.00",
                    units="-10.000",
                    nav="1,100.0000",
                    balance="101.000",
                ),
                SyntheticTxn(
                    date="25-May-2024",
                    description="Switch In from Liquid",
                    amount="5,500.00",
                    units="5.000",
                    nav="1,100.0000",
                    balance="106.000",
                ),
                SyntheticTxn(
                    date="01-Jun-2024",
                    description="Merger Switch In",
                    amount="2,200.00",
                    units="2.000",
                    nav="1,100.0000",
                    balance="108.000",
                ),
                SyntheticTxn(
                    date="10-Jul-2024",
                    description="Purchase",
                    amount="1,100.00",
                    units="1.000",
                    nav="1,100.0000",
                    balance="109.000",
                ),
                SyntheticTxn(
                    date="10-Jul-2024",
                    description="Purchase Reversal",
                    amount="(1,100.00)",
                    units="(1.000)",
                    nav="1,100.0000",
                    balance="108.000",
                ),
            ],
            closing="108.000",
            nav_date="31-Dec-2024",
            nav_value="1,200.0000",
            val_date="31-Dec-2024",
            val_value="1,29,600.00",
        )
        scheme2 = SyntheticScheme(
            amc="HDFC Mutual Fund",
            folio="99887766/12",
            kyc_line=None,
            header_lines=["HDFC Liquid Fund - Direct Plan - Growth ISIN: INF179KB1HK0"],
            opening="25.000",
            no_transactions=True,
            closing="25.000",
            nav_date="31-Dec-2024",
            nav_value="4,000.0000",
            val_date="31-Dec-2024",
            val_value="1,00,000.00",
        )

        # Missing period + labelled investor header
        pdf_bytes = build_mfcentral_detailed_pdf(
            [scheme1, scheme2],
            period_from=None,
            period_to=None,
            one_line_investor=False,
        )
        stmt = parse_cas_pdf(pdf_bytes)
        assert stmt.source_kind == "cas_mfcentral"
        assert "INF179K01XQ0" in stmt.instruments
        assert "INF179KB1HK0" in stmt.instruments
        name1 = stmt.instruments["INF179K01XQ0"].name
        assert "formerly" not in name1.lower()
        assert "advisor" not in name1.lower()
        assert "INF179K01XQ0" not in name1
        assert "HDFC Mid-Cap Opportunities Fund" in name1

        # Verify event types emitted (admin rows & TDS skipped, reversal cancelled purchase)
        ev_types = [e.event_type for e in stmt.events if e.instrument_key == "INF179K01XQ0"]
        assert "BUY" in ev_types
        assert "DIVIDEND" in ev_types
        assert "DIVIDEND_REINVEST" in ev_types
        assert "SWITCH_OUT" in ev_types
        assert "SWITCH_IN" in ev_types
        assert "SWITCH_IN_MERGER" in ev_types
        assert "OPENING_LOT" in ev_types
        # Reversal cancelled the 10-Jul-2024 purchase -> only 1 BUY (05-Jan-2024)
        buys = [
            e
            for e in stmt.events
            if e.instrument_key == "INF179K01XQ0" and e.event_type == "BUY"
        ]
        assert len(buys) == 1
        assert buys[0].amount == Decimal("123456.78")
        assert "Purchase - Direct Plan" in buys[0].description

        # Commit and reconcile both schemes -> match!
        prev = preview_import(conn, pdf_bytes, "mfcentral_edges.pdf")
        commit_import(conn, cfg, prev, pdf_bytes)
        ledger = load_ledger(conn, as_of=date(2024, 12, 31))
        rec = compute_reconcile(ledger)
        assert len(rec) == 2
        assert all(r.status == "match" for r in rec)
    finally:
        conn.close()


def test_resource_cap_refusal(monkeypatch: pytest.MonkeyPatch) -> None:
    pdf_bytes = build_mfcentral_detailed_pdf([_basic_detailed_scheme()])
    doc = pdfium.PdfDocument(io.BytesIO(pdf_bytes), password="")
    try:
        monkeypatch.setattr(mfcentral_cas, "MAX_TRANSACTIONS", 2)
        with pytest.raises(IngestionError, match="transaction limit"):
            parse_mfcentral_detailed_cas(doc)
    finally:
        doc.close()


def test_stimulsoft_page_break_duplicate_dropped_and_micro_sip_preserved() -> None:
    # Case 1: Repeated identical row at top of page 2 (Unit Balance does NOT advance) -> dropped!
    dup_scheme = SyntheticScheme(
        amc="PPFAS Mutual Fund",
        folio="10293847/01",
        header_lines=["Parag Parikh Flexi Cap Fund - Direct Plan - Growth ISIN: INF879O01027"],
        opening="0.000",
        txns=[
            SyntheticTxn(
                date="10-Jan-2024",
                description="Purchase - SIP",
                amount="1,000.00",
                units="10.000",
                nav="100.0000",
                balance="10.000",
            ),
            SyntheticTxn(
                date="10-Feb-2024",
                description="Purchase - SIP",
                amount="1,000.00",
                units="10.000",
                nav="100.0000",
                balance="20.000",
            ),
        ],
        closing="20.000",
        nav_date="31-Dec-2024",
        nav_value="100.0000",
        val_date="31-Dec-2024",
        val_value="2,000.00",
    )
    pdf_dup = build_mfcentral_detailed_pdf(
        [dup_scheme],
        page_break_before_txn_index=1,
        duplicate_last_txn_on_break=True,
    )
    stmt_dup = parse_cas_pdf(pdf_dup)
    buys_dup = [e for e in stmt_dup.events if e.event_type == "BUY"]
    assert len(buys_dup) == 2
    assert sum((e.quantity for e in buys_dup), Decimal("0")) == Decimal("20.000")

    # Case 2: Genuine identical same-day micro-SIP (0.004 units <= 0.005!) across page break
    #         where Unit Balance advances from 0.004 -> 0.008 -> MUST be preserved!
    micro_scheme = SyntheticScheme(
        amc="PPFAS Mutual Fund",
        folio="10293847/01",
        header_lines=["Parag Parikh Flexi Cap Fund - Direct Plan - Growth ISIN: INF879O01027"],
        opening="0.000",
        txns=[
            SyntheticTxn(
                date="10-Jan-2024",
                description="Purchase - SIP",
                amount="0.40",
                units="0.004",
                nav="100.0000",
                balance="0.004",
            ),
            SyntheticTxn(
                date="10-Jan-2024",
                description="Purchase - SIP",
                amount="0.40",
                units="0.004",
                nav="100.0000",
                balance="0.008",
            ),
        ],
        closing="0.008",
        nav_date="31-Dec-2024",
        nav_value="100.0000",
        val_date="31-Dec-2024",
        val_value="0.80",
    )
    pdf_micro = build_mfcentral_detailed_pdf(
        [micro_scheme],
        page_break_before_txn_index=1,
        duplicate_last_txn_on_break=False,
    )
    stmt_micro = parse_cas_pdf(pdf_micro)
    buys_micro = [e for e in stmt_micro.events if e.event_type == "BUY"]
    assert len(buys_micro) == 2
    assert sum((e.quantity for e in buys_micro), Decimal("0")) == Decimal("0.008")


def _chunk_2023_pdf() -> bytes:
    sc = SyntheticScheme(
        amc="PPFAS Mutual Fund",
        folio="10293847/01",
        header_lines=["Parag Parikh Flexi Cap Fund - Direct Plan - Growth ISIN: INF879O01027"],
        opening="50.000",
        txns=[
            SyntheticTxn(
                date="15-Jun-2023",
                description="Purchase - SIP",
                amount="5,000.00",
                units="50.000",
                nav="100.0000",
                balance="100.000",
            )
        ],
        closing="100.000",
        nav_date="31-Dec-2023",
        nav_value="110.0000",
        val_date="31-Dec-2023",
        val_value="11,000.00",
    )
    return build_mfcentral_detailed_pdf(
        [sc], period_from="01-Jan-2023", period_to="31-Dec-2023"
    )


def _chunk_2024_pdf() -> bytes:
    sc = SyntheticScheme(
        amc="PPFAS Mutual Fund",
        folio="10293847/01",
        header_lines=["Parag Parikh Flexi Cap Fund - Direct Plan - Growth ISIN: INF879O01027"],
        opening="100.000",
        txns=[
            SyntheticTxn(
                date="15-Jun-2024",
                description="Purchase - SIP",
                amount="6,000.00",
                units="50.000",
                nav="120.0000",
                balance="150.000",
            )
        ],
        closing="150.000",
        nav_date="31-Dec-2024",
        nav_value="130.0000",
        val_date="31-Dec-2024",
        val_value="19,500.00",
    )
    return build_mfcentral_detailed_pdf(
        [sc], period_from="01-Jan-2024", period_to="31-Dec-2024"
    )


@pytest.mark.parametrize("reverse_order", [False, True])
def test_opening_balance_and_consecutive_365_day_chunks_both_orders(
    tmp_path: Path, reverse_order: bool
) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        pdf_2023 = _chunk_2023_pdf()
        pdf_2024 = _chunk_2024_pdf()

        # Verify standalone opening lot attributes on 2023 chunk
        stmt_2023 = parse_cas_pdf(pdf_2023)
        open_evs = [e for e in stmt_2023.events if e.event_type == "OPENING_LOT"]
        assert len(open_evs) == 1
        assert open_evs[0].trade_date == date(2022, 12, 31)
        assert open_evs[0].quantity == Decimal("50.000")
        assert open_evs[0].detail["opening_balance_only"] is True
        assert open_evs[0].detail["period_opening_balance"] is True
        assert open_evs[0].detail["cost_known"] is False
        assert open_evs[0].detail["acquired_known"] is False
        assert any("Opening Unit Balance" in w for w in stmt_2023.warnings)

        first_pdf, first_name = (pdf_2024, "2024.pdf") if reverse_order else (pdf_2023, "2023.pdf")
        second_pdf, second_name = (pdf_2023, "2023.pdf") if reverse_order else (pdf_2024, "2024.pdf")

        p1 = preview_import(conn, first_pdf, first_name)
        id1 = commit_import(conn, cfg, p1, first_pdf).import_file_id
        p2 = preview_import(conn, second_pdf, second_name)
        id2 = commit_import(conn, cfg, p2, second_pdf).import_file_id

        ledger = load_ledger(conn, as_of=date(2024, 12, 31))
        holdings = compute_holdings(ledger, replay_lots(ledger))
        assert len(holdings) == 1
        # 50 (pre-2023 opening) + 50 (2023 SIP) + 50 (2024 SIP) = 150.000 (ZERO double-counting!)
        assert holdings[0].units == Decimal("150.000")

        rec = compute_reconcile(ledger)
        assert len(rec) >= 1
        assert all(r.status == "match" for r in rec)

        # Undo second import -> remaining holdings match first import cleanly
        reverse_import(conn, id2)
        ledger_after = load_ledger(conn, as_of=date(2024, 12, 31))
        holdings_after = compute_holdings(ledger_after, replay_lots(ledger_after))
        assert len(holdings_after) == 1
        expected_after = Decimal("150.000") if reverse_order else Decimal("100.000")
        assert holdings_after[0].units == expected_after

        # Undo first import -> clean empty ledger
        reverse_import(conn, id1)
        ledger_empty = load_ledger(conn, as_of=date(2024, 12, 31))
        assert compute_holdings(ledger_empty, replay_lots(ledger_empty)) == []
    finally:
        conn.close()


def test_cross_source_cams_and_mfcentral_overlap_and_conflicts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        # 1. Import an earlier CAMS CAS covering 2022 (50 units) + 2023 SIP (50 units) = 100 units
        fake_cams_dict = {
            "statement_period": {"from": "01-Jan-2022", "to": "31-Dec-2023"},
            "file_type": "CAMS",
            "cas_type": "DETAILED",
            "investor_info": {"name": "AARAV SHARMA", "email": "aarav@example.test"},
            "folios": [
                {
                    "folio": "10293847/01",
                    "amc": "PPFAS Mutual Fund",
                    "PAN": "ABCDE1234F",
                    "schemes": [
                        {
                            "scheme": "Parag Parikh Flexi Cap Fund - Direct Plan - Growth",
                            "isin": "INF879O01027",
                            "open": "0.000",
                            "close": "100.000",
                            "valuation": {
                                "date": "2023-12-31",
                                "nav": "110.0000",
                                "value": "11000.00",
                            },
                            "transactions": [
                                {
                                    "date": "2022-06-15",
                                    "description": "Purchase",
                                    "amount": "4500.00",
                                    "units": "50.000",
                                    "nav": "90.0000",
                                    "balance": "50.000",
                                    "type": "PURCHASE",
                                },
                                {
                                    "date": "2023-06-15",
                                    "description": "Purchase - SIP",
                                    "amount": "5000.00",
                                    "units": "50.000",
                                    "nav": "100.0000",
                                    "balance": "100.000",
                                    "type": "PURCHASE_SIP",
                                },
                            ],
                        }
                    ],
                }
            ],
        }
        orig_read = cas_pdf.casparser.read_cas_pdf
        monkeypatch.setattr(cas_pdf.casparser, "read_cas_pdf", lambda *a, **kw: fake_cams_dict)
        cams_bytes = b"%PDF-1.4\n%fake-cams\n"
        prev_cams = preview_import(conn, cams_bytes, "cams_2022_2023.pdf")
        assert prev_cams.source_kind == "cas_cams"
        assert prev_cams.parser_version == "cas-v3"
        cams_imp_id = commit_import(conn, cfg, prev_cams, cams_bytes).import_file_id
        monkeypatch.setattr(cas_pdf.casparser, "read_cas_pdf", orig_read)

        # 2. Import MFCentral 2024 chunk (opening 100.000 + 50.000 SIP = 150.000) -> no double count
        pdf_2024 = _chunk_2024_pdf()
        prev_mfc = preview_import(conn, pdf_2024, "mfcentral_2024.pdf")
        mfc_imp_id = commit_import(conn, cfg, prev_mfc, pdf_2024).import_file_id

        ledger = load_ledger(conn, as_of=date(2024, 12, 31))
        holdings = compute_holdings(ledger, replay_lots(ledger))
        assert len(holdings) == 1
        assert holdings[0].units == Decimal("150.000")
        assert all(r.status == "match" for r in compute_reconcile(ledger))

        # Undo CAMS -> MFCentral 2024 opening lot seamlessly takes over 100 units (total stays 150!)
        reverse_import(conn, cams_imp_id)
        ledger_no_cams = load_ledger(conn, as_of=date(2024, 12, 31))
        assert compute_holdings(ledger_no_cams, replay_lots(ledger_no_cams))[0].units == Decimal("150.000")

        # Undo MFCentral -> clean
        reverse_import(conn, mfc_imp_id)

        # 3. Cross-source conflict on same trade date with differing amounts (CAMS vs MFCentral):
        #    test skip / keep_both / replace / undo.
        monkeypatch.setattr(cas_pdf.casparser, "read_cas_pdf", lambda *a, **kw: fake_cams_dict)
        prev_cams2 = preview_import(conn, cams_bytes, "cams_conflict.pdf")
        commit_import(conn, cfg, prev_cams2, cams_bytes)
        monkeypatch.setattr(cas_pdf.casparser, "read_cas_pdf", orig_read)

        # MFCentral 2023 chunk with a slightly different amount on 15-Jun-2023 (5005 vs 5000) -> conflict!
        conflict_sc = SyntheticScheme(
            amc="PPFAS Mutual Fund",
            folio="10293847/01",
            header_lines=["Parag Parikh Flexi Cap Fund - Direct Plan - Growth ISIN: INF879O01027"],
            opening="50.000",
            txns=[
                SyntheticTxn(
                    date="15-Jun-2023",
                    description="Purchase - SIP",
                    amount="5,005.00",
                    units="50.000",
                    nav="100.1000",
                    balance="100.000",
                )
            ],
            closing="100.000",
            nav_date="31-Dec-2023",
            nav_value="110.0000",
            val_date="31-Dec-2023",
            val_value="11,000.00",
        )
        pdf_conflict = build_mfcentral_detailed_pdf(
            [conflict_sc], period_from="01-Jan-2023", period_to="31-Dec-2023"
        )
        prev_conf = preview_import(conn, pdf_conflict, "mfcentral_conflict.pdf")
        assert prev_conf.conflict_count >= 1
        conflict_indices = [e.row_index for e in prev_conf.diff_events if e.status == "conflict"]

        # Skip
        id_skip = commit_import(
            conn,
            cfg,
            prev_conf,
            pdf_conflict,
            conflict_resolutions={idx: "skip" for idx in conflict_indices},
        ).import_file_id
        reverse_import(conn, id_skip)

        # Keep both
        prev_conf2 = preview_import(conn, pdf_conflict, "mfcentral_conflict_keep.pdf")
        c_idxs2 = [e.row_index for e in prev_conf2.diff_events if e.status == "conflict"]
        id_keep = commit_import(
            conn,
            cfg,
            prev_conf2,
            pdf_conflict,
            conflict_resolutions={idx: "keep_both" for idx in c_idxs2},
        ).import_file_id
        active_buys = [
            e
            for e in load_ledger(conn, as_of=date(2024, 12, 31)).events
            if e.event_type == "BUY" and e.trade_date == date(2023, 6, 15)
        ]
        assert len(active_buys) == 2
        reverse_import(conn, id_keep)

        # Replace
        prev_conf3 = preview_import(conn, pdf_conflict, "mfcentral_conflict_replace.pdf")
        c_idxs3 = [e.row_index for e in prev_conf3.diff_events if e.status == "conflict"]
        id_rep = commit_import(
            conn,
            cfg,
            prev_conf3,
            pdf_conflict,
            conflict_resolutions={idx: "replace_existing" for idx in c_idxs3},
        ).import_file_id
        replaced_buys = [
            e
            for e in load_ledger(conn, as_of=date(2024, 12, 31)).events
            if e.event_type == "BUY" and e.trade_date == date(2023, 6, 15)
        ]
        assert len(replaced_buys) == 1
        assert replaced_buys[0].source_kind == "cas_mfcentral"
        assert replaced_buys[0].amount == Decimal("5005.00")
        reverse_import(conn, id_rep)
    finally:
        conn.close()


def test_downstream_data_health_overview_risk_notes_tax_pack_staleness(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        pdf_bytes = build_mfcentral_detailed_pdf([_basic_detailed_scheme()])
        prev = preview_import(conn, pdf_bytes, "mfcentral_2024.pdf")
        imp_id = commit_import(conn, cfg, prev, pdf_bytes).import_file_id

        # Backdate import_files.imported_at by 60 days so staleness triggers cleanly.
        conn.execute(
            "UPDATE import_files SET imported_at = ? WHERE id = ?",
            ("2024-11-01T06:00:00+00:00", imp_id),
        )
        conn.commit()

        # 1. Settings staleness_cas_days applies to cas_mfcentral
        limits_default = effective_staleness_days(conn, cfg)
        assert limits_default["cas_mfcentral"] == 35
        set_app_settings(conn, {"staleness_cas_days": "45"})
        limits_updated = effective_staleness_days(conn, cfg)
        assert limits_updated["cas_mfcentral"] == 45
        assert limits_updated["cas_cams"] == 45

        # 2. Labels in Data Health & Tax Pack
        assert SOURCE_LABELS["cas_mfcentral"] == "MFCentral MF CAS"
        assert TAX_PACK_SOURCE_LABELS["cas_mfcentral"] == "MFCentral MF CAS"

        as_of = date(2025, 1, 15)
        ledger = load_ledger(conn, as_of=as_of)

        # 3. Data Health freshness includes cas_mfcentral with proper label
        health = build_data_health(ledger, conn, cfg, today=as_of)
        mfc_sources = [s for s in health["sources"] if s["source_kind"] == "cas_mfcentral"]
        assert len(mfc_sources) == 1
        assert mfc_sources[0]["source_label"] == "MFCentral MF CAS"
        assert mfc_sources[0]["limit_days"] == 45
        assert mfc_sources[0]["due"] is True

        # 4. Overview freshness chip uses cas_mfcentral and "MFCentral CAS" (NOT hardcoded cas_cams!)
        overview = compute_overview(
            ledger, conn, cfg, pan=None, bucket="all", period="1Y", today=as_of
        )
        cas_chips = [c for c in overview.freshness_chips if c.source_kind == "cas_mfcentral"]
        assert len(cas_chips) == 1
        assert cas_chips[0].label == "MFCentral CAS"
        assert cas_chips[0].stale is True

        # 5. Risk notes reports stale MFCentral statement with human-readable label
        notes = compute_risk_notes(
            ledger,
            cfg,
            dismissed={},
            pan_ids={},
            staleness_days=limits_updated,
        )
        assert any("MFCentral mutual fund statement" in n.title for n in notes)
    finally:
        conn.close()


def test_landscape_stimulsoft_centered_headers_and_continuation_boilerplate(tmp_path: Path) -> None:
    """Reproduce landscape Stimulsoft layout: centered headers over right-aligned data cells,
    narrow spaces, repeating period + section tabs + (INR) sub-headers, and trailing empty-section
    boilerplate."""
    cfg, conn = _setup(tmp_path)
    try:
        # Landscape A4: 842 x 595 pt.
        # Centered headers at narrow x-spans while right-aligned numeric data sits 15-25 pt right!
        page1 = [
            (28.0, 565.0, "MFCentralDetailCAS_v1.0", 7.5),
            (310.0, 548.0, "Consolidated Account Statement", 11.0),
            (295.0, 534.0, "(From Date : 01-Jan-2024 To Date : 31-Dec-2024)", 8.5),
            (28.0, 518.0, "SoA Holdings   Demat Holdings", 8.5),
            (28.0, 502.0, "AARAV SHARMA   ABCDE1234F   aarav@example.test", 8.5),
            # 3-line / 2-line centered table header with (INR) sub-header
            (36.0, 484.0, "Date", 8.0),
            (130.0, 484.0, "Transaction", 8.0),
            (460.0, 484.0, "Amount", 8.0),
            (568.0, 484.0, "Units", 8.0),
            (663.0, 484.0, "Price", 8.0),
            (738.0, 484.0, "Unit Balance", 8.0),
            (464.0, 474.0, "(INR)", 7.5),
            (666.0, 474.0, "(INR)", 7.5),
            # Scheme block
            (28.0, 456.0, "PPFAS Mutual Fund", 9.0),
            (28.0, 443.0, "FOLIO NO: 10293847/01", 8.5),
            (28.0, 431.0, "KYC : OK", 8.0),
            (
                28.0,
                419.0,
                "Parag Parikh Flexi Cap Fund - Direct Plan - Growth ISIN: INF879O01027",
                8.0,
            ),
            (28.0, 407.0, "Opening Unit Balance: 0.000", 8.0),
            # Data row 1: right-aligned numeric values intentionally 15-25 pt right of headers!
            (28.0, 392.0, "10-Jan-2024", 8.0),
            (110.0, 392.0, "Purchase - via Online", 8.0),
            (480.0, 392.0, "1,23,456.78", 8.0),
            (592.0, 392.0, "1,000.000", 8.0),
            (694.0, 392.0, "123.4568", 8.0),
            (766.0, 392.0, "1,000.000", 8.0),
            # Row 2: Stamp Duty (only Amount populated, right-aligned at x=495)
            (28.0, 378.0, "10-Jan-2024", 8.0),
            (110.0, 378.0, "Stamp Duty", 8.0),
            (495.0, 378.0, "6.17", 8.0),
            (380.0, 20.0, "Page 1 of 2", 7.5),
        ]
        page2 = [
            (28.0, 565.0, "MFCentralDetailCAS_v1.0", 7.5),
            (310.0, 548.0, "Consolidated Account Statement", 11.0),
            # Repeating period + section tabs + header + (INR) on continuation page!
            (295.0, 534.0, "(From Date : 01-Jan-2024 To Date : 31-Dec-2024)", 8.5),
            (28.0, 518.0, "SoA Holdings   Demat Holdings", 8.5),
            (36.0, 502.0, "Date", 8.0),
            (130.0, 502.0, "Transaction", 8.0),
            (460.0, 502.0, "Amount(INR)", 8.0),
            (568.0, 502.0, "Units", 8.0),
            (663.0, 502.0, "Price(INR)", 8.0),
            (738.0, 502.0, "Unit Balance", 8.0),
            (464.0, 492.0, "(INR)", 7.5),
            # Row 3: SWITCH OUT TO LIQUID with right-aligned data past header x1
            (28.0, 474.0, "15-Jun-2024", 8.0),
            (110.0, 474.0, "SWITCH OUT TO LIQUID", 8.0),
            (480.0, 474.0, "(26,000.00)", 8.0),
            (592.0, 474.0, "(200.000)", 8.0),
            (694.0, 474.0, "130.0000", 8.0),
            (766.0, 474.0, "800.000", 8.0),
            # Closing + uppercase NAV as on + Valuation
            (
                28.0,
                454.0,
                "Closing Unit Balance: 800.000   NAV as on 31-Dec-2024: INR 140.0000   "
                "Valuation on 31-Dec-2024 : INR 1,12,000.00",
                8.0,
            ),
            # Trailing empty-section boilerplate that must NEVER leak into scheme_buf
            (28.0, 430.0, "--- No Demat Folios Found ---", 8.5),
            (28.0, 414.0, "No Zero Balance Folios Found", 8.5),
            (380.0, 20.0, "Page 2 of 2", 7.5),
        ]
        pdf_bytes = build_positioned_pdf([page1, page2], page_size=(842.0, 595.0))
        stmt = parse_cas_pdf(pdf_bytes)

        assert stmt.source_kind == "cas_mfcentral"
        assert stmt.warnings == []
        assert len(stmt.accounts) == 1
        assert len(stmt.instruments) == 1
        assert "INF879O01027" in stmt.instruments
        assert len(stmt.events) == 2
        assert stmt.events[0].event_type == "BUY"
        assert stmt.events[0].quantity == Decimal("1000.000")
        assert stmt.events[0].amount == Decimal("123456.78")
        assert stmt.events[0].fees == Decimal("6.17")
        assert stmt.events[1].event_type == "SWITCH_OUT"
        assert stmt.events[1].quantity == Decimal("200.000")
        assert len(stmt.snapshots) == 1
        assert stmt.snapshots[0].reported_units == Decimal("800.000")

        prev = preview_import(conn, pdf_bytes, "landscape_stimulsoft.pdf")
        commit_import(conn, cfg, prev, pdf_bytes)
        ledger = load_ledger(conn, as_of=date(2024, 12, 31))
        rec = compute_reconcile(ledger)
        assert len(rec) == 1
        assert rec[0].status == "match"
    finally:
        conn.close()


def test_classifier_precedence_and_word_boundaries() -> None:
    from casparser.enums import TransactionType

    classify = mfcentral_cas._classify_transaction

    # Trades mentioning tax keywords with non-zero units must NOT become tax rows.
    assert (
        classify("Redemption (Less STT)", Decimal("-10.000"), Decimal("-1500.00"))
        == TransactionType.REDEMPTION
    )
    assert (
        classify("Purchase (Incl. Stamp Duty)", Decimal("10.000"), Decimal("1000.00"))
        == TransactionType.PURCHASE
    )
    assert (
        classify("IDCW Reinvestment (Net of TDS)", Decimal("2.500"), Decimal("250.00"))
        == TransactionType.DIVIDEND_REINVEST
    )
    # Zero-unit IDCW Payout (Net of TDS) -> DIVIDEND_PAYOUT, NOT TDS_TAX!
    assert (
        classify("IDCW Payout (Net of TDS)", None, Decimal("450.00"))
        == TransactionType.DIVIDEND_PAYOUT
    )
    # Explicit trade verbs before generic IDCW/dividend
    assert (
        classify("Redemption - IDCW Option", Decimal("-5.000"), Decimal("-500.00"))
        == TransactionType.REDEMPTION
    )
    assert (
        classify("Purchase - SIP - IDCW", Decimal("5.000"), Decimal("500.00"))
        == TransactionType.PURCHASE_SIP
    )
    # \bout\b word boundary: "Payout" must NOT trigger SWITCH_OUT_MERGER!
    assert (
        classify("Merger Switch In - IDCW Payout", Decimal("12.000"), Decimal("1200.00"))
        == TransactionType.SWITCH_IN_MERGER
    )
    # "Purchase confirmation info" -> PURCHASE, while "Account info update" with non-zero units
    # must NOT falsely match "nfo"!
    assert (
        classify("Purchase confirmation info", Decimal("5.000"), Decimal("500.00"))
        == TransactionType.PURCHASE
    )
    with pytest.raises(IngestionError, match="Could not classify"):
        classify("Account info update", Decimal("5.000"), Decimal("500.00"))


def test_sign_fix_page_break_dedupe_zero_unit_dedupe_and_purchase_reversal() -> None:
    # 1. Unsigned redemption (20.000 with balance dropping 100 -> 80) repeated at top of page 2,
    #    followed by a zero-unit stamp duty row repeated across a page break,
    #    plus an unsigned purchase reversal (Purchase - SIP 10.000 with balance dropping 90 -> 80).
    scheme = SyntheticScheme(
        amc="PPFAS Mutual Fund",
        folio="10293847/01",
        header_lines=["Parag Parikh Flexi Cap Fund - Direct Plan - Growth ISIN: INF879O01027"],
        opening="0.000",
        txns=[
            SyntheticTxn(
                date="10-Jan-2024",
                description="Purchase - SIP",
                amount="10,000.00",
                units="100.000",
                nav="100.0000",
                balance="100.000",
            ),
            # Unsigned Redemption (balance drops 100 -> 80) — will be sign-fixed to -20.000!
            SyntheticTxn(
                date="15-Feb-2024",
                description="Redemption",
                amount="2,200.00",
                units="20.000",
                nav="110.0000",
                balance="80.000",
            ),
            # Purchase followed by unsigned Purchase Reversal (balance rises 80 -> 90, then drops 90 -> 80)
            SyntheticTxn(
                date="10-Mar-2024",
                description="Purchase - SIP",
                amount="1,100.00",
                units="10.000",
                nav="110.0000",
                balance="90.000",
            ),
            SyntheticTxn(
                date="10-Mar-2024",
                description="Purchase - SIP",
                amount="1,100.00",
                units="10.000",
                nav="110.0000",
                balance="80.000",
            ),
        ],
        closing="80.000",
        nav_date="31-Dec-2024",
        nav_value="120.0000",
        val_date="31-Dec-2024",
        val_value="9,600.00",
    )
    # Break right after txn index 1 (the unsigned Redemption) and duplicate it on page 2!
    pdf_bytes = build_mfcentral_detailed_pdf(
        [scheme],
        page_break_before_txn_index=2,
        duplicate_last_txn_on_break=True,
    )
    stmt = parse_cas_pdf(pdf_bytes)

    # Should have: 1 BUY (100 units) + 1 SELL (20 units); the 10-Mar Purchase + sign-flipped
    # Purchase Reversal cancel each other instead of creating a taxable SELL!
    buys = [e for e in stmt.events if e.event_type == "BUY"]
    sells = [e for e in stmt.events if e.event_type == "SELL"]
    assert len(buys) == 1
    assert buys[0].quantity == Decimal("100.000")
    assert len(sells) == 1
    assert sells[0].quantity == Decimal("20.000")
    assert any("Matched and cancelled" in w for w in stmt.warnings)

    # 2. Zero-unit stamp duty row repeated across a page break must NOT double-allocate stamp duty!
    zero_dup_scheme = SyntheticScheme(
        amc="PPFAS Mutual Fund",
        folio="10293847/01",
        header_lines=["Parag Parikh Flexi Cap Fund - Direct Plan - Growth ISIN: INF879O01027"],
        opening="0.000",
        txns=[
            SyntheticTxn(
                date="10-Jan-2024",
                description="Purchase - SIP",
                amount="10,000.00",
                units="100.000",
                nav="100.0000",
                balance="100.000",
            ),
            SyntheticTxn(
                date="10-Jan-2024",
                description="Stamp Duty",
                amount="0.50",
            ),
            SyntheticTxn(
                date="15-Feb-2024",
                description="Purchase - SIP",
                amount="10,000.00",
                units="100.000",
                nav="100.0000",
                balance="200.000",
            ),
        ],
        closing="200.000",
        nav_date="31-Dec-2024",
        nav_value="100.0000",
        val_date="31-Dec-2024",
        val_value="20,000.00",
    )
    pdf_zero_dup = build_mfcentral_detailed_pdf(
        [zero_dup_scheme],
        page_break_before_txn_index=2,
        duplicate_last_txn_on_break=True,
    )
    stmt_zero = parse_cas_pdf(pdf_zero_dup)
    assert stmt_zero.events[0].fees == Decimal("0.50")


def test_polish_wrapped_amc_pankyc_dash_placeholder_empty_pdf_and_folio_pan() -> None:
    # 1. Wrapped description ending in "Axis MF", FOLIO NO with PANKYC: OK, bare "-" placeholder,
    #    and folio-level PAN override (ZZZZZ9999Z overrides investor ABCDE1234F).
    scheme = SyntheticScheme(
        amc="HDFC Mutual Fund",
        folio="55443322/09 PANKYC: OK KYC: OK",
        folio_pan="ZZZZZ9999Z",
        kyc_line=None,
        header_lines=["HDFC Liquid Fund - Direct Plan - Growth ISIN: INF179KB1HK0"],
        opening="0.000",
        txns=[
            SyntheticTxn(
                date="10-Jan-2024",
                description="Purchase",
                amount="10,000.00",
                units="100.000",
                nav="100.0000",
                balance="100.000",
            ),
            SyntheticTxn(
                date="11-Jan-2024",
                description="Switch Out to",
                continuation_lines=["Axis MF"],
                amount="(2,000.00)",
                units="(20.000)",
                nav="100.0000",
                balance="80.000",
            ),
            SyntheticTxn(
                date="12-Jan-2024",
                description="Address Updated",
                amount="-",
                units="-",
                nav="-",
                balance="80.000",
            ),
        ],
        closing="80.000",
        nav_date="31-Dec-2024",
        nav_value="100.0000",
        val_date="31-Dec-2024",
        val_value="8,000.00",
    )
    pdf_bytes = build_mfcentral_detailed_pdf([scheme], investor_pan="ABCDE1234F")
    stmt = parse_cas_pdf(pdf_bytes)

    assert len(stmt.accounts) == 1
    assert stmt.accounts[0].external_id == "55443322/09"
    assert stmt.accounts[0].detected_pan == "ZZZZZ9999Z"
    assert len(stmt.events) == 2
    assert stmt.events[1].event_type == "SWITCH_OUT"
    assert "Axis MF" in stmt.events[1].description

    # 2. Empty detailed PDF (marker + empty-section boilerplate only) -> clear IngestionError
    empty_pdf = build_positioned_pdf(
        [
            [
                (36.0, 760.0, "MFCentralDetailCAS_v1.0", 7.5),
                (200.0, 742.0, "Consolidated Account Statement", 11.0),
                (36.0, 710.0, "AARAV SHARMA   ABCDE1234F   aarav@example.test", 9.0),
                (36.0, 680.0, "--- No Demat Folios Found ---", 9.0),
            ]
        ]
    )
    with pytest.raises(IngestionError, match="Could not read any folios or schemes"):
        parse_cas_pdf(empty_pdf)


def test_3line_vertically_centered_stimulsoft_headers_across_3_pages(tmp_path: Path) -> None:
    """Multi-page landscape Stimulsoft PDF with 3-line vertically-centered headers
    (`Price` above `Date ... Unit Balance` above `(INR)`) spanning 3 pages for a single folio,
    plus repeating period/tabs and a page-break duplicate row."""
    cfg, conn = _setup(tmp_path)
    try:
        def _header_block(y_mid: float) -> list[tuple[float, float, str, float]]:
            return [
                (28.0, 565.0, "MFCentralDetailCAS_v1.0", 7.5),
                (310.0, 548.0, "Consolidated Account Statement", 11.0),
                (295.0, 534.0, "(From Date : 01-Jan-2024 To Date : 31-Dec-2024)", 8.5),
                (28.0, 518.0, "SoA Holdings   Demat Holdings", 8.5),
                # 3-line vertically centered header: Price at y+6.3, main row at y, (INR) at y-6.4
                (663.0, y_mid + 6.3, "Price", 8.0),
                (36.0, y_mid, "Date", 8.0),
                (130.0, y_mid, "Transaction", 8.0),
                (455.0, y_mid, "Amount (INR)", 8.0),
                (568.0, y_mid, "Units", 8.0),
                (738.0, y_mid, "Unit Balance", 8.0),
                (666.0, y_mid - 6.4, "(INR)", 7.5),
            ]

        page1 = [
            *_header_block(484.0),
            (28.0, 504.0, "AARAV SHARMA   ABCDE1234F   aarav@example.test", 8.5),
            (28.0, 460.0, "PPFAS Mutual Fund", 9.0),
            (28.0, 447.0, "FOLIO NO: 10293847/01", 8.5),
            (28.0, 435.0, "KYC : OK", 8.0),
            (
                28.0,
                423.0,
                "Parag Parikh Flexi Cap Fund - Direct Plan - Growth ISIN: INF879O01027",
                8.0,
            ),
            (28.0, 411.0, "Opening Unit Balance: 0.000", 8.0),
            (28.0, 396.0, "10-Jan-2024", 8.0),
            (110.0, 396.0, "Purchase - SIP", 8.0),
            (480.0, 396.0, "10,000.00", 8.0),
            (592.0, 396.0, "100.000", 8.0),
            (694.0, 396.0, "100.0000", 8.0),
            (766.0, 396.0, "100.000", 8.0),
            (380.0, 20.0, "Page 1 of 3", 7.5),
        ]
        page2 = [
            *_header_block(492.0),
            # Stimulsoft page-break repeated row from page 1
            (28.0, 470.0, "10-Jan-2024", 8.0),
            (110.0, 470.0, "Purchase - SIP", 8.0),
            (480.0, 470.0, "10,000.00", 8.0),
            (592.0, 470.0, "100.000", 8.0),
            (694.0, 470.0, "100.0000", 8.0),
            (766.0, 470.0, "100.000", 8.0),
            # New transaction on page 2
            (28.0, 456.0, "10-May-2024", 8.0),
            (110.0, 456.0, "Purchase - SIP", 8.0),
            (480.0, 456.0, "11,000.00", 8.0),
            (592.0, 456.0, "100.000", 8.0),
            (694.0, 456.0, "110.0000", 8.0),
            (766.0, 456.0, "200.000", 8.0),
            (380.0, 20.0, "Page 2 of 3", 7.5),
        ]
        page3 = [
            *_header_block(492.0),
            (28.0, 470.0, "10-Sep-2024", 8.0),
            (110.0, 470.0, "Redemption", 8.0),
            (480.0, 470.0, "(6,000.00)", 8.0),
            (592.0, 470.0, "(50.000)", 8.0),
            (694.0, 470.0, "120.0000", 8.0),
            (766.0, 470.0, "150.000", 8.0),
            (
                28.0,
                450.0,
                "Closing Unit Balance: 150.000   NAV as on 31-Dec-2024: INR 125.0000   "
                "Valuation on 31-Dec-2024 : INR 18,750.00",
                8.0,
            ),
            (380.0, 20.0, "Page 3 of 3", 7.5),
        ]

        pdf_bytes = build_positioned_pdf([page1, page2, page3], page_size=(842.0, 595.0))
        stmt = parse_cas_pdf(pdf_bytes)

        assert stmt.warnings == []
        assert len(stmt.accounts) == 1
        assert len(stmt.instruments) == 1
        assert "INF879O01027" in stmt.instruments
        assert not any("Price Date" in inst.name for inst in stmt.instruments.values())
        assert len(stmt.events) == 3  # 2 SIPs + 1 Redemption (page-break duplicate dropped)
        assert len(stmt.snapshots) == 1
        assert stmt.snapshots[0].reported_units == Decimal("150.000")

        prev = preview_import(conn, pdf_bytes, "three_page_3line_header.pdf")
        commit_import(conn, cfg, prev, pdf_bytes)
        ledger = load_ledger(conn, as_of=date(2024, 12, 31))
        rec = compute_reconcile(ledger)
        assert len(rec) == 1
        assert rec[0].status == "match"
    finally:
        conn.close()


def test_dividend_description_trailing_number_and_tds_on_idcw_payout() -> None:
    """3-column zero-unit dividend rows whose descriptions end with numbers must not pull
    description numbers into amount/units, and 'TDS on IDCW Payout' must classify as TDS_TAX."""
    from casparser.enums import TransactionType

    assert (
        mfcentral_cas._classify_transaction("TDS on IDCW Payout", None, Decimal("45.00"))
        == TransactionType.TDS_TAX
    )
    assert (
        mfcentral_cas._classify_transaction(
            "Tax Deducted on Dividend Payout", None, Decimal("45.00")
        )
        == TransactionType.TDS_TAX
    )

    page1 = [
        (28.0, 565.0, "MFCentralDetailCAS_v1.0", 7.5),
        (310.0, 548.0, "Consolidated Account Statement", 11.0),
        (295.0, 534.0, "(From Date : 01-Jan-2024 To Date : 31-Dec-2024)", 8.5),
        (28.0, 514.0, "AARAV SHARMA   ABCDE1234F   aarav@example.test", 8.5),
        (36.0, 494.0, "Date", 8.0),
        (130.0, 494.0, "Transaction", 8.0),
        (460.0, 494.0, "Amount", 8.0),
        (568.0, 494.0, "Units", 8.0),
        (663.0, 494.0, "Price", 8.0),
        (738.0, 494.0, "Unit Balance", 8.0),
        (28.0, 474.0, "PPFAS Mutual Fund", 9.0),
        (28.0, 461.0, "FOLIO NO: 10293847/01", 8.5),
        (28.0, 449.0, "Parag Parikh Flexi Cap Fund - Direct Plan - IDCW ISIN: INF879O01027", 8.0),
        (28.0, 437.0, "Opening Unit Balance: 100.000", 8.0),
        # 3-column zero-unit IDCW Payout @ 1.50 (Amount + Price + Unit Balance; Units blank!)
        (28.0, 422.0, "15-Mar-2024", 8.0),
        (110.0, 422.0, "IDCW Payout @ 1.50", 8.0),
        (480.0, 422.0, "150.00", 8.0),
        (694.0, 422.0, "100.0000", 8.0),
        (766.0, 422.0, "100.000", 8.0),
        # Standalone TDS on IDCW Payout (zero-unit, must be classified as TDS_TAX and not emitted as DIVIDEND)
        (28.0, 408.0, "15-Mar-2024", 8.0),
        (110.0, 408.0, "TDS on IDCW Payout", 8.0),
        (480.0, 408.0, "15.00", 8.0),
        # 3-column zero-unit Dividend Payout FY 2024 (Amount + Price + Unit Balance; Units blank!)
        (28.0, 394.0, "20-Sep-2024", 8.0),
        (110.0, 394.0, "Dividend Payout FY 2024", 8.0),
        (480.0, 394.0, "200.00", 8.0),
        (694.0, 394.0, "105.0000", 8.0),
        (766.0, 394.0, "100.000", 8.0),
        (
            28.0,
            374.0,
            "Closing Unit Balance: 100.000   NAV as on 31-Dec-2024: INR 110.0000   "
            "Valuation on 31-Dec-2024 : INR 11,000.00",
            8.0,
        ),
        (380.0, 20.0, "Page 1 of 1", 7.5),
    ]
    pdf_bytes = build_positioned_pdf([page1], page_size=(842.0, 595.0))
    doc = pdfium.PdfDocument(io.BytesIO(pdf_bytes), password="")
    try:
        cas_data = parse_mfcentral_detailed_cas(doc)
    finally:
        doc.close()

    txns = cas_data["folios"][0]["schemes"][0]["transactions"]
    assert len(txns) == 3

    assert txns[0]["type"] == TransactionType.DIVIDEND_PAYOUT
    assert txns[0]["description"] == "IDCW Payout @ 1.50"
    assert txns[0]["amount"] == "150.00"
    assert txns[0]["units"] is None

    assert txns[1]["type"] == TransactionType.TDS_TAX
    assert txns[1]["amount"] == "15.00"
    assert txns[1]["units"] is None

    assert txns[2]["type"] == TransactionType.DIVIDEND_PAYOUT
    assert txns[2]["description"] == "Dividend Payout FY 2024"
    assert txns[2]["amount"] == "200.00"
    assert txns[2]["units"] is None


def test_ones_on_a_line_of_low_characters_are_not_split() -> None:
    """ "11-Jan" and "1.40" stay whole beside asterisks and small letters, and the row stays in
    the fund (the empty space beside a "1" was read as a gap between words)."""
    rows = [
        ("10-Jan-2024", "Purchase", "20,000.00", "400.000", "50.0000", "400.000"),
        ("10-Jan-2024", "*** TDS on Above ***", "1.40", None, None, None),
        ("11-Jan-2024", "*** TDS on Above ***", "11.10", None, None, None),
        ("11-Jan-2024", "*** SIP Rejected - Insufficient Balance ***", None, None, None, None),
        ("12-Feb-2024", "Purchase", "20,000.00", "400.000", "50.0000", "800.000"),
    ]
    pdf_bytes = build_mfcentral_detailed_pdf(
        [
            SyntheticScheme(
                "PPFAS Mutual Fund",
                "10293847/01",
                ["Parag Parikh Flexi Cap Fund - Direct Plan - Growth ISIN: INF879O01027"],
                opening="0.000",
                txns=[SyntheticTxn(*row) for row in rows],
                closing="800.000",
                nav_date="31-Dec-2024",
                nav_value="60.0000",
                val_date="31-Dec-2024",
                val_value="48,000.00",
            )
        ]
    )
    doc = pdfium.PdfDocument(io.BytesIO(pdf_bytes), password="")
    try:
        cas_data = parse_mfcentral_detailed_cas(doc)
    finally:
        doc.close()

    (folio,) = cas_data["folios"]
    (scheme,) = folio["schemes"]
    assert [
        (str(t["date"]), t["description"], t["amount"], t["units"]) for t in scheme["transactions"]
    ] == [
        ("2024-01-10", "Purchase", "20000.00", "400.000"),
        ("2024-01-10", "*** TDS on Above ***", "1.40", None),
        ("2024-01-11", "*** TDS on Above ***", "11.10", None),
        ("2024-01-11", "*** SIP Rejected - Insufficient Balance ***", None, None),
        ("2024-02-12", "Purchase", "20000.00", "400.000"),
    ]
