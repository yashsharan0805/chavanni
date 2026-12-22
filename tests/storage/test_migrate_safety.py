"""Migrations: a checked backup before upgrading, and each migration applied atomically."""

from __future__ import annotations

import logging
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

from chavanni.core.db import migrate as migrate_mod
from chavanni.core.db.connect import SCHEMA_VERSION, connect_rw, write_tx
from chavanni.core.db.migrate import MIGRATIONS_DIR, migrate
from tests.conftest import real_migration_files

BROKEN_MIGRATION = """
-- A migration that does real work and then fails part-way through.
CREATE TABLE half_applied (id INTEGER PRIMARY KEY) STRICT;
INSERT INTO app_settings (key, value, updated_at) VALUES ('half_applied', 'yes', '2026-01-01');
UPDATE app_settings SET value = 'changed' WHERE key = 'mcp_http_enabled';
ALTER TABLE pans ADD COLUMN half_applied TEXT;
CREATE TRIGGER half_applied_trg AFTER INSERT ON pans BEGIN
    INSERT INTO half_applied (id) VALUES (NULL);
END;
INSERT INTO no_such_table_in_this_migration (x) VALUES (1);
"""


def _snapshot(db_path: Path) -> tuple[int, list[str]]:
    conn = sqlite3.connect(str(db_path))
    try:
        version = int(conn.execute("PRAGMA user_version").fetchone()[0])
        return version, list(conn.iterdump())
    finally:
        conn.close()


def _migrations_with(tmp_path: Path, extra: dict[str, str]) -> Path:
    mig_dir = tmp_path / "migrations"
    mig_dir.mkdir()
    for f in MIGRATIONS_DIR.glob("*.sql"):
        shutil.copy(f, mig_dir / f.name)
    for name, body in extra.items():
        (mig_dir / name).write_text(body, encoding="utf-8")
    return mig_dir


def _seed_some_rows(db_path: Path) -> None:
    conn = connect_rw(db_path)
    try:
        with write_tx(conn):
            conn.execute(
                "INSERT INTO pans (pan, label, is_primary, created_at) "
                "VALUES ('ABCDE1234F', 'Test Person', 1, '2026-01-01')"
            )
    finally:
        conn.close()


