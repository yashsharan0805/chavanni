"""Tests for Nifty 50 TRI benchmark feed, rich Overview payload, ETF detection, and asset allocation."""

from __future__ import annotations

import json
from datetime import date
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

import httpx
from casparser.enums import CASFileType, FileType, TransactionType
from fastapi.testclient import TestClient

from chavanni.core.config import Config
from chavanni.core.db.connect import connect_rw
from chavanni.core.db.migrate import migrate
from chavanni.core.feeds.benchmark import MFAPI_NIFTY50_URL, NIFTY_CHART_URL, sync_nifty_benchmark
from chavanni.core.ingest.instrument_kind import instrument_kind_for_row
from chavanni.core.ingest.parsers.cas_pdf import parse_cas_pdf
from chavanni.core.ingest.parsers.zerodha import parse_zerodha_tradebook
from chavanni.core.ledger.models import is_etf_instrument
from chavanni.core.seed_demo import seed_demo_data
from chavanni.web.app import create_app
from chavanni.web.auth import create_session, session_cookie_name


def _auth_client(tmp_path: Path) -> tuple[Config, TestClient]:
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "cfg")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    conn = connect_rw(cfg.db_path)
    sess = create_session(conn, scope="full")
    conn.close()
    app = create_app(cfg)
    client = TestClient(app, base_url="https://localhost")
    client.cookies.set(session_cookie_name(cfg), sess.session_id)
    return cfg, client


def test_sync_nifty_benchmark_mfapi_primary_yahoo_fallback_and_idempotency(tmp_path: Path) -> None:
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "cfg")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    conn = connect_rw(cfg.db_path)

    mfapi_payload = {
        "meta": {"scheme_code": 120716, "scheme_name": "UTI Nifty 50 Index Fund - Direct Plan - Growth"},
        "data": [
            {"date": "15-12-2026", "nav": "165.4321"},
            {"date": "14-12-2026", "nav": "164.1000"},
            {"date": "bad-date", "nav": "100.0"},
        ],
    }

    def _mfapi_handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == MFAPI_NIFTY50_URL:
            return httpx.Response(200, text=json.dumps(mfapi_payload))
        return httpx.Response(429, text="Too Many Requests")

    with httpx.Client(transport=httpx.MockTransport(_mfapi_handler)) as http:
        res1 = sync_nifty_benchmark(conn, http=http)
        assert res1 == {"prices_upserted": 2, "source": "mfapi_nifty50_tri", "data_date": "2026-12-15"}

        # Idempotent re-run updates cleanly without duplicating rows
        mfapi_payload["data"][0]["nav"] = "166.0000"
        res2 = sync_nifty_benchmark(conn, http=http)
        assert res2["prices_upserted"] == 2

    rows = conn.execute(
        """
        SELECT p.as_of, p.price, p.source
        FROM prices p
        JOIN instruments i ON i.id = p.instrument_id
        WHERE i.kind = 'benchmark' AND i.ticker = 'NIFTY50'
        ORDER BY p.as_of ASC
        """
    ).fetchall()
    assert [(r["as_of"], r["price"], r["source"]) for r in rows] == [
        ("2026-12-14", "164.1000", "mfapi_nifty50_tri"),
        ("2026-12-15", "166.0000", "mfapi_nifty50_tri"),
    ]

    # When mfapi.in fails, Yahoo Finance chart JSON acts as fallback
    yahoo_payload = {
        "chart": {
            "result": [
                {
                    "timestamp": [1765500000],  # valid epoch
                    "indicators": {"quote": [{"close": [24850.75]}]},
                }
            ]
        }
    }

    def _yahoo_fallback_handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == MFAPI_NIFTY50_URL:
            return httpx.Response(503, text="Upstream down")
        if str(request.url) == NIFTY_CHART_URL:
            return httpx.Response(200, text=json.dumps(yahoo_payload))
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(_yahoo_fallback_handler)) as http:
        res3 = sync_nifty_benchmark(conn, http=http)
    assert res3 == {"prices_upserted": 1, "source": "yahoo_nse", "data_date": "2025-12-12"}
    sources_left = {
        r["source"]
        for r in conn.execute(
            """
            SELECT DISTINCT p.source FROM prices p
            JOIN instruments i ON i.id = p.instrument_id
            WHERE i.kind = 'benchmark' AND i.ticker = 'NIFTY50'
            """
        ).fetchall()
    }
    assert sources_left == {"yahoo_nse"}
    conn.close()


