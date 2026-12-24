"""Upgrade legacy fork schemas using only synthetic accounts and credentials."""

from __future__ import annotations

import shutil
import sqlite3
from contextlib import closing
from decimal import Decimal
from pathlib import Path

import pytest

from chavanni.core import ledger_export
from chavanni.core.config import Config
from chavanni.core.db import connect
from chavanni.core.db import migrate as migrate_mod
from chavanni.core.db.connect import SCHEMA_VERSION, connect_rw
from chavanni.core.db.migrate import MIGRATIONS_DIR, MigrationError, migrate

from .test_bank_accounts import fd_summary, save
from .test_manual_account_ownership import (
    _FD_HEADER,
    ORIGIN,
    PAN,
    _fd_row,
    chavanni,
    client_for,
)

FD_ASSIGNMENTS = "009_fixed_deposit_assignments.sql"
UPSTREAM_SIGNIN = "002_start_signin_and_passkey_rp_id.sql"
TIMESTAMP = "2026-04-10T00:00:00Z"


def _create_v2(path: Path, migration: str) -> None:
    with closing(sqlite3.connect(path)) as conn:
        # The fork's original 002 assignment SQL ships verbatim as 009.
        for name in ("001_initial.sql", migration):
            conn.executescript((MIGRATIONS_DIR / name).read_text(encoding="utf-8"))
        conn.execute("PRAGMA user_version = 2")


def _bank_history(conn: sqlite3.Connection) -> dict[str, list[tuple]]:
    tables = ("pans", "accounts", "instruments", "import_files", "ledger_events", "user_actions")
    return {
        table: [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY rowid")]
        for table in tables
    }


@pytest.mark.parametrize("old_version", [2, 8])
def test_upgrade_fork_keeps_bank_balances_history_and_passkey(tmp_path, monkeypatch, old_version):
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "cfg")
    cfg.ensure_dirs()
    if old_version == 2:
        _create_v2(cfg.db_path, FD_ASSIGNMENTS)
    else:
        with closing(sqlite3.connect(cfg.db_path)) as conn:
            for migration in sorted(MIGRATIONS_DIR.glob("00[1-7]_*.sql")):
                conn.executescript(migration.read_text(encoding="utf-8"))
            conn.executescript((MIGRATIONS_DIR / FD_ASSIGNMENTS).read_text(encoding="utf-8"))
            conn.execute("PRAGMA user_version = 8")
    with monkeypatch.context() as legacy:
        legacy.setattr(connect, "SCHEMA_VERSION", old_version)
        legacy.setattr(ledger_export, "SCHEMA_VERSION", old_version)
        if old_version == 2:
            legacy.setattr(ledger_export, "_TABLES", {
                table: spec for table, spec in ledger_export._TABLES.items() if table != "broker_recipes"
            })
        with closing(connect_rw(cfg.db_path)) as conn, client_for(cfg, conn) as client:
            initial = chavanni(_fd_row("CONTRIBUTION", "2026-04-10", "10000"), header=_FD_HEADER)
            second = chavanni(
                _fd_row("CONTRIBUTION", "2026-05-10", "20000"),
                _fd_row("INTEREST", "2026-06-10", "200"),
                header=_FD_HEADER,
            )
            save(conn, cfg, initial, "first.csv")
            _, imported = save(conn, cfg, second, "second.csv")
            rows = conn.execute(
                "SELECT id, account_id, instrument_id FROM ledger_events ORDER BY id"
            ).fetchall()
            first = rows[0]
            split = client.post(
                f"/api/fixed-deposits/{first['instrument_id']}/split",
                headers=ORIGIN,
                json={
                    "account_id": first["account_id"],
                    "name": "Second term deposit",
                    "reference": "FD-SECOND",
                    "event_ids": [
                        row[0] for row in conn.execute(
                            "SELECT id FROM ledger_events WHERE import_file_id = ? ORDER BY id",
                            (imported.import_file_id,),
                        )
                    ],
                    "reviewed_event_ids": [row["id"] for row in rows],
                },
            )
            assert split.status_code == 200, split.text
            save(conn, cfg, fd_summary("2026-04-30", "10125.12"), "summary.csv")
            savings = (
                "account,pan,name,kind,event_type,trade_date,amount\n"
                f"Test Bank,{PAN},Synthetic Savings,savings_account,CONTRIBUTION,2026-04-01,1000.00\n"
                f"Test Bank,{PAN},Synthetic Savings,savings_account,INTEREST,2026-04-07,1.25\n"
                f"Test Bank,{PAN},Synthetic Savings,savings_account,WITHDRAWAL,2026-04-07,15.07\n"
            ).encode()
            save(conn, cfg, savings, "savings.csv")
            conn.execute(
                "INSERT INTO webauthn_credentials (credential_id, public_key, created_at) VALUES (?, ?, ?)",
                (b"synthetic-id", b"synthetic-key", TIMESTAMP),
            )
            # The sequence can exceed the last remaining action after undo.
            conn.execute("UPDATE sqlite_sequence SET seq = 42 WHERE name = 'user_actions'")
            expected_rows = sorted(client.get("/api/bank-accounts").json(), key=lambda row: row["name"])
            assert {row["name"]: Decimal(row["balance"]) for row in expected_rows} == {
                "Term deposit": Decimal("10000"),
                "Second term deposit": Decimal("20200"),
                "Synthetic Summary FD": Decimal("10125.12"),
                "Synthetic Savings": Decimal("986.18"),
            }
            expected_history = _bank_history(conn)
            assert conn.execute("SELECT kind FROM user_actions WHERE kind = 'fd_assign'").fetchone()
            old_archive = ledger_export.export_ledger_archive(conn)

    backups: list[Path] = []
    assert migrate(cfg.db_path, used_backup=backups) == SCHEMA_VERSION
    (backup,) = backups
    with closing(sqlite3.connect(backup)) as original:
        assert original.execute("PRAGMA user_version").fetchone()[0] == old_version
        assert original.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert _bank_history(original) == expected_history

    with closing(connect_rw(cfg.db_path)) as conn, client_for(cfg, conn) as client:
        assert _bank_history(conn) == expected_history
        assert sorted(client.get("/api/bank-accounts").json(), key=lambda row: row["name"]) == expected_rows
        credential = conn.execute("SELECT credential_id, public_key, rp_id FROM webauthn_credentials").fetchone()
        assert tuple(credential) == (b"synthetic-id", b"synthetic-key", None)
        assert conn.execute("SELECT COUNT(*) FROM start_signin_codes").fetchone()[0] == 0
        for table in ("user_plugins", "plugin_state", "plugin_cards"):
            assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
        assert conn.execute("SELECT seq FROM sqlite_sequence WHERE name = 'user_actions'").fetchone()[0] == 42
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert migrate(cfg.db_path, used_backup=backups) == SCHEMA_VERSION
    assert backups == [backup]

    restored_cfg = Config.load(data_dir=tmp_path / "restored-data", config_dir=tmp_path / "restored-cfg")
    migrate(restored_cfg.db_path)
    with closing(connect_rw(restored_cfg.db_path)) as conn, client_for(restored_cfg, conn) as client:
        save(conn, restored_cfg, old_archive, "fork-ledger.zip")
        actual = client.get("/api/bank-accounts").json()
        assert {row["name"]: row["balance"] for row in actual} == {
            row["name"]: row["balance"] for row in expected_rows
        }


