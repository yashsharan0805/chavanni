"""Zero-leak synthetic recipe contribution tests (issue #211)."""

from __future__ import annotations

import base64
import io
from dataclasses import replace
from pathlib import Path

import openpyxl
import pytest
from fastapi.testclient import TestClient

from chavanni.core.config import Config
from chavanni.core.db.connect import connect_rw
from chavanni.core.db.migrate import migrate
from chavanni.core.ingest.models import IngestionError
from chavanni.core.ingest.pipeline.commit import commit_import
from chavanni.core.ingest.pipeline.preview import preview_import
from chavanni.core.ingest.pipeline.undo import reverse_import
from chavanni.core.ingest.recipes import (
    GITHUB_RECIPE_ISSUE_URL,
    ContributionUnsafeError,
    RecipeValidationError,
    build_contribution_for_import,
    extract_safe_contribution_spec,
    generate_contribution,
    install_user_recipe,
    parse_recipe_toml,
)
from chavanni.web.app import create_app
from chavanni.web.auth import create_session, session_cookie_name

SAMPLE_PAN = "ABCDE1234F"

CANARIES = [
    "Secret Canary Holdings Pvt Ltd",
    "INE999Z99999",
    "SECRETCANARY",
    "ORD-CANARY-778899",
    "FOLIO-CANARY-554433",
    "987654.32",
    "12345.67",
    "19-11-2023",
    "Private Canary Remark",
    "My Secret Personal Account",
    SAMPLE_PAN,
]


def _setup(tmp_path: Path):
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "cfg")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    return cfg, connect_rw(cfg.db_path)


def _assert_zero_canaries(generated, is_xlsx: bool = False) -> None:
    blobs = [
        generated.recipe_toml,
        generated.sample_preview_text,
        generated.issue_url,
    ]
    raw_sample = base64.b64decode(generated.sample_base64)
    if is_xlsx:
        wb = openpyxl.load_workbook(io.BytesIO(raw_sample), data_only=True)
        for ws in wb.worksheets:
            for row in ws.iter_rows(values_only=True):
                blobs.append(" ".join(str(c) for c in row if c is not None))
        wb.close()
    else:
        blobs.append(raw_sample.decode("utf-8"))

    combined = "\n".join(blobs)
    for canary in CANARIES:
        assert canary not in combined, f"Leaked canary '{canary}' into contribution output!"
    assert generated.issue_url == GITHUB_RECIPE_ISSUE_URL
    assert "account_name" not in generated.recipe_toml
    assert "default_account" not in generated.recipe_toml
    assert "instruments" not in generated.recipe_toml


def test_contribute_csv_zero_canary_leak_and_roundtrip_on_clean_db(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path / "owner")
    _cfg_clean, conn_clean = _setup(tmp_path / "clean")
    try:
        source_csv = (
            b"Trade Date,Stock Name,Symbol,ISIN,Side,Qty,Price,Amount,Brokerage,Order Ref,Remark,Status\n"
            b"19-11-2023,Secret Canary Holdings Pvt Ltd,SECRETCANARY,INE999Z99999,BUY,80,12345.67,987654.32,125.00,ORD-CANARY-778899,Private Canary Remark,Executed\n"
            b"19-11-2023,Secret Canary Holdings Pvt Ltd,SECRETCANARY,INE999Z99999,SELL,10,12345.67,123456.70,25.00,ORD-CANARY-778899,Private Canary Remark,Cancelled\n"
        )
        mapping = {
            "file_kind": "csv",
            "columns": [
                "Trade Date",
                "Stock Name",
                "Symbol",
                "ISIN",
                "Side",
                "Qty",
                "Price",
                "Amount",
                "Brokerage",
                "Order Ref",
                "Remark",
                "Status",
            ],
            "fields": [
                "date",
                "name",
                "ticker",
                "isin",
                "type",
                "quantity",
                "price",
                "amount",
                "fees",
                "transaction_id",
                "ignore",
                "ignore",
            ],
            "kind": "shares_etf",
            "account_name": "My Secret Personal Account",
            "date_order": "dmy",
            "type_source": "column",
            "amount_basis": "before_charges",
            "words": {"BUY": "buy", "SELL": "sell"},
            "status_words": {"Status": {"Executed": "use", "Cancelled": "leave_out"}},
        }
        prev = preview_import(conn, source_csv, "canary.csv", mapping=mapping)
        res = commit_import(
            conn,
            cfg,
            prev,
            source_csv,
            pan_confirmations={prev.accounts[0].account_key: SAMPLE_PAN},
        )
        generated = build_contribution_for_import(
            conn,
            cfg,
            res.import_file_id,
            broker="CanaryTestBroker",
            report_name="Equity Export",
            download_hint="Reports -> Equity -> CSV",
        )
        _assert_zero_canaries(generated, is_xlsx=False)

        # Load exported recipe on a clean empty DB and run preview_import on generated sample!
        install_user_recipe(conn_clean, generated.recipe_toml.encode("utf-8"))
        sample_bytes = base64.b64decode(generated.sample_base64)
        clean_prev = preview_import(conn_clean, sample_bytes, generated.sample_filename)
        assert clean_prev.recipe is not None
        assert clean_prev.recipe.id == generated.recipe_id
        assert clean_prev.new_count >= 2
    finally:
        conn.close()
        conn_clean.close()