def test_overview_rich_dashboard_payload_and_benchmark_series(tmp_path: Path) -> None:
    cfg, client = _auth_client(tmp_path)
    conn = connect_rw(cfg.db_path)
    seed_demo_data(conn)
    conn.close()

    with client:
        r = client.get("/api/overview")
        assert r.status_code == 200
        data = r.json()

    assert data["holdings_count"] >= 14
    assert len(data["asset_mix"]) >= 2
    assert len(data["market_cap_mix"]) >= 1
    assert len(data["sector_mix"]) >= 1
    assert len(data["top_holdings"]) >= 1
    assert len(data["top_gainers"]) >= 1
    assert len(data["monthly_cashflows"]) == 12
    assert any(p["benchmark_pct"] is not None for p in data["twr_series"])

    chips = {c["label"]: c for c in data["freshness_chips"]}
    assert "Nifty 50 TRI" in chips
    assert chips["Nifty 50 TRI"]["last_date"] is not None

    # Asset mix values should be well-formed decimals summing cleanly
    total_pct = sum(Decimal(s["pct"]) for s in data["asset_mix"])
    assert Decimal("98.0") <= total_pct <= Decimal("102.0")


def test_etf_detection_existing_db_and_parsers_and_fof_exclusion(tmp_path: Path) -> None:
    # 1. Unit checks for ETF vs Mutual Fund FoF discrimination
    assert is_etf_instrument(kind="mutual_fund", name="Nippon India ETF Nifty BeES")
    assert is_etf_instrument(kind="mutual_fund", name="HDFC Nifty 50 ETF - Growth")
    assert not is_etf_instrument(kind="mutual_fund", name="HDFC Gold ETF Fund of Fund - Direct Plan - Growth")
    assert not is_etf_instrument(kind="mutual_fund", name="Motilal Oswal Nasdaq 100 FOF - Direct Plan - Growth")
    # A truncated depository scheme name can omit the word ETF; ordinary fund markers still exclude it.
    assert is_etf_instrument(
        kind="mutual_fund",
        name="EXAMPLE AMC#EXAMPLE MF\x02 EXAMPLE NASDAQ 100",
        isin="INF000A01AP3",
        allow_plain_index_name=True,
    )
    # The heuristic is off for ordinary/mapped imports; only CAS parsing opts in when lookup misses.
    assert not is_etf_instrument(
        kind="mutual_fund",
        name="EXAMPLE AMC#EXAMPLE MF\x02 EXAMPLE NASDAQ 100",
        isin="INF000A01AP3",
    )
    assert not is_etf_instrument(
        kind="mutual_fund", name="EXAMPLE AMC#EXAMPLE MF EXAMPLE NASDAQ 100 INDEX FUND"
    )
    assert not is_etf_instrument(
        kind="mutual_fund", name="EXAMPLE AMC#EXAMPLE MF EXAMPLE NASDAQ 100 FOF"
    )
    # The fallback only applies to fund ISINs, never company shares whose names mention gold/indexes.
    assert not is_etf_instrument(
        kind="mutual_fund", name="SENCO GOLD LIMITED", isin="INE602W01027"
    )
    assert instrument_kind_for_row(
        isin="INE602W01027", name="SENCO GOLD LIMITED", file_kind="shares_etf"
    ) == ("equity", None)
    kind, reason = instrument_kind_for_row(
        isin="INF247L01718",
        name="MOTILAL OSWAL NASDAQ 100",
        file_kind="shares_etf",
    )
    assert kind == "" and reason == "is an ordinary mutual fund, not a share or ETF"

    # 2. Zerodha parser classifies diverse NSE ETF tickers natively as kind='etf'
    z_csv = (
        b"symbol,isin,trade_date,exchange,segment,trade_type,quantity,price,trade_id\n"
        b"MON100,INF247L01AP3,2026-04-10,NSE,EQ,buy,10,150.00,T1\n"
        b"LIQUIDCASE,INF0R8701015,2026-04-10,NSE,EQ,buy,10,105.00,T2\n"
        b"SETFNIF50,INF200KA1FS1,2026-04-10,NSE,EQ,buy,10,250.00,T3\n"
        b"GOLDBEES,INF204KB17I5,2026-04-10,NSE,EQ,buy,10,60.00,T4\n"
        b"INFY,INE009A01021,2026-04-10,NSE,EQ,buy,5,1800.00,T5\n"
    )
    z_parsed = parse_zerodha_tradebook(z_csv, filename="tradebook-AB1234-EQ.csv")
    kinds_by_ticker = {i.ticker: i.kind for i in z_parsed.instruments.values()}
    assert kinds_by_ticker["MON100"] == "etf"
    assert kinds_by_ticker["LIQUIDCASE"] == "etf"
    assert kinds_by_ticker["SETFNIF50"] == "etf"
    assert kinds_by_ticker["GOLDBEES"] == "etf"
    assert kinds_by_ticker["INFY"] == "equity"

    # 3. CAS PDF parser classifies ETF scheme inside folio/demat as etf, while keeping FoF as mutual_fund
    fake_cas = {
        "statement_period": {"from": "01-Apr-2026", "to": "10-May-2026"},
        "file_type": FileType.CAMS,
        "cas_type": CASFileType.DETAILED,
        "investor_info": {"name": "Test User", "email": "", "address": "", "mobile": ""},
        "folios": [
            {
                "folio": "12345/67",
                "amc": "Nippon India Mutual Fund",
                "PAN": "ABCDE1234F",
                "schemes": [
                    {
                        "scheme": "Nippon India ETF Nifty BeES - Growth",
                        "type": "EQUITY",
                        "isin": "INF204KB14I2",
                        "amfi": "102885",
                        "valuation": {"date": date(2026, 5, 10), "value": "2700", "nav": "270"},
                        "transactions": [
                            {
                                "date": date(2026, 4, 15),
                                "description": "Purchase",
                                "amount": Decimal("2600"),
                                "units": Decimal("10"),
                                "nav": Decimal("260"),
                                "balance": Decimal("10"),
                                "type": TransactionType.PURCHASE,
                            }
                        ],
                    },
                    {
                        "scheme": "Motilal Oswal Nasdaq 100 FOF - Direct Plan - Growth",
                        "type": "EQUITY",
                        "isin": "INF247L01718",
                        "amfi": "145552",
                        "valuation": {"date": date(2026, 5, 10), "value": "400", "nav": "40"},
                        "transactions": [
                            {
                                "date": date(2026, 4, 15),
                                "description": "Purchase",
                                "amount": Decimal("380"),
                                "units": Decimal("10"),
                                "nav": Decimal("38"),
                                "balance": Decimal("10"),
                                "type": TransactionType.PURCHASE,
                            }
                        ],
                    },
                ],
            }
        ],
    }
    with patch("chavanni.core.ingest.parsers.cas_pdf.casparser.read_cas_pdf", return_value=fake_cas):
        cas_parsed = parse_cas_pdf(b"%PDF-1.4 dummy")
    cas_kinds = {i.isin: i.kind for i in cas_parsed.instruments.values()}
    assert cas_kinds["INF204KB14I2"] == "etf"
    assert cas_kinds["INF247L01718"] == "mutual_fund"

    # 4. Existing DB with legacy kind='mutual_fund' ETF rows still filters into ETFs (not MFs)
    cfg, client = _auth_client(tmp_path)
    conn = connect_rw(cfg.db_path)
    now = "2026-05-10T00:00:00Z"
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('ABCDE1234F', 'Self', 1, ?)",
            (now,),
        )
        acc_id = int(
            conn.execute(
                """
                INSERT INTO accounts (kind, institution, external_id, owner_pan, holding_pattern, created_at)
                VALUES ('mf_folio', 'CAMS', '99999', 'ABCDE1234F', 'single', ?)
                """,
                (now,),
            ).lastrowid
        )
        etf_id = int(
            conn.execute(
                """
                INSERT INTO instruments (kind, isin, ticker, exchange, name, currency)
                VALUES ('mutual_fund', 'INF204KB14I2', 'NIFTYBEES', 'AMFI', 'Nippon India ETF Nifty BeES', 'INR')
                """
            ).lastrowid
        )
        mf_id = int(
            conn.execute(
                """
                INSERT INTO instruments (kind, isin, exchange, name, currency)
                VALUES ('mutual_fund', 'INF247L01718', 'AMFI', 'Motilal Oswal Nasdaq 100 FOF - Direct Plan - Growth', 'INR')
                """
            ).lastrowid
        )
        conn.execute(
            """
            INSERT INTO ledger_events (
                event_type, account_id, instrument_id, trade_date,
                quantity, price, amount, fees, source_kind, dedup_key, occurrence_index, created_at
            ) VALUES ('BUY', ?, ?, '2026-04-10', '10', '260', '2600', '0', 'cas_pdf', 'k_etf', 0, ?)
            """,
            (acc_id, etf_id, now),
        )
        conn.execute(
            """
            INSERT INTO ledger_events (
                event_type, account_id, instrument_id, trade_date,
                quantity, price, amount, fees, source_kind, dedup_key, occurrence_index, created_at
            ) VALUES ('BUY', ?, ?, '2026-04-10', '20', '40', '800', '0', 'cas_pdf', 'k_mf', 0, ?)
            """,
            (acc_id, mf_id, now),
        )
        conn.execute(
            "INSERT INTO prices (instrument_id, as_of, source, price, currency) VALUES (?, '2026-05-10', 'amfi_nav', '275', 'INR')",
            (etf_id,),
        )
        conn.execute(
            "INSERT INTO prices (instrument_id, as_of, source, price, currency) VALUES (?, '2026-05-10', 'amfi_nav', '42', 'INR')",
            (mf_id,),
        )
        conn.execute("COMMIT")
    conn.close()

    with client:
        etf_holdings = client.get("/api/holdings?bucket=etfs").json()
        assert [h["instrument_id"] for h in etf_holdings] == [etf_id]
        assert etf_holdings[0]["kind"] == "etf"

        mf_holdings = client.get("/api/holdings?bucket=mutual_funds").json()
        assert [h["instrument_id"] for h in mf_holdings] == [mf_id]
        assert mf_holdings[0]["kind"] == "mutual_fund"