def test_upgrade_upstream_v2_keeps_rp_id_and_sign_in_code(tmp_path):
    path = tmp_path / "upstream.db"
    _create_v2(path, UPSTREAM_SIGNIN)
    with closing(sqlite3.connect(path, isolation_level=None)) as conn:
        conn.execute(
            "INSERT INTO webauthn_credentials (credential_id, public_key, created_at, rp_id) VALUES (?, ?, ?, ?)",
            (b"synthetic-id", b"synthetic-key", TIMESTAMP, "example.test"),
        )
        conn.execute(
            "INSERT INTO start_signin_codes (code_hash, instance_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
            ("synthetic-code", "synthetic-instance", TIMESTAMP, TIMESTAMP),
        )
    assert migrate(path) == SCHEMA_VERSION
    with closing(connect_rw(path)) as conn:
        assert conn.execute("SELECT rp_id FROM webauthn_credentials").fetchone()[0] == "example.test"
        assert conn.execute("SELECT code_hash FROM start_signin_codes").fetchone()[0] == "synthetic-code"
        conn.execute(
            "INSERT INTO user_actions (after_commit, kind, content, content_sha, checksum) "
            "VALUES (0, 'fd_assign', '{}', 'test', 'test')"
        )


def test_failed_bridge_rolls_back_sign_in_schema_and_can_resume(tmp_path, monkeypatch):
    path = tmp_path / "fork.db"
    _create_v2(path, FD_ASSIGNMENTS)
    broken = tmp_path / "migrations"
    shutil.copytree(MIGRATIONS_DIR, broken)
    upgrade = broken / FD_ASSIGNMENTS
    upgrade.write_text(upgrade.read_text(encoding="utf-8") + "\nINSERT INTO missing_table VALUES (1);", encoding="utf-8")

    with monkeypatch.context() as patched:
        patched.setattr(migrate_mod, "MIGRATIONS_DIR", broken)
        with pytest.raises(MigrationError, match="still at schema version 8"):
            migrate(path)
    with closing(sqlite3.connect(path)) as conn:
        assert "rp_id" not in {row[1] for row in conn.execute("PRAGMA table_info(webauthn_credentials)")}
        assert conn.execute("SELECT 1 FROM sqlite_schema WHERE name = 'start_signin_codes'").fetchone() is None

    assert migrate(path) == SCHEMA_VERSION
    with closing(connect_rw(path)) as conn:
        assert "rp_id" in {row[1] for row in conn.execute("PRAGMA table_info(webauthn_credentials)")}
        assert conn.execute("SELECT COUNT(*) FROM start_signin_codes").fetchone()[0] == 0
