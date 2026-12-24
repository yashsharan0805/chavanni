"""Core tests for broker recipes: dispatch priority, XLSX, ambiguity, isolation, security & export (issue #211)."""

from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

import openpyxl
import pytest
from fastapi.testclient import TestClient

from chavanni.core.config import Config
from chavanni.core.db.connect import SCHEMA_VERSION, connect_rw
from chavanni.core.db.migrate import migrate
from chavanni.core.ingest.file_guidance import UnknownFileError
from chavanni.core.ingest.models import IngestionError, RecipeAmbiguousError
from chavanni.core.ingest.parsers.mapped import MappingQuestionsError
from chavanni.core.ingest.pipeline.commit import commit_import
from chavanni.core.ingest.pipeline.preview import preview_import
from chavanni.core.ingest.pipeline.reread import commit_reread_import, reread_import_preview
from chavanni.core.ingest.pipeline.undo import reverse_import
from chavanni.core.ingest.recipes import (
    RecipeValidationError,
    delete_user_recipe,
    install_user_recipe,
    parse_recipe_toml,
    set_recipe_enabled,
)
from chavanni.core.ledger_export import (
    commit_ledger_export,
    export_ledger_archive,
    parse_ledger_export,
)
from chavanni.web.app import create_app
from chavanni.web.auth import create_session, session_cookie_name

SAMPLE_PAN = "ABCDE1234F"

GROWW_SAMPLE_CSV = (
    b"Stock name,Symbol,ISIN,Type,Quantity,Value,Exchange,Exchange Order Id,Execution date and time,Order status\n"
    b"Sample Alpha Motors Ltd,SAMPLEALPHA,INE000A01018,BUY,10,12505.00,NSE,GRW-1,15-04-2025 10:15:00,Executed\n"
)

CUSTOM_CSV = (
    b"Trade Dt,Scrip,ISIN Code,Action,Qty,Rate\n"
    b"15-04-2025,Sample Alpha Motors Ltd,INE000A01018,BUY,10,250.00\n"
)


def _custom_toml(
    recipe_id: str = "acme_equity_csv",
    *,
    name: str = "Acme — Equity CSV",
    status: str = "confirmed",
    extra: str = "",
) -> bytes:
    return (
        f'schema_version = 1\n'
        f'id = "{recipe_id}"\n'
        f'name = "{name}"\n'
        f'broker = "Acme"\n'
        f'report_name = "Equity CSV"\n'
        f'status = "{status}"\n'
        f'file_kind = "csv"\n'
        f'kind = "shares_etf"\n'
        f'columns = ["Trade Dt", "Scrip", "ISIN Code", "Action", "Qty", "Rate"]\n'
        f'fields = ["date", "name", "isin", "type", "quantity", "price"]\n'
        f'date_order = "dmy"\n'
        f'type_source = "column"\n'
        f'amount_basis = "before_charges"\n'
        f'charges_are_credits = false\n'
        f'{extra}\n'
        f'[words]\n'
        f'BUY = "buy"\n'
        f'SELL = "sell"\n'
    ).encode()


def _make_xlsx(sheets: list[tuple[str, list[list[object]], bool]]) -> bytes:
    wb = openpyxl.Workbook()
    first = True
    for title, rows, hidden in sheets:
        ws = wb.active if first else wb.create_sheet(title=title)
        assert ws is not None
        if first:
            ws.title = title
            first = False
        if hidden:
            ws.sheet_state = "hidden"
        for row in rows:
            ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    wb.close()
    return buf.getvalue()


def _setup(tmp_path: Path):
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "cfg")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    conn = connect_rw(cfg.db_path)
    return cfg, conn


def _client(cfg: Config, conn) -> TestClient:
    sess = create_session(conn, scope="full")
    client = TestClient(
        create_app(cfg),
        base_url="https://localhost",
        headers={"Origin": "https://localhost"},
    )
    client.cookies.set(session_cookie_name(cfg), sess.session_id)
    return client