def test_unclassified_mf_never_produces_phantom_epf_ppf_in_overview(tmp_path: Path) -> None:
    cfg, client = _auth_client(tmp_path)
    conn = connect_rw(cfg.db_path)
    now = "2026-05-10T00:00:00Z"
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('ABCDE1234F', 'Self', 1, ?)",
            (now,),
        )
        acc_id = int(
            conn.execute(
                """
                INSERT INTO accounts (kind, institution, external_id, owner_pan, holding_pattern, created_at)
                VALUES ('mf_folio', 'CAMS', '77777', 'ABCDE1234F', 'single', ?)
                """,
                (now,),
            ).lastrowid
        )
        # Unclassified MF with NULL category & sub_category (no EPF/PPF anywhere in DB)
        hybrid_id = int(
            conn.execute(
                """
                INSERT INTO instruments (kind, isin, exchange, name, currency)
                VALUES ('mutual_fund', 'INF966L01AA0', 'AMFI', 'Quant Multi Asset Fund - Direct Growth', 'INR')
                """
            ).lastrowid
        )
        # Gold ETF with category Other Scheme / Gold ETF
        gold_etf_id = int(
            conn.execute(
                """
                INSERT INTO instruments (kind, isin, ticker, exchange, name, category, sub_category, currency)
                VALUES ('etf', 'INF204KB17I5', 'GOLDBEES', 'NSE', 'Nippon India ETF Gold BeES', 'Other Scheme', 'Gold ETF', 'INR')
                """
            ).lastrowid
        )
        conn.execute(
            """
            INSERT INTO ledger_events (
                event_type, account_id, instrument_id, trade_date,
                quantity, price, amount, fees, source_kind, dedup_key, occurrence_index, created_at
            ) VALUES ('BUY', ?, ?, '2026-04-10', '100', '120', '12000', '0', 'cas_pdf', 'k_hyb', 0, ?)
            """,
            (acc_id, hybrid_id, now),
        )
        conn.execute(
            """
            INSERT INTO ledger_events (
                event_type, account_id, instrument_id, trade_date,
                quantity, price, amount, fees, source_kind, dedup_key, occurrence_index, created_at
            ) VALUES ('BUY', ?, ?, '2026-04-10', '50', '60', '3000', '0', 'zerodha_tradebook', 'k_gld', 0, ?)
            """,
            (acc_id, gold_etf_id, now),
        )
        conn.execute(
            "INSERT INTO prices (instrument_id, as_of, source, price, currency) VALUES (?, '2026-05-10', 'amfi_nav', '125', 'INR')",
            (hybrid_id,),
        )
        conn.execute(
            "INSERT INTO prices (instrument_id, as_of, source, price, currency) VALUES (?, '2026-05-10', 'nse_bhavcopy', '62', 'INR')",
            (gold_etf_id,),
        )
        conn.execute("COMMIT")
    conn.close()

    with client:
        ov = client.get("/api/overview").json()

    alloc_labels = {r["label"] for r in ov["allocation_rows"]}
    mix_labels = {s["label"] for s in ov["asset_mix"]}
    assert "Provident & Fixed (EPF/PPF)" not in alloc_labels
    assert "Provident & Fixed (EPF/PPF)" not in mix_labels
    assert alloc_labels == {"Hybrid & Other MFs", "Gold & SGB"}
    # Prices are older than the 30-day lookup window here, so no holding is priced: asset_mix
    # has no priced slices (never ₹0/100% slices), and no phantom EPF/PPF label appears.
    assert mix_labels <= {"Hybrid & Other MFs", "Gold & SGB"}