def test_contribute_xlsx_zero_canary_leak_and_roundtrip_on_clean_db(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path / "owner_x")
    _cfg_clean, conn_clean = _setup(tmp_path / "clean_x")
    try:
        wb = openpyxl.Workbook()
        ws = wb.active
        assert ws is not None
        ws.title = "Folio Trades"
        ws.append(["Date", "Folio", "Scheme", "ISIN", "Type", "Units", "NAV", "Amount"])
        ws.append(
            [
                "19-11-2023",
                "FOLIO-CANARY-554433",
                "Secret Canary Holdings Pvt Ltd",
                "INF999Z99998",
                "Purchase",
                "100",
                "123.45",
                "12345.00",
            ]
        )
        buf = io.BytesIO()
        wb.save(buf)
        wb.close()
        raw_xlsx = buf.getvalue()

        mapping = {
            "file_kind": "excel",
            "sheet": "Folio Trades",
            "columns": ["Date", "Folio", "Scheme", "ISIN", "Type", "Units", "NAV", "Amount"],
            "fields": ["date", "account", "name", "isin", "type", "quantity", "price", "amount"],
            "kind": "mutual_fund",
            "account_name": "My Secret Personal Account",
            "date_order": "dmy",
            "type_source": "column",
            "amount_basis": "before_charges",
            "words": {"Purchase": "buy"},
        }
        prev = preview_import(conn, raw_xlsx, "canary_mf.xlsx", mapping=mapping)
        res = commit_import(
            conn,
            cfg,
            prev,
            raw_xlsx,
            pan_confirmations={prev.accounts[0].account_key: SAMPLE_PAN},
        )
        generated = build_contribution_for_import(
            conn,
            cfg,
            res.import_file_id,
            broker="CanaryMFBroker",
            report_name="MF Sheet",
        )
        _assert_zero_canaries(generated, is_xlsx=True)

        install_user_recipe(conn_clean, generated.recipe_toml.encode("utf-8"))
        sample_bytes = base64.b64decode(generated.sample_base64)
        clean_prev = preview_import(conn_clean, sample_bytes, generated.sample_filename)
        assert clean_prev.recipe is not None
        assert clean_prev.recipe.id == generated.recipe_id
        assert clean_prev.new_count >= 2
    finally:
        conn.close()
        conn_clean.close()


