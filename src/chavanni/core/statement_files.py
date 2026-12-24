"""Original statement files: keeping them, not keeping them, and deleting saved ones (issue #209).

An imported file is kept in `imports/` under its SHA-256. A file sent to the Inbox by a connected
app also waits in `review_item_files` until the item is approved or rejected.
"""

from __future__ import annotations

import hashlib
import os
import re
import sqlite3
import tempfile
import time
from pathlib import Path

from chavanni.core.backup_folders import STATEMENT_TEMP_RE, no_backup_running
from chavanni.core.config import Config
from chavanni.core.db.connect import write_tx
from chavanni.core.ingest.models import IngestionError
from chavanni.core.permissions import PRIVATE_FILE_MODE

KEEP_STATEMENTS_KEY = "keep_statements_enabled"
_SHA256_NAME_RE = re.compile(r"^[0-9a-f]{64}$")
# An import does not hold the backup lock, so a newer unfinished file may still be in use.
_TEMP_MAX_AGE_SECONDS = 10 * 60
_RESOLVED_FILES = (
    "FROM review_item_files WHERE review_item_id IN "
    "(SELECT id FROM review_items WHERE state != 'pending')"
)


def keep_statements(conn: sqlite3.Connection) -> bool:
    from chavanni.core.settings import get_app_settings

    return get_app_settings(conn)[KEEP_STATEMENTS_KEY] == "true"


def store_statement(
    conn: sqlite3.Connection, config: Config, file_sha: str, raw_bytes: bytes
) -> None:
    """Save an imported file in `imports/`, atomically and 0600, unless the user turned that off."""
    from chavanni.core.data_mode import guard_sample_write

    if not keep_statements(conn):
        return
    if hashlib.sha256(raw_bytes).hexdigest() != file_sha:
        raise IngestionError("File integrity check failed before persisting raw statement.")
    config.ensure_dirs()
    dest = guard_sample_write(config, config.imports_dir / file_sha)
    if dest.exists() and hashlib.sha256(dest.read_bytes()).hexdigest() == file_sha:
        return
    # The name must match STATEMENT_TEMP_RE, so that backups leave the file out.
    fd, tmp_name = tempfile.mkstemp(prefix=f".{file_sha[:12]}-", dir=str(dest.parent))
    tmp_path = Path(tmp_name)
    try:
        os.chmod(fd, PRIVATE_FILE_MODE)
        with os.fdopen(fd, "wb") as handle:
            handle.write(raw_bytes)
            handle.flush()
            os.fsync(handle.fileno())
        if hashlib.sha256(tmp_path.read_bytes()).hexdigest() != file_sha:
            raise IngestionError("Persisted statement hash mismatch.")
        os.replace(tmp_path, dest)
        os.chmod(dest, PRIVATE_FILE_MODE)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def drop_inbox_file(conn: sqlite3.Connection, item_id: int) -> bool:
    """Inside the caller's transaction: forget a resolved item's file if files are not kept.

    Call `empty_write_ahead_log` after the transaction when this returns True.
    """
    if keep_statements(conn):
        return False
    _overwrite_deleted_content(conn)
    cur = conn.execute("DELETE FROM review_item_files WHERE review_item_id = ?", (item_id,))
    return cur.rowcount > 0


def _overwrite_deleted_content(conn: sqlite3.Connection) -> None:
    # Without this, SQLite leaves deleted bytes in free pages, and every later backup copies them.
    conn.execute("PRAGMA secure_delete = ON").fetchall()


def empty_write_ahead_log(conn: sqlite3.Connection) -> None:
    """Drop old pages from the log if nobody is using it; otherwise SQLite reuses it later."""
    timeout = int(conn.execute("PRAGMA busy_timeout").fetchone()[0])
    conn.execute("PRAGMA busy_timeout = 0")
    try:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchall()
    except sqlite3.OperationalError:
        pass
    finally:
        conn.execute(f"PRAGMA busy_timeout = {timeout}")


def count_resolved_inbox_files(conn: sqlite3.Connection) -> int:
    return int(conn.execute(f"SELECT count(*) {_RESOLVED_FILES}").fetchone()[0])


def saved_files(config: Config) -> list[Path]:
    """Every regular file directly in `imports/`, as Settings counts them."""
    return sorted(p for p in config.imports_dir.iterdir() if p.is_file() and not p.is_symlink())


def _is_unfinished(path: Path) -> bool:
    return bool(
        STATEMENT_TEMP_RE.match(path.name)
        and path.stat().st_mtime < time.time() - _TEMP_MAX_AGE_SECONDS
    )


def delete_saved_statements(conn: sqlite3.Connection, config: Config) -> tuple[int, int]:
    """Delete every saved original statement; the ledger and waiting Inbox items are not touched.

    Files are known by name, not content: one cut off by a crash still holds personal data. Returns
    how many were deleted, and how many files are still in `imports/`.
    """
    with no_backup_running(config):
        deleted = 0
        for path in saved_files(config):
            try:
                if _SHA256_NAME_RE.match(path.name) or _is_unfinished(path):
                    path.unlink()
                    deleted += 1
            except OSError:
                continue
        _overwrite_deleted_content(conn)
        with write_tx(conn):
            conn.execute(f"DELETE {_RESOLVED_FILES}")
        empty_write_ahead_log(conn)
        return deleted, len(saved_files(config))