def _make_current_db(db_path: Path) -> None:
    """A database made by the shipped migrations, at the shipped schema version."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = connect_rw(db_path, check_version=False)
    conn.execute("PRAGMA journal_mode = WAL")
    for _, sql_file in real_migration_files():
        conn.executescript(sql_file.read_text(encoding="utf-8"))
    conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
    conn.execute(
        "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('ABCDE1234F', 'Old', 1, '2026-01-01')"
    )
    conn.close()


def test_failing_migration_leaves_database_unchanged_and_usable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_some_rows(db_path)
    before = _snapshot(db_path)
    assert before[0] == SCHEMA_VERSION

    broken_version = SCHEMA_VERSION + 1
    mig_dir = _migrations_with(tmp_path, {f"{broken_version:03d}_broken.sql": BROKEN_MIGRATION})
    monkeypatch.setattr(migrate_mod, "MIGRATIONS_DIR", mig_dir)

    with pytest.raises(Exception, match="no_such_table_in_this_migration"):
        migrate(db_path)

    # Nothing from the failed migration survived, not even its first statements.
    assert _snapshot(db_path) == before

    # The database is still usable by the current code.
    conn = connect_rw(db_path)
    try:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        with write_tx(conn):
            conn.execute(
                "INSERT INTO pans (pan, label, is_primary, created_at) "
                "VALUES ('PQRST6789K', 'Another', 0, '2026-01-02')"
            )
        assert conn.execute("SELECT count(*) FROM pans").fetchone()[0] == 2
    finally:
        conn.close()


def test_failed_migration_reports_version_and_backup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_some_rows(db_path)
    broken_version = SCHEMA_VERSION + 1
    mig_dir = _migrations_with(tmp_path, {f"{broken_version:03d}_broken.sql": BROKEN_MIGRATION})
    monkeypatch.setattr(migrate_mod, "MIGRATIONS_DIR", mig_dir)

    with pytest.raises(migrate_mod.MigrationError) as excinfo:
        migrate(db_path)
    msg = str(excinfo.value)
    assert f"{broken_version:03d}_broken.sql" in msg
    assert f"schema version {SCHEMA_VERSION}" in msg

    backups = list((db_path.parent / "backups" / "pre-migration").glob("*.db"))
    assert len(backups) == 1
    assert backups[0].name.startswith(f"chavanni-v{SCHEMA_VERSION}-to-v{broken_version}-")
    assert str(backups[0]) in msg


def test_migration_with_transaction_control_is_refused_before_running(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    before = _snapshot(db_path)
    v = SCHEMA_VERSION + 1
    script = (
        "CREATE TABLE early (id INTEGER PRIMARY KEY);\n"
        "COMMIT;\n"
        "CREATE TABLE late (id INTEGER PRIMARY KEY);\n"
    )
    monkeypatch.setattr(migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{v:03d}_tx.sql": script}))

    with pytest.raises(migrate_mod.MigrationError, match="COMMIT"):
        migrate(db_path)
    assert _snapshot(db_path) == before


def test_successful_multi_step_upgrade_applies_each_migration(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    _make_current_db(db_path)
    v2 = SCHEMA_VERSION + 1
    v3 = SCHEMA_VERSION + 2
    step_two = (
        "CREATE TABLE step_two (id INTEGER PRIMARY KEY, note TEXT) STRICT;\n"
        "INSERT INTO step_two (id, note) VALUES (1, 'first');\n"
    )
    step_three = (
        "CREATE TABLE step_three (id INTEGER PRIMARY KEY, note TEXT) STRICT;\n"
        "CREATE TRIGGER step_three_trg AFTER INSERT ON step_three BEGIN\n"
        "    UPDATE step_three SET note = 'seen; ok' WHERE id = NEW.id;\n"
        "END;\n"
        "INSERT INTO step_three (id) VALUES (1);\n"
    )
    monkeypatch.setattr(
        migrate_mod,
        "MIGRATIONS_DIR",
        _migrations_with(
            tmp_path, {f"{v2:03d}_two.sql": step_two, f"{v3:03d}_three.sql": step_three}
        ),
    )
    monkeypatch.setattr(migrate_mod, "SCHEMA_VERSION", v3)

    assert migrate(db_path) == v3
    conn = sqlite3.connect(str(db_path))
    try:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == v3
        assert conn.execute("SELECT note FROM step_two").fetchone()[0] == "first"
        assert conn.execute("SELECT note FROM step_three").fetchone()[0] == "seen; ok"
        assert conn.execute("SELECT label FROM pans").fetchone()[0] == "Old"
    finally:
        conn.close()
    backups = list((db_path.parent / "backups" / "pre-migration").glob("*.db"))
    assert [b.name.split("-")[1:3] for b in backups] == [[f"v{SCHEMA_VERSION}", "to"]]
    assert backups[0].name.startswith(f"chavanni-v{SCHEMA_VERSION}-to-v{v3}-")


def test_pre_migration_backup_is_checked_and_holds_old_state(
    tmp_path: Path, next_migration
) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    _make_current_db(db_path)
    before = _snapshot(db_path)

    assert migrate(db_path) == next_migration.target_version

    backups = list((db_path.parent / "backups" / "pre-migration").glob("*.db"))
    assert len(backups) == 1
    assert backups[0].name.startswith(
        f"chavanni-v{SCHEMA_VERSION}-to-v{next_migration.target_version}-"
    )
    bconn = sqlite3.connect(str(backups[0]))
    try:
        assert bconn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        bconn.close()
    assert _snapshot(backups[0]) == before


def test_custom_backups_dir_is_used(tmp_path: Path, next_migration) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    _make_current_db(db_path)
    migrate(db_path, backups_dir=tmp_path / "elsewhere")
    assert (
        len(
            list(
                (tmp_path / "elsewhere" / "pre-migration").glob(
                    f"chavanni-v{SCHEMA_VERSION}-to-v*.db"
                )
            )
        )
        == 1
    )


def test_no_pre_migration_backup_for_new_or_current_database(tmp_path: Path) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)  # brand-new database
    migrate(db_path)  # already current
    pre = db_path.parent / "backups" / "pre-migration"
    assert not pre.exists() or not any(pre.iterdir())


def test_newer_schema_database_is_refused_by_migrate(tmp_path: Path) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    conn = sqlite3.connect(str(db_path))
    conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 5}")
    conn.close()
    with pytest.raises(migrate_mod.MigrationError, match="newer"):
        migrate(db_path)


def test_shipped_migrations_have_no_transaction_control() -> None:
    for f in sorted(MIGRATIONS_DIR.glob("*.sql")):
        for stmt in migrate_mod.split_statements(f.read_text(encoding="utf-8")):
            migrate_mod.check_statement_allowed(stmt, f.name)


def _pre_migration_files(db_path: Path) -> list[Path]:
    d = db_path.parent / "backups" / "pre-migration"
    return sorted(d.glob("*.db")) if d.exists() else []


def test_repeated_failed_attempts_keep_one_pre_migration_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A service restart loop calls migrate() again and again while a migration keeps failing.
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_some_rows(db_path)
    broken = SCHEMA_VERSION + 1
    mig_dir = _migrations_with(tmp_path, {f"{broken:03d}_broken.sql": BROKEN_MIGRATION})
    monkeypatch.setattr(migrate_mod, "MIGRATIONS_DIR", mig_dir)

    messages = []
    for _ in range(3):
        with pytest.raises(migrate_mod.MigrationError) as excinfo:
            migrate(db_path)
        messages.append(str(excinfo.value))
    backups = _pre_migration_files(db_path)
    assert len(backups) == 1
    assert all(str(backups[0]) in m for m in messages)

    # If the database does change in between, a fresh backup is taken.
    conn = connect_rw(db_path)
    with write_tx(conn):
        conn.execute(
            "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('PQRST6789K', 'New', 0, '2026-01-02')"
        )
    conn.close()
    first = backups[0]
    with pytest.raises(migrate_mod.MigrationError):
        migrate(db_path)
    backups = _pre_migration_files(db_path)
    assert len(backups) == 2
    (newer,) = [b for b in backups if b != first]
    assert any("PQRST6789K" in line for line in _snapshot(newer)[1])

    # Once the migration is fixed it succeeds and the fingerprints are cleaned up; backups stay.
    (mig_dir / f"{broken:03d}_broken.sql").write_text("CREATE TABLE fixed (x TEXT);\n", encoding="utf-8")
    monkeypatch.setattr(migrate_mod, "SCHEMA_VERSION", broken)
    assert migrate(db_path) == broken
    assert len(_pre_migration_files(db_path)) == 2
    assert not list((db_path.parent / "backups" / "pre-migration").glob("*.fingerprint"))


def test_failed_attempts_with_pending_wal_keep_one_backup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    # Leave committed changes only in the WAL when the first attempt starts.
    holder = connect_rw(db_path)
    holder.execute("PRAGMA wal_autocheckpoint = 0")
    with write_tx(holder):
        holder.execute(
            "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('ABCDE1234F', 'W', 1, '2026-01-01')"
        )
    broken = SCHEMA_VERSION + 1
    monkeypatch.setattr(
        migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{broken:03d}_broken.sql": BROKEN_MIGRATION})
    )
    with pytest.raises(migrate_mod.MigrationError):
        migrate(db_path)
    holder.close()
    with pytest.raises(migrate_mod.MigrationError):
        migrate(db_path)
    assert len(_pre_migration_files(db_path)) == 1


REBUILD_PANS = """
-- SQLite's documented table-rebuild procedure on a table other tables reference.
CREATE TABLE pans_new (
    pan TEXT PRIMARY KEY CHECK (length(pan) = 10),
    label TEXT NOT NULL,
    is_primary INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
) STRICT;
INSERT INTO pans_new (pan, label, is_primary, created_at) SELECT pan, label, is_primary, created_at FROM pans;
DROP TABLE pans;
ALTER TABLE pans_new RENAME TO pans;
"""


def _seed_pan_and_account(db_path: Path) -> None:
    conn = connect_rw(db_path)
    with write_tx(conn):
        conn.execute(
            "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('ABCDE1234F', 'Test', 1, '2026-01-01')"
        )
        conn.execute(
            "INSERT INTO accounts (kind, institution, external_id, owner_pan, created_at) "
            "VALUES ('demat', 'Broker', 'X1', 'ABCDE1234F', '2026-01-01')"
        )
    conn.close()


def test_table_rebuild_of_referenced_table_works(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_pan_and_account(db_path)
    v3 = SCHEMA_VERSION + 1
    monkeypatch.setattr(migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{v3:03d}_rebuild.sql": REBUILD_PANS}))
    monkeypatch.setattr(migrate_mod, "SCHEMA_VERSION", v3)

    assert migrate(db_path) == v3

    conn = sqlite3.connect(str(db_path))
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        assert conn.execute("SELECT owner_pan FROM accounts").fetchone()[0] == "ABCDE1234F"
        assert "CHECK (length(pan) = 10)" in conn.execute(
            "SELECT sql FROM sqlite_master WHERE name = 'pans'"
        ).fetchone()[0]
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        # The child table's foreign key still points at the rebuilt table.
        with pytest.raises(sqlite3.IntegrityError, match="FOREIGN KEY"):
            conn.execute(
                "INSERT INTO accounts (kind, institution, external_id, owner_pan, created_at) "
                "VALUES ('demat', 'Broker', 'X2', 'NOPAN0000N', '2026-01-01')"
            )
    finally:
        conn.close()


def test_migration_breaking_foreign_keys_is_rolled_back(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_pan_and_account(db_path)
    before = _snapshot(db_path)
    v3 = SCHEMA_VERSION + 1
    script = "CREATE TABLE extra (x TEXT);\nDELETE FROM pans;\n"
    monkeypatch.setattr(migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{v3:03d}_orphan.sql": script}))

    with pytest.raises(migrate_mod.MigrationError, match="foreign keys") as excinfo:
        migrate(db_path)
    assert "accounts row 1 -> pans" in str(excinfo.value)
    assert _snapshot(db_path) == before


def test_pragma_foreign_keys_in_migration_is_rejected(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    before = _snapshot(db_path)
    v3 = SCHEMA_VERSION + 1
    script = "PRAGMA foreign_keys = OFF;\n" + REBUILD_PANS + "PRAGMA foreign_keys = ON;\n"
    monkeypatch.setattr(migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{v3:03d}_fk.sql": script}))

    with pytest.raises(migrate_mod.MigrationError, match="runner already turns foreign keys off"):
        migrate(db_path)
    assert _snapshot(db_path) == before
    # foreign_key_check itself is fine to use.
    migrate_mod.check_statement_allowed("PRAGMA foreign_key_check;", "x.sql")


def test_unwritable_pre_migration_backup_is_reported(tmp_path: Path, next_migration) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    _make_current_db(db_path)
    before = _snapshot(db_path)
    (db_path.parent / "backups").mkdir()
    (db_path.parent / "backups" / "pre-migration").write_text("not a directory")

    with pytest.raises(migrate_mod.MigrationError, match="Could not write the pre-migration backup"):
        migrate(db_path)
    assert _snapshot(db_path) == before


def test_cli_prints_one_line_for_migration_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from chavanni.cli.main import main as cli_main

    data = tmp_path / "data"
    monkeypatch.setenv("CHAVANNI_DATA_DIR", str(data))
    monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(tmp_path / "cfg"))
    migrate(data / "chavanni.db")
    conn = sqlite3.connect(str(data / "chavanni.db"))
    conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
    conn.close()

    with pytest.raises(SystemExit) as excinfo:
        cli_main(["migrate"])
    assert excinfo.value.code == 1
    err = capsys.readouterr().err.strip()
    assert err.startswith("Error: ") and "newer than this version of Chavanni" in err
    assert "Traceback" not in err and len(err.splitlines()) == 1

    conn = sqlite3.connect(str(data / "chavanni.db"))
    conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
    conn.close()
    broken = SCHEMA_VERSION + 1
    monkeypatch.setattr(
        migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{broken:03d}_broken.sql": BROKEN_MIGRATION})
    )
    with pytest.raises(SystemExit) as excinfo:
        cli_main(["migrate", "--yes"])
    assert excinfo.value.code == 1
    err = capsys.readouterr().err.strip()
    assert "failed and was rolled back" in err and len(err.splitlines()) == 1


def test_concurrent_backups_to_the_same_destination_do_not_share_a_temp_file(tmp_path: Path) -> None:
    from chavanni.core.db.backup import write_checked_backup

    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_some_rows(db_path)
    dest = tmp_path / "out" / "same-name.db"
    src = sqlite3.connect(str(db_path))

    class _Interleaved:
        """Starts a second backup to the same destination while the first one is mid-copy."""

        def backup(self, target: sqlite3.Connection, **kwargs: object) -> None:
            write_checked_backup(src, dest)
            src.backup(target, **kwargs)  # type: ignore[arg-type]

    write_checked_backup(_Interleaved(), dest)  # type: ignore[arg-type]
    src.close()
    assert sorted(p.name for p in dest.parent.iterdir()) == ["same-name.db"]
    assert _snapshot(dest) == _snapshot(db_path)


# --- #56: pre-existing foreign-key violations, concurrent retries, leftover fingerprints ---------


def _insert_orphan_account(db_path: Path, external_id: str = "ORPHAN1") -> int:
    """Add an `accounts` row whose owner PAN does not exist, the way the sqlite3 shell (FKs off) can."""
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute("PRAGMA foreign_keys = OFF")
        cur = conn.execute(
            "INSERT INTO accounts (kind, institution, external_id, owner_pan, created_at) "
            "VALUES ('demat', 'Broker', ?, 'ZZZZZ9999Z', '2026-01-01')",
            (external_id,),
        )
        conn.commit()
        assert cur.lastrowid is not None
        return cur.lastrowid
    finally:
        conn.close()


def _migration_warnings(caplog: pytest.LogCaptureFixture) -> str:
    return "\n".join(r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING)


def test_preexisting_orphan_row_does_not_block_migration(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_pan_and_account(db_path)
    orphan = _insert_orphan_account(db_path)
    v3 = SCHEMA_VERSION + 1
    script = "ALTER TABLE pans ADD COLUMN nickname TEXT;\n"
    monkeypatch.setattr(migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{v3:03d}_addcol.sql": script}))
    monkeypatch.setattr(migrate_mod, "SCHEMA_VERSION", v3)

    with caplog.at_level(logging.WARNING):
        assert migrate(db_path) == v3
    warned = _migration_warnings(caplog)
    assert f"accounts row {orphan} -> pans" in warned
    assert "already" in warned
    # The made-up orphan PAN is not echoed into logs; the row is named by table and rowid.
    assert "ZZZZZ9999Z" not in warned
    conn = sqlite3.connect(str(db_path))
    try:
        assert conn.execute("SELECT owner_pan FROM accounts WHERE id = ?", (orphan,)).fetchone()[0] == "ZZZZZ9999Z"
        assert "nickname" in [r[1] for r in conn.execute("PRAGMA table_info(pans)")]
    finally:
        conn.close()


REBUILD_ACCOUNTS = """
-- Rebuild the child table that holds the orphan; the orphan is carried over unchanged.
CREATE TABLE accounts_new (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    institution TEXT NOT NULL,
    external_id TEXT NOT NULL,
    owner_pan TEXT REFERENCES pans(pan),
    holding_pattern TEXT NOT NULL DEFAULT 'single',
    owner_confirmed_at TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    superseded_by INTEGER REFERENCES accounts(id),
    created_at TEXT NOT NULL,
    note TEXT
) STRICT;
INSERT INTO accounts_new (id, kind, institution, external_id, owner_pan, holding_pattern, owner_confirmed_at,
                          status, superseded_by, created_at)
    SELECT id, kind, institution, external_id, owner_pan, holding_pattern, owner_confirmed_at,
           status, superseded_by, created_at FROM accounts ORDER BY id DESC;