def test_contribute_refuses_unsafe_headings_and_words() -> None:
    base = {
        "file_kind": "csv",
        "columns": ["Date", "ISIN", "Type", "Qty", "Price"],
        "fields": ["date", "isin", "type", "quantity", "price"],
        "kind": "shares_etf",
        "date_order": "dmy",
        "type_source": "column",
        "words": {"BUY": "buy"},
    }
    for unsafe_heading in (
        "Account ABCDE1234F",
        "PAN_ABCDE1234F",
        "ABCDE 1234 F",
        "ABCDE-1234-F",
        "user@example.com",
        "Client 12345678",
        "=CMD()",
        "=ABCDE1234F",
        "Folio ••••9988",
        "Account ******AB12",
    ):
        bad = {**base, "columns": ["Date", unsafe_heading, "Type", "Qty", "Price"]}
        with pytest.raises(ContributionUnsafeError):
            extract_safe_contribution_spec(bad)

    # Also verify schema.py rejects glued/spaced/dashed PANs in recipe metadata.
    for pan_variant in ("PAN_ABCDE1234F", "idABCDE1234F", "ABCDE 1234 F", "ABCDE-1234-F"):
        bad_toml = (
            'schema_version = 1\n'
            'id = "pan_test_csv"\n'
            'name = "Pan Test"\n'
            'broker = "Test"\n'
            'report_name = "Test"\n'
            'status = "community"\n'
            'file_kind = "csv"\n'
            'kind = "shares_etf"\n'
            f'download_hint = "Export {pan_variant}"\n'
            'columns = ["Date", "ISIN", "Type", "Qty", "Price"]\n'
            'fields = ["date", "isin", "type", "quantity", "price"]\n'
            'type_source = "column"\n'
            '[words]\nBUY = "buy"\n'
        )
        with pytest.raises(RecipeValidationError):
            parse_recipe_toml(bad_toml, source="user")

    for unsafe_word in ("BUY1234", "=SUM(A1)", "ABCDE1234F", "user@example.com"):
        bad = {**base, "words": {unsafe_word: "buy"}}
        with pytest.raises(ContributionUnsafeError):
            extract_safe_contribution_spec(bad)


def test_contribute_never_copies_a_name_from_the_rows() -> None:
    base = {
        "file_kind": "csv",
        "columns": ["Date", "ISIN", "Action", "Qty", "Price", "Order Status"],
        "fields": ["date", "isin", "type", "quantity", "price", "ignore"],
        "kind": "shares_etf",
        "date_order": "dmy",
        "type_source": "column",
    }
    words = {"Bought": "buy", "Kharidi": "buy", "Sold": "sell", "Transfer to Kiran Madeup": "leave_out"}
    status = {"Order Status": {"Executed": "use", "Cancelled": "leave_out", "Kiran": "leave_out"}}
    spec = extract_safe_contribution_spec({**base, "words": words, "status_words": status})
    made = generate_contribution(spec, broker="Example Broking", report_name="Trades")
    for text in (made.recipe_toml, made.sample_preview_text):
        assert "Kiran" not in text and "Transfer to" not in text
        assert "Bought" in text and "Cancelled" in text
    # A gift of shares is a usual broker word, so the recipe keeps it.
    gift = extract_safe_contribution_spec({**base, "words": {**words, "Gift Transfer Out": "leave_out"}})
    assert "Gift Transfer Out" in gift.words
    with pytest.raises(ContributionUnsafeError):
        extract_safe_contribution_spec({**base, "words": {"Bought for Kiran Madeup": "buy"}})
    with pytest.raises(ContributionUnsafeError):
        extract_safe_contribution_spec(
            {**base, "words": words, "status_words": {"Order Status": {"Kiran": "use"}}}
        )


def test_contribute_refusals_sample_mode_reversed_symlink_hash_and_missing_raw_fallback(
    tmp_path: Path,
) -> None:
    cfg, conn = _setup(tmp_path / "refusals")
    try:
        source_csv = (
            b"Trade Date,Stock Name,ISIN,Side,Qty,Price\n"
            b"15-04-2025,Sample Alpha Motors Ltd,INE000A01018,BUY,10,1250.50\n"
        )
        mapping = {
            "file_kind": "csv",
            "columns": ["Trade Date", "Stock Name", "ISIN", "Side", "Qty", "Price"],
            "fields": ["date", "name", "isin", "type", "quantity", "price"],
            "kind": "shares_etf",
            "account_name": "Test Broker",
            "date_order": "dmy",
            "type_source": "column",
            "words": {"BUY": "buy"},
        }
        prev = preview_import(conn, source_csv, "t.csv", mapping=mapping)
        res = commit_import(
            conn,
            cfg,
            prev,
            source_csv,
            pan_confirmations={prev.accounts[0].account_key: SAMPLE_PAN},
        )
        raw_path = cfg.imports_dir / prev.file_sha256

        # 1. Sample mode refused in core function.
        sample_cfg = replace(cfg, sample_mode=True)
        with pytest.raises(IngestionError, match="sample data mode"):
            build_contribution_for_import(
                conn, sample_cfg, res.import_file_id, broker="Test", report_name="Trades"
            )

        # 2. Hash mismatch refused.
        orig_bytes = raw_path.read_bytes()
        raw_path.write_bytes(orig_bytes + b"\n")
        with pytest.raises(IngestionError, match="hash differs"):
            build_contribution_for_import(
                conn, cfg, res.import_file_id, broker="Test", report_name="Trades"
            )

        # 3. Symlink refused.
        other_file = tmp_path / "other.csv"
        other_file.write_bytes(orig_bytes)
        raw_path.unlink()
        raw_path.symlink_to(other_file)
        with pytest.raises(IngestionError, match="symbolic link"):
            build_contribution_for_import(
                conn, cfg, res.import_file_id, broker="Test", report_name="Trades"
            )

        # 4. Missing raw file falls back cleanly to stored mapping!
        raw_path.unlink()
        fallback = build_contribution_for_import(
            conn, cfg, res.import_file_id, broker="Test", report_name="Trades"
        )
        assert fallback.recipe_id == "test_trades"
        assert "Sample Alpha Motors Ltd" in fallback.sample_preview_text

        # 5. Reversed / non-committed import refused.
        reverse_import(conn, res.import_file_id)
        with pytest.raises(IngestionError, match="Only committed imports"):
            build_contribution_for_import(
                conn, cfg, res.import_file_id, broker="Test", report_name="Trades"
            )
    finally:
        conn.close()