def test_overview_period_start_supports_five_years() -> None:
    from chavanni.core.analytics.overview import period_start

    today = date(2026, 12, 21)
    assert period_start("5Y", today) == date(2021, 12, 22)
    assert period_start("1Y", today) == date(2025, 12, 21)


def test_overview_api_accepts_five_year_period(tmp_path: Path) -> None:
    cfg, client = _auth_client(tmp_path)
    conn = connect_rw(cfg.db_path)
    seed_demo_data(conn)
    conn.close()
    with client:
        r = client.get("/api/overview?period=5Y")
        assert r.status_code == 200
        assert "twr_series" in r.json()


def test_overview_market_cap_eligibility_excludes_debt_etf_and_unknown_fund(tmp_path: Path) -> None:
    from chavanni.core.db.connect import write_tx

    cfg, client = _auth_client(tmp_path)
    conn = connect_rw(cfg.db_path)
    now = "2026-12-23T00:00:00Z"
    with write_tx(conn):
        conn.execute(
            "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('ABCDE1234F', 'Self', 1, ?)",
            (now,),
        )
        acc_id = int(
            conn.execute(
                """
                INSERT INTO accounts (kind, institution, external_id, owner_pan, holding_pattern, created_at)
                VALUES ('demat', 'Zerodha', 'Z1', 'ABCDE1234F', 'single', ?)
                """,
                (now,),
            ).lastrowid
        )
        debt_etf = int(
            conn.execute(
                """
                INSERT INTO instruments (kind, isin, ticker, exchange, name, category, sub_category, currency)
                VALUES ('etf', 'INF732E01037', 'LIQUIDBEES', 'NSE', 'Nippon India ETF Liquid BeES',
                        'Exchange Traded Funds (ETFs)', 'Debt ETF', 'INR')
                """
            ).lastrowid
        )
        generic_debt_etf = int(
            conn.execute(
                """
                INSERT INTO instruments (kind, isin, ticker, exchange, name, category, sub_category, currency)
                VALUES ('etf', 'INF740KA1EU7', 'LIQUIDADD', 'NSE', 'DSP NIFTY 1D Rate Liquid ETF',
                        'Other Scheme', 'Other ETFs', 'INR')
                """
            ).lastrowid
        )
        unknown_mf = int(
            conn.execute(
                """
                INSERT INTO instruments (kind, isin, exchange, name, category, sub_category, currency)
                VALUES ('mutual_fund', 'INF000A01005', 'AMFI', 'Mystery Opportunities Fund', NULL, NULL, 'INR')
                """
            ).lastrowid
        )
        for idx, (inst_id, qty, px) in enumerate(
            ((debt_etf, "10", "1000"), (generic_debt_etf, "5", "1000"), (unknown_mf, "20", "100"))
        ):
            conn.execute(
                """
                INSERT INTO ledger_events (
                    event_type, account_id, instrument_id, trade_date,
                    quantity, price, amount, fees, source_kind, dedup_key, occurrence_index, created_at
                ) VALUES ('BUY', ?, ?, '2026-12-01', ?, ?, ?, '0', 'manual', ?, 0, ?)
                """,
                (acc_id, inst_id, qty, px, str(Decimal(qty) * Decimal(px)), f"k_{idx}", now),
            )
            if inst_id != generic_debt_etf:
                conn.execute(
                    "INSERT INTO prices (instrument_id, as_of, source, price, currency) VALUES (?, '2026-12-22', 'test', ?, 'INR')",
                    (inst_id, px),
                )
    conn.close()

    with client:
        ov = client.get("/api/overview").json()

    assert ov["market_cap_mix"] == []
    assert ov["market_cap_eligible_count"] == 0
    assert ov["market_cap_unpriced_count"] == 0