DROP TABLE accounts;
ALTER TABLE accounts_new RENAME TO accounts;
"""


def test_preexisting_orphan_survives_rebuild_of_its_table(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_pan_and_account(db_path)
    conn = sqlite3.connect(str(db_path))
    original_columns = [r[1] for r in conn.execute("PRAGMA table_info(accounts)")]
    conn.close()
    if original_columns != [
        "id", "kind", "institution", "external_id", "owner_pan", "holding_pattern",
        "owner_confirmed_at", "status", "superseded_by", "created_at",
    ]:  # pragma: no cover - guards the hand-written rebuild above against schema drift
        pytest.skip("accounts schema changed; update REBUILD_ACCOUNTS")
    _insert_orphan_account(db_path)
    v3 = SCHEMA_VERSION + 1
    monkeypatch.setattr(
        migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{v3:03d}_rebuild.sql": REBUILD_ACCOUNTS})
    )
    monkeypatch.setattr(migrate_mod, "SCHEMA_VERSION", v3)
    with caplog.at_level(logging.WARNING):
        assert migrate(db_path) == v3
    assert "accounts row" in _migration_warnings(caplog)


def test_new_violation_still_rolls_back_when_orphans_already_exist(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_pan_and_account(db_path)
    orphan = _insert_orphan_account(db_path)
    before = _snapshot(db_path)
    v3 = SCHEMA_VERSION + 1
    script = "CREATE TABLE extra (x TEXT);\nDELETE FROM pans;\n"
    monkeypatch.setattr(migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{v3:03d}_orphan.sql": script}))

    with pytest.raises(migrate_mod.MigrationError, match="foreign keys") as excinfo:
        migrate(db_path)
    msg = str(excinfo.value)
    assert "accounts row 1 -> pans" in msg
    # Only the row the migration broke is blamed on it.
    assert f"accounts row {orphan} -> pans" not in msg.split("already")[0]
    assert _snapshot(db_path) == before


SLOW_FAILING_MIGRATION = """
-- Holds the write lock for a while and spills uncommitted pages into the WAL, then fails.
CREATE TABLE junk AS
    WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 60000)
    SELECT x, randomblob(600) AS b FROM c;