def test_priority_saved_mapping_beats_recipe_and_exact_heading_matching(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        # 1. Bundled Groww recipe matches exact headings automatically.
        prev = preview_import(conn, GROWW_SAMPLE_CSV, "groww.csv")
        assert prev.recipe is not None
        assert prev.recipe.id == "groww_stocks_order_history"

        # 2. Renamed, reordered, or extra column must NOT match the recipe.
        renamed = GROWW_SAMPLE_CSV.replace(b"Stock name,", b"stock name,")
        with pytest.raises(UnknownFileError):
            preview_import(conn, renamed, "groww_renamed.csv")

        extra_col = GROWW_SAMPLE_CSV.replace(
            b"Order status\n", b"Order status,Extra\n"
        ).replace(b"Executed\n", b"Executed,X\n")
        with pytest.raises(UnknownFileError):
            preview_import(conn, extra_col, "groww_extra.csv")

        # 3. Owner's saved mapping takes priority over bundled recipe.
        manual_mapping = {
            "file_kind": "csv",
            "columns": [
                "Stock name",
                "Symbol",
                "ISIN",
                "Type",
                "Quantity",
                "Value",
                "Exchange",
                "Exchange Order Id",
                "Execution date and time",
                "Order status",
            ],
            "fields": [
                "name",
                "ticker",
                "isin",
                "type",
                "quantity",
                "amount",
                "ignore",
                "transaction_id",
                "date",
                "ignore",
            ],
            "kind": "shares_etf",
            "account_name": "My Custom Groww",
            "date_order": "dmy",
            "type_source": "column",
            "words": {"BUY": "buy"},
            "status_words": {"Order status": {"Executed": "use"}},
        }
        prev_manual = preview_import(conn, GROWW_SAMPLE_CSV, "groww_m.csv", mapping=manual_mapping)
        assert prev_manual.recipe is None
        commit_import(
            conn,
            cfg,
            prev_manual,
            GROWW_SAMPLE_CSV,
            pan_confirmations={prev_manual.accounts[0].account_key: SAMPLE_PAN},
        )
        # Subsequent auto-preview uses saved mapping, NOT bundled recipe.
        prev_after = preview_import(
            conn,
            GROWW_SAMPLE_CSV.replace(b"GRW-1", b"GRW-2"),
            "groww_next.csv",
        )
        assert prev_after.used_saved_mapping is True
        assert prev_after.recipe is None
        assert prev_after.accounts[0].external_id == "My Custom Groww"
    finally:
        conn.close()


def test_duplicate_raw_headings_exact_signature_distinction(tmp_path: Path) -> None:
    _cfg, conn = _setup(tmp_path)
    try:
        dup_toml = (
            b'schema_version = 1\n'
            b'id = "dup_price_csv"\n'
            b'name = "Dup Price CSV"\n'
            b'broker = "DupBroker"\n'
            b'report_name = "Dup Price"\n'
            b'status = "community"\n'
            b'file_kind = "csv"\n'
            b'kind = "shares_etf"\n'
            b'columns = ["Date", "ISIN", "Type", "Qty", "Price", "Price"]\n'
            b'fields = ["date", "isin", "type", "quantity", "price", "ignore"]\n'
            b'date_order = "dmy"\n'
            b'type_source = "column"\n'
            b'[words]\n'
            b'BUY = "buy"\n'
        )
        install_user_recipe(conn, dup_toml)

        # File with exact duplicate "Price,Price" matches!
        exact_csv = (
            b"Date,ISIN,Type,Qty,Price,Price\n"
            b"15-04-2025,INE000A01018,BUY,5,100.00,99.00\n"
        )
        prev = preview_import(conn, exact_csv, "exact.csv")
        assert prev.recipe is not None
        assert prev.recipe.id == "dup_price_csv"
        assert prev.recipe.status == "unverified"

        # File with "Price,Price (2)" must NOT match the "Price,Price" recipe!
        renamed_csv = (
            b"Date,ISIN,Type,Qty,Price,Price (2)\n"
            b"15-04-2025,INE000A01018,BUY,5,100.00,99.00\n"
        )
        with pytest.raises(UnknownFileError):
            preview_import(conn, renamed_csv, "renamed.csv")
    finally:
        conn.close()


def test_multisheet_xlsx_saved_mapping_priority_and_recipe_dispatch(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        xlsx_toml = (
            b'schema_version = 1\n'
            b'id = "acme_xlsx_trades"\n'
            b'name = "Acme - XLSX Trades"\n'
            b'broker = "Acme"\n'
            b'report_name = "XLSX Trades"\n'
            b'status = "community"\n'
            b'file_kind = "xlsx"\n'
            b'sheet = "Trades"\n'
            b'kind = "shares_etf"\n'
            b'columns = ["Trade Dt", "Scrip", "ISIN Code", "Action", "Qty", "Rate"]\n'
            b'fields = ["date", "name", "isin", "type", "quantity", "price"]\n'
            b'date_order = "dmy"\n'
            b'type_source = "column"\n'
            b'[words]\n'
            b'BUY = "buy"\n'
        )
        install_user_recipe(conn, xlsx_toml)

        workbook = _make_xlsx(
            [
                ("Summary", [["Note", "Val"], ["Total", 1]], False),
                (
                    "Trades",
                    [
                        ["Trade Dt", "Scrip", "ISIN Code", "Action", "Qty", "Rate"],
                        ["15-04-2025", "Sample Alpha Motors Ltd", "INE000A01018", "BUY", 10, 250.0],
                    ],
                    False,
                ),
            ]
        )
        prev = preview_import(conn, workbook, "acme_trades.xlsx")
        assert prev.recipe is not None
        assert prev.recipe.id == "acme_xlsx_trades"

        # Hidden sheet must NOT auto-dispatch!
        hidden_wb = _make_xlsx(
            [
                ("Summary", [["Note", "Val"], ["Total", 1]], False),
                (
                    "Trades",
                    [
                        ["Trade Dt", "Scrip", "ISIN Code", "Action", "Qty", "Rate"],
                        ["15-04-2025", "Sample Alpha Motors Ltd", "INE000A01018", "BUY", 10, 250.0],
                    ],
                    True,
                ),
            ]
        )
        with pytest.raises(UnknownFileError):
            preview_import(conn, hidden_wb, "acme_hidden.xlsx")

        # Now save an owner's Excel mapping on "Trades": saved mapping must beat xlsx recipe!
        manual_mapping = {
            "file_kind": "excel",
            "sheet": "Trades",
            "columns": ["Trade Dt", "Scrip", "ISIN Code", "Action", "Qty", "Rate"],
            "fields": ["date", "name", "isin", "type", "quantity", "price"],
            "kind": "shares_etf",
            "account_name": "Owner Excel Account",
            "date_order": "dmy",
            "type_source": "column",
            "words": {"BUY": "buy"},
        }
        prev_m = preview_import(conn, workbook, "acme_m.xlsx", mapping=manual_mapping)
        commit_import(
            conn,
            cfg,
            prev_m,
            workbook,
            pan_confirmations={prev_m.accounts[0].account_key: SAMPLE_PAN},
        )
        prev_after = preview_import(conn, workbook, "acme_again.xlsx")
        assert prev_after.used_saved_mapping is True
        assert prev_after.recipe is None
        assert prev_after.accounts[0].external_id == "Owner Excel Account"
    finally:
        conn.close()


def test_ambiguity_explicit_selection_and_toggle(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        install_user_recipe(conn, _custom_toml("acme_one", name="Acme One"))
        install_user_recipe(conn, _custom_toml("acme_two", name="Acme Two"))

        with pytest.raises(RecipeAmbiguousError) as exc_info:
            preview_import(conn, CUSTOM_CSV, "acme.csv")
        assert {c.id for c in exc_info.value.candidates} == {"acme_one", "acme_two"}

        # Explicit recipe_id resolves ambiguity cleanly.
        prev = preview_import(conn, CUSTOM_CSV, "acme.csv", recipe_id="acme_two")
        assert prev.recipe is not None
        assert prev.recipe.id == "acme_two"

        # Disabling one recipe leaves the other unambiguous.
        set_recipe_enabled(conn, "acme_one", False)
        prev_auto = preview_import(conn, CUSTOM_CSV, "acme.csv")
        assert prev_auto.recipe is not None
        assert prev_auto.recipe.id == "acme_two"

        # Explicit request for disabled recipe is refused.
        with pytest.raises(IngestionError, match="disabled"):
            preview_import(conn, CUSTOM_CSV, "acme.csv", recipe_id="acme_one")

        # HTTP 400 returns recipe_ambiguous with recipes list when both enabled.
        set_recipe_enabled(conn, "acme_one", True)
        client = _client(cfg, conn)
        resp = client.post(
            "/api/imports/preview",
            files={"file": ("acme.csv", CUSTOM_CSV, "text/csv")},
        )
        assert resp.status_code == 400
        detail = resp.json()["detail"]
        assert detail["code"] == "recipe_ambiguous"
        assert {r["id"] for r in detail["recipes"]} == {"acme_one", "acme_two"}
    finally:
        conn.close()


def test_commit_reread_and_undo_isolation_zero_column_mappings(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        install_user_recipe(conn, _custom_toml("acme_iso", name="Acme Isolated"))
        prev = preview_import(conn, CUSTOM_CSV, "acme.csv")
        assert prev.recipe is not None and prev.recipe.id == "acme_iso"

        res = commit_import(
            conn,
            cfg,
            prev,
            CUSTOM_CSV,
            pan_confirmations={prev.accounts[0].account_key: SAMPLE_PAN},
        )
        assert res.inserted_events == 1
        assert conn.execute("SELECT COUNT(*) FROM column_mappings").fetchone()[0] == 0

        # Remove the user recipe completely — re-read and undo must STILL work deterministically
        # and must NEVER create any row in column_mappings!
        delete_user_recipe(conn, "acme_iso")

        rr_prev, _rr_raw, rr_ctx = reread_import_preview(conn, cfg, res.import_file_id)
        assert rr_prev.column_mapping is not None
        assert rr_prev.column_mapping.get("used_recipe") is True
        commit_reread_import(
            conn,
            cfg,
            rr_prev,
            _rr_raw,
            rr_ctx,
            pan_confirmations={rr_prev.accounts[0].account_key: SAMPLE_PAN},
        )
        assert conn.execute("SELECT COUNT(*) FROM column_mappings").fetchone()[0] == 0

        undo_res = reverse_import(conn, res.import_file_id)
        assert undo_res.reversed_events == 1
        assert conn.execute("SELECT COUNT(*) FROM column_mappings").fetchone()[0] == 0
    finally:
        conn.close()


def test_recipe_missing_answers_returns_matched_recipe_and_mapping(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        # Groww CSV row with blank ISIN -> needs instrument resolution!
        no_isin_csv = (
            b"Stock name,Symbol,ISIN,Type,Quantity,Value,Exchange,Exchange Order Id,Execution date and time,Order status\n"
            b"Unknown Corp Ltd,UNKCORP,,BUY,5,5000.00,NSE,GRW-99,15-04-2025 10:15:00,Executed\n"
        )
        with pytest.raises(MappingQuestionsError) as exc_info:
            preview_import(conn, no_isin_csv, "groww_no_isin.csv")
        assert exc_info.value.from_recipe is not None
        assert exc_info.value.from_recipe.id == "groww_stocks_order_history"
        assert exc_info.value.recipe_mapping is not None

        client = _client(cfg, conn)
        resp = client.post(
            "/api/imports/preview",
            files={"file": ("groww_no_isin.csv", no_isin_csv, "text/csv")},
        )
        assert resp.status_code == 400
        detail = resp.json()["detail"]
        assert detail["code"] == "unknown_file"
        assert detail["matched_recipe"]["id"] == "groww_stocks_order_history"
        assert detail["recipe_mapping"] is not None
        assert "Matched Groww" in detail["message"]

        # Row-level parse error (empty missing, non-empty errors) must surface in mapping_errors!
        bad_row_csv = (
            b"Stock name,Symbol,ISIN,Type,Quantity,Value,Exchange,Exchange Order Id,Execution date and time,Order status\n"
            b"Sample Alpha Motors Ltd,SAMPLEALPHA,INE000A01018,BUY,NOT_A_NUM,5000.00,NSE,GRW-ERR,15-04-2025 10:15:00,Executed\n"
        )
        err_resp = client.post(
            "/api/imports/preview",
            files={"file": ("groww_bad_qty.csv", bad_row_csv, "text/csv")},
        )
        assert err_resp.status_code == 400
        err_detail = err_resp.json()["detail"]
        assert err_detail["matched_recipe"]["id"] == "groww_stocks_order_history"
        assert err_detail["mapping_missing"] == []
        assert len(err_detail["mapping_errors"]) >= 1
        assert "isn't a number" in err_detail["mapping_errors"][0]
    finally:
        conn.close()


def test_recipe_validation_and_settings_api_security(tmp_path: Path) -> None:
    cfg, conn = _setup(tmp_path)
    try:
        # Reject unknown keys (account_name, instruments, script), PAN in metadata, closed status -> use, restricted word -> buy.
        for bad_extra in (
            'account_name = "Leak"',
            'instruments = {}',
            'script = "evil()"',
            'download_hint = "PAN ABCDE1234F"',
            '[words]\nBonus = "buy"',
            '[status_words."Trade Dt"]\nCancelled = "use"',
        ):
            with pytest.raises(RecipeValidationError):
                parse_recipe_toml(_custom_toml("bad_recipe", extra=bad_extra), source="user")

        # User-loaded recipe ALWAYS forced to status="unverified" even if TOML says "confirmed".
        client = _client(cfg, conn)
        up = client.post(
            "/api/settings/recipes",
            files={"file": ("acme.toml", _custom_toml("acme_sec", status="confirmed"), "text/plain")},
        )
        assert up.status_code == 200
        assert up.json()["status"] == "unverified"
        assert up.json()["source"] == "user"

        # Duplicate user ID -> 409.
        dup = client.post(
            "/api/settings/recipes",
            files={"file": ("acme.toml", _custom_toml("acme_sec"), "text/plain")},
        )
        assert dup.status_code == 409

        # Bundled-ID shadow -> 400.
        shadow = client.post(
            "/api/settings/recipes",
            files={"file": ("groww.toml", _custom_toml("groww_stocks_order_history"), "text/plain")},
        )
        assert shadow.status_code == 400

        # Deleting a bundled recipe -> 400.
        del_b = client.delete("/api/settings/recipes/groww_stocks_order_history")
        assert del_b.status_code == 400

        # Toggle disable/enable + delete user recipe.
        patch = client.patch("/api/settings/recipes/acme_sec", json={"enabled": False})
        assert patch.status_code == 200
        assert patch.json()["enabled"] is False

        del_u = client.delete("/api/settings/recipes/acme_sec")
        assert del_u.status_code == 200
        assert del_u.json() == {"deleted": True, "id": "acme_sec"}
    finally:
        conn.close()


def test_ledger_archive_roundtrip_and_v2_backward_compat(tmp_path: Path) -> None:
    cfg1, conn1 = _setup(tmp_path / "src")
    cfg2, conn2 = _setup(tmp_path / "dst")
    cfg3, conn3 = _setup(tmp_path / "v2dst")
    try:
        install_user_recipe(conn1, _custom_toml("acme_arch", name="Acme Archive"))
        set_recipe_enabled(conn1, "groww_stocks_order_history", False)

        archive_bytes = export_ledger_archive(conn1)
        parsed = parse_ledger_export(archive_bytes)
        assert len(parsed.tables["broker_recipes"]) == 1
        assert parsed.tables["broker_recipes"][0]["id"] == "acme_arch"

        prev = preview_import(conn2, archive_bytes, "export.zip")
        commit_ledger_export(conn2, prev, parsed)
        assert conn2.execute("SELECT id FROM broker_recipes").fetchall()[0]["id"] == "acme_arch"
        # Disabled recipe setting survived round-trip.
        raw_disabled = conn2.execute(
            "SELECT value FROM app_settings WHERE key = 'disabled_broker_recipes'"
        ).fetchone()["value"]
        assert json.loads(raw_disabled) == ["groww_stocks_order_history"]

        # Simulate a schema v2 archive without broker_recipes.csv -> must import cleanly!
        buf = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(archive_bytes), "r") as zin, zipfile.ZipFile(
            buf, "w", compression=zipfile.ZIP_DEFLATED
        ) as zout:
            for item in zin.infolist():
                if item.filename == "broker_recipes.csv":
                    continue
                data = zin.read(item.filename)
                if item.filename == "manifest.csv":
                    data = data.replace(f",{SCHEMA_VERSION},".encode(), b",2,")
                zout.writestr(item.filename, data)
        v2_bytes = buf.getvalue()
        parsed_v2 = parse_ledger_export(v2_bytes)
        assert parsed_v2.tables["broker_recipes"] == []
        prev_v2 = preview_import(conn3, v2_bytes, "export_v2.zip")
        commit_ledger_export(conn3, prev_v2, parsed_v2)
        assert conn3.execute("SELECT COUNT(*) FROM broker_recipes").fetchone()[0] == 0
    finally:
        conn1.close()
        conn2.close()
        conn3.close()


def test_recipe_status_words_count_in_a_column_with_any_heading(tmp_path: Path) -> None:
    """Nothing in "Remarks" or "Void" looks like an order status; the recipe says that it is one."""
    toml = (
        _custom_toml("acme_remarks", extra='default_account = "Acme"')
        .replace(b'"Qty", "Rate"]', b'"Qty", "Rate", "Remarks"]')
        .replace(b'"quantity", "price"]', b'"quantity", "price", "ignore"]')
        + b'\n[status_words."Remarks"]\nSettled = "use"\nVoid = "leave_out"\n'
    )
    heading = b"Trade Dt,Scrip,ISIN Code,Action,Qty,Rate,Remarks\n"
    rows = (
        b"15-04-2025,Sample Alpha Motors Ltd,INE000A01018,BUY,10,250.00,Settled\n"
        b"16-04-2025,Sample Alpha Motors Ltd,INE000A01018,BUY,500,250.00,Void\n"
    )
    cfg, conn = _setup(tmp_path)
    try:
        install_user_recipe(conn, toml)
        preview = preview_import(conn, heading + rows, "acme.csv")
        assert [d.event.quantity for d in preview.diff_events] == [10]
        # A word that the recipe doesn't list is a question, not a trade.
        with pytest.raises(MappingQuestionsError) as asked:
            preview_import(
                conn,
                heading + rows + b"17-04-2025,Sample Alpha Motors Ltd,INE000A01018,BUY,7,250.00,Aborted\n",
                "acme2.csv",
            )
        assert any("Aborted" in text for text in asked.value.missing)
    finally:
        conn.close()