def test_overview_market_cap_eligibility_counts_unpriced_and_missing_disclosure(tmp_path: Path) -> None:
    from chavanni.core.db.connect import write_tx

    cfg, client = _auth_client(tmp_path)
    conn = connect_rw(cfg.db_path)
    now = "2026-12-23T00:00:00Z"
    with write_tx(conn):
        conn.execute(
            "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('ABCDE1234F', 'Self', 1, ?)",
            (now,),
        )
        acc_id = int(
            conn.execute(
                """
                INSERT INTO accounts (kind, institution, external_id, owner_pan, holding_pattern, created_at)
                VALUES ('demat', 'Zerodha', 'Z1', 'ABCDE1234F', 'single', ?)
                """,
                (now,),
            ).lastrowid
        )
        eq_mf = int(
            conn.execute(
                """
                INSERT INTO instruments (kind, isin, exchange, name, category, sub_category, currency)
                VALUES ('mutual_fund', 'INF879O01027', 'AMFI', 'Sample Equity Flexi Cap',
                        'Equity Scheme', 'Flexi Cap Fund', 'INR')
                """
            ).lastrowid
        )
        unpriced_stock = int(
            conn.execute(
                """
                INSERT INTO instruments (kind, isin, ticker, exchange, name, currency)
                VALUES ('equity', 'INE002A01018', 'RELIANCE', 'NSE', 'Reliance Industries Ltd', 'INR')
                """
            ).lastrowid
        )
        conn.execute(
            """
            INSERT INTO ledger_events (
                event_type, account_id, instrument_id, trade_date,
                quantity, price, amount, fees, source_kind, dedup_key, occurrence_index, created_at
            ) VALUES ('BUY', ?, ?, '2026-12-01', '100', '50', '5000', '0', 'manual', 'k_mf', 0, ?)
            """,
            (acc_id, eq_mf, now),
        )
        conn.execute(
            """
            INSERT INTO ledger_events (
                event_type, account_id, instrument_id, trade_date,
                quantity, price, amount, fees, source_kind, dedup_key, occurrence_index, created_at
            ) VALUES ('BUY', ?, ?, '2026-12-01', '2', '2500', '5000', '0', 'manual', 'k_eq', 0, ?)
            """,
            (acc_id, unpriced_stock, now),
        )
        conn.execute(
            "INSERT INTO prices (instrument_id, as_of, source, price, currency) VALUES (?, '2026-12-22', 'amfi_nav', '52', 'INR')",
            (eq_mf,),
        )
    conn.close()

    with client:
        ov = client.get("/api/overview").json()

    assert ov["market_cap_mix"] == []
    assert ov["market_cap_eligible_count"] == 2
    assert ov["market_cap_unpriced_count"] == 1