CREATE INDEX junk_b ON junk (b);
INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('ABCDE1234F', 'Duplicate', 0, '2026-01-01');
"""


def _hold_write_lock_with_uncommitted_wal(db_path: Path) -> sqlite3.Connection:
    """Another connection inside a large unfinished write transaction, like a slow failing migration."""
    holder = sqlite3.connect(str(db_path), autocommit=True)
    holder.execute("PRAGMA cache_size = 10")
    holder.execute("BEGIN IMMEDIATE")
    holder.execute(
        "CREATE TABLE spill AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 5000) "
        "SELECT x, randomblob(500) AS b FROM c"
    )
    wal = db_path.with_name(db_path.name + "-wal")
    assert wal.stat().st_size > 0
    return holder


def test_blocked_retry_does_not_write_another_backup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_some_rows(db_path)
    broken = SCHEMA_VERSION + 1
    monkeypatch.setattr(
        migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{broken:03d}_broken.sql": BROKEN_MIGRATION})
    )
    monkeypatch.setattr(migrate_mod, "LOCK_TIMEOUT_SECONDS", 0.2, raising=False)

    with pytest.raises(migrate_mod.MigrationError):
        migrate(db_path)
    assert len(_pre_migration_files(db_path)) == 1

    # Another process is inside a long failing migration: it holds the write lock for longer than
    # the lock wait and its uncommitted pages are already in the WAL.
    holder = _hold_write_lock_with_uncommitted_wal(db_path)
    try:
        with pytest.raises(migrate_mod.MigrationError) as excinfo:
            migrate(db_path)
        assert len(_pre_migration_files(db_path)) == 1
        assert "Another process" in str(excinfo.value)
        assert "Nothing was backed up or applied" in str(excinfo.value)
    finally:
        holder.execute("ROLLBACK")
        holder.close()

    with pytest.raises(migrate_mod.MigrationError) as excinfo:
        migrate(db_path)
    (only,) = _pre_migration_files(db_path)
    assert str(only) in str(excinfo.value)


def test_two_processes_retrying_a_slow_failing_migration_keep_one_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading

    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_some_rows(db_path)
    broken = SCHEMA_VERSION + 1
    monkeypatch.setattr(
        migrate_mod,
        "MIGRATIONS_DIR",
        _migrations_with(tmp_path, {f"{broken:03d}_slowfail.sql": SLOW_FAILING_MIGRATION}),
    )
    # The migration holds the write lock far longer than the other runner is willing to wait.
    monkeypatch.setattr(migrate_mod, "LOCK_TIMEOUT_SECONDS", 0.05, raising=False)

    errors: list[str] = []
    unexpected: list[BaseException] = []

    def _retry_loop() -> None:
        for _ in range(6):
            try:
                migrate(db_path)
            except migrate_mod.MigrationError as exc:
                errors.append(str(exc))
            except BaseException as exc:  # pragma: no cover - reported below
                unexpected.append(exc)

    threads = [threading.Thread(target=_retry_loop) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=120)
    assert not unexpected
    assert len(errors) == 12
    assert len(_pre_migration_files(db_path)) == 1
    conn = sqlite3.connect(str(db_path))
    try:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        assert conn.execute("SELECT count(*) FROM sqlite_master WHERE name = 'junk'").fetchone()[0] == 0
    finally:
        conn.close()


def test_no_fingerprints_left_after_partial_then_fixed_upgrade(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_some_rows(db_path)
    v3, v4 = SCHEMA_VERSION + 1, SCHEMA_VERSION + 2
    mig_dir = _migrations_with(
        tmp_path,
        {f"{v3:03d}_good.sql": "CREATE TABLE step_three (x TEXT);\n", f"{v4:03d}_broken.sql": BROKEN_MIGRATION},
    )
    monkeypatch.setattr(migrate_mod, "MIGRATIONS_DIR", mig_dir)
    monkeypatch.setattr(migrate_mod, "SCHEMA_VERSION", v4)
    pre = db_path.parent / "backups" / "pre-migration"

    with pytest.raises(migrate_mod.MigrationError, match=f"schema version {v3}"):
        migrate(db_path)
    # The database is now at v3, so the v2 fingerprint can never match again.
    assert not list(pre.glob(f"chavanni-v{SCHEMA_VERSION}-to-*.fingerprint"))
    with pytest.raises(migrate_mod.MigrationError):
        migrate(db_path)
    assert len(list(pre.glob(f"chavanni-v{v3}-to-v{v4}-*.db"))) == 1

    (mig_dir / f"{v4:03d}_broken.sql").write_text("CREATE TABLE step_four (x TEXT);\n", encoding="utf-8")
    assert migrate(db_path) == v4
    assert not list(pre.glob("*.fingerprint"))
    assert len(list(pre.glob("*.db"))) == 2


def test_no_fingerprints_left_after_successful_multi_step_upgrade(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    _make_current_db(db_path)
    v3, v4 = SCHEMA_VERSION + 1, SCHEMA_VERSION + 2
    mig_dir = _migrations_with(
        tmp_path, {f"{v3:03d}_a.sql": "CREATE TABLE a (x TEXT);\n", f"{v4:03d}_b.sql": "CREATE TABLE b (x TEXT);\n"}
    )
    monkeypatch.setattr(migrate_mod, "MIGRATIONS_DIR", mig_dir)
    monkeypatch.setattr(migrate_mod, "SCHEMA_VERSION", v4)
    assert migrate(db_path) == v4
    pre = db_path.parent / "backups" / "pre-migration"
    assert len(list(pre.glob("*.db"))) == 1
    assert not list(pre.glob("*.fingerprint"))


def _damage(path: Path) -> None:
    size = path.stat().st_size
    with path.open("r+b") as fh:
        fh.seek(4096)
        fh.write(b"\xa5" * (size - 4096))


def test_damaged_reusable_backup_is_replaced(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_some_rows(db_path)
    broken = SCHEMA_VERSION + 1
    monkeypatch.setattr(
        migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{broken:03d}_broken.sql": BROKEN_MIGRATION})
    )
    with pytest.raises(migrate_mod.MigrationError):
        migrate(db_path)
    (first,) = _pre_migration_files(db_path)

    # An intact reused copy is still reused.
    with pytest.raises(migrate_mod.MigrationError):
        migrate(db_path)
    assert _pre_migration_files(db_path) == [first]

    _damage(first)
    with caplog.at_level(logging.WARNING), pytest.raises(migrate_mod.MigrationError) as excinfo:
        migrate(db_path)
    backups = _pre_migration_files(db_path)
    assert len(backups) == 2
    (fresh,) = [b for b in backups if b != first]
    msg = str(excinfo.value)
    assert str(fresh) in msg and str(first) not in msg
    assert str(first) in _migration_warnings(caplog)
    bconn = sqlite3.connect(str(fresh))
    try:
        assert bconn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        bconn.close()
    # The damaged copy is kept (backups are never deleted) but is no longer offered for reuse.
    assert not migrate_mod._fingerprint_file(first).exists()
    with pytest.raises(migrate_mod.MigrationError) as excinfo:
        migrate(db_path)
    assert str(fresh) in str(excinfo.value)
    assert len(_pre_migration_files(db_path)) == 2


def test_reused_backup_for_wrong_version_is_not_named(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_some_rows(db_path)
    broken = SCHEMA_VERSION + 1
    monkeypatch.setattr(
        migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{broken:03d}_broken.sql": BROKEN_MIGRATION})
    )
    with pytest.raises(migrate_mod.MigrationError):
        migrate(db_path)
    (first,) = _pre_migration_files(db_path)
    # Swap a different (valid) database in under the same name, e.g. replaced by hand.
    other = sqlite3.connect(str(first))
    other.execute("PRAGMA user_version = 99")
    other.close()
    with pytest.raises(migrate_mod.MigrationError) as excinfo:
        migrate(db_path)
    assert str(first) not in str(excinfo.value)
    assert len(_pre_migration_files(db_path)) == 2


def test_committed_change_pinned_in_wal_by_a_reader_gets_its_own_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_some_rows(db_path)
    broken = SCHEMA_VERSION + 1
    monkeypatch.setattr(
        migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{broken:03d}_broken.sql": BROKEN_MIGRATION})
    )
    with pytest.raises(migrate_mod.MigrationError):
        migrate(db_path)
    (first,) = _pre_migration_files(db_path)

    # A reader pins an older snapshot, so the new row cannot be folded into the main file.
    reader = sqlite3.connect(str(db_path), autocommit=True)
    reader.execute("BEGIN")
    reader.execute("SELECT count(*) FROM pans").fetchone()
    writer = connect_rw(db_path)
    writer.execute("PRAGMA wal_autocheckpoint = 0")
    with write_tx(writer):
        writer.execute(
            "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('PQRST6789K', 'New', 0, '2026-01-02')"
        )
    try:
        for _ in range(2):
            with pytest.raises(migrate_mod.MigrationError):
                migrate(db_path)
    finally:
        reader.execute("ROLLBACK")
        reader.close()
        writer.close()
    backups = _pre_migration_files(db_path)
    assert len(backups) == 2  # one new copy for the changed state, then reused
    (newer,) = [b for b in backups if b != first]
    assert any("PQRST6789K" in line for line in _snapshot(newer)[1])


_HOLD_CHECKPOINT_LOCK = """
import fcntl, sys
fh = open(sys.argv[1], "r+b")
fcntl.lockf(fh, fcntl.LOCK_EX | fcntl.LOCK_NB, 1, 121)  # WAL_CKPT_LOCK: shm lock byte 120 + 1
print("locked", flush=True)
sys.stdin.read()
"""


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX shm locks")
def test_backup_is_not_reused_while_another_process_holds_the_checkpoint_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Another process (a sqlite3 shell running wal_checkpoint(TRUNCATE), Litestream, an older
    # Chavanni) holds the WAL checkpoint lock, so our checkpoint cannot report the WAL's frames.
    db_path = tmp_path / "data" / "chavanni.db"
    migrate(db_path)
    _seed_some_rows(db_path)
    broken = SCHEMA_VERSION + 1
    monkeypatch.setattr(
        migrate_mod, "MIGRATIONS_DIR", _migrations_with(tmp_path, {f"{broken:03d}_broken.sql": BROKEN_MIGRATION})
    )
    with pytest.raises(migrate_mod.MigrationError):
        migrate(db_path)
    (first,) = _pre_migration_files(db_path)

    # A committed change that stays only in the WAL.
    writer = connect_rw(db_path)
    writer.execute("PRAGMA wal_autocheckpoint = 0")
    with write_tx(writer):
        writer.execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES ('committed_marker', 'x', '2026-01-02')"
        )
    holder = subprocess.Popen(
        [sys.executable, "-c", _HOLD_CHECKPOINT_LOCK, str(db_path) + "-shm"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert holder.stdout is not None and holder.stdout.readline().strip() == "locked"
        probe = sqlite3.connect(str(db_path), autocommit=True)
        assert probe.execute("PRAGMA wal_checkpoint(PASSIVE)").fetchone()[0] == 1  # the lock is really held
        probe.close()
        with pytest.raises(migrate_mod.MigrationError) as excinfo:
            migrate(db_path)
    finally:
        holder.communicate("", timeout=10)
        writer.close()

    named = Path(str(excinfo.value).rsplit(" is at ", 1)[1].rstrip("."))
    assert named != first
    assert any("committed_marker" in line for line in _snapshot(named)[1])
    assert len(_pre_migration_files(db_path)) == 2


def test_fixed_deposit_action_upgrade_preserves_v1_actions_and_sequence(tmp_path: Path) -> None:
    db_path = tmp_path / "chavanni.db"
    with sqlite3.connect(db_path) as old:
        old.executescript((MIGRATIONS_DIR / "001_initial.sql").read_text())
        old.execute("PRAGMA user_version = 1")
        old.execute(
            "INSERT INTO user_actions (seq, after_commit, kind, content, content_sha, checksum) "
            "VALUES (3, 0, 'link', '{}', 'sha', 'checksum')"
        )
        old.execute("UPDATE sqlite_sequence SET seq = 11 WHERE name = 'user_actions'")
    migrate(db_path)
    with connect_rw(db_path) as upgraded:
        assert upgraded.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        assert tuple(upgraded.execute(
            "SELECT seq, kind, content, checksum FROM user_actions",
        ).fetchone()) == (3, "link", "{}", "checksum")
        action = upgraded.execute(
            "INSERT INTO user_actions (after_commit, kind, content, content_sha, checksum) "
            "VALUES (0, 'fd_assign', '{}', 'sha', 'checksum')"
        )
        assert action.lastrowid == 12