def test_contribute_no_isin_format_and_mdy_timestamps_and_redacted_http_400(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path / "noisin")
    try:
        # 1. Valid no-ISIN format (name + ticker only) with MDY timestamp!
        mdy_csv = (
            b"Exec Time,Stock Name,Ticker,Side,Qty,Price\n"
            b"04/15/2025 10:30:00,Sample Alpha Motors Ltd,SAMPLEALPHA,BUY,10,1250.50\n"
        )
        no_isin_mapping = {
            "file_kind": "csv",
            "columns": ["Exec Time", "Stock Name", "Ticker", "Side", "Qty", "Price"],
            "fields": ["date", "name", "ticker", "type", "quantity", "price"],
            "kind": "shares_etf",
            "account_name": "MDY Broker",
            "date_order": "mdy",
            "type_source": "column",
            "words": {"BUY": "buy"},
            "instruments": {
                "ticker:samplealpha": {
                    "isin": "INE000A01018",
                    "name": "Sample Alpha Motors Ltd",
                    "kind": "equity",
                }
            },
        }
        prev = preview_import(conn, mdy_csv, "mdy.csv", mapping=no_isin_mapping)
        res = commit_import(
            conn,
            cfg,
            prev,
            mdy_csv,
            pan_confirmations={prev.accounts[0].account_key: SAMPLE_PAN},
        )
        generated = build_contribution_for_import(
            conn, cfg, res.import_file_id, broker="MdyBroker", report_name="Executions"
        )
        assert 'date_order = "mdy"' in generated.recipe_toml
        # Sample date uses MDY timestamp (04/15/2025 10:30:00), not DMY!
        assert "04/15/2025 10:30:00" in generated.sample_preview_text
        assert "15/04/2025" not in generated.sample_preview_text

        # 2. HTTP 400 on PAN-like formula broker input must NEVER echo the raw PAN!
        sess = create_session(conn, scope="full")
        client = TestClient(
            create_app(cfg),
            base_url="https://localhost",
            headers={"Origin": "https://localhost"},
        )
        client.cookies.set(session_cookie_name(cfg), sess.session_id)
        resp = client.post(
            f"/api/imports/{res.import_file_id}/contribute-recipe",
            json={"broker": f"={SAMPLE_PAN}", "report_name": "Trades"},
        )
        assert resp.status_code == 400
        assert SAMPLE_PAN not in resp.text
    finally:
        conn.close()


def test_contribute_no_isin_direct_spec_self_verification() -> None:
    spec = extract_safe_contribution_spec(
        {
            "file_kind": "csv",
            "columns": ["Date", "Symbol", "Type", "Qty", "Price"],
            "fields": ["date", "ticker", "type", "quantity", "price"],
            "kind": "shares_etf",
            "date_order": "dmy",
            "type_source": "column",
            "words": {"BUY": "buy", "SELL": "sell"},
        }
    )
    generated = generate_contribution(spec, broker="TickerOnly", report_name="Trades")
    assert "SAMPLEALPHA" in generated.sample_preview_text

