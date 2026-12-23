"""Unit tests for in-app restore lock safety, staged finalization, config validation & backup resolution."""

from __future__ import annotations

import fcntl
import multiprocessing
import os
import sqlite3
from pathlib import Path

import pytest

from chavanni.core.backup_folders import (
    list_backup_files,
    resolve_backup_entry,
)
from chavanni.core.config import Config
from chavanni.core.db.atomic_restore import (
    StateToInstall,
    install_state_atomically,
    restore_bundle_atomically,
)
from chavanni.core.db.backup import write_checked_backup
from chavanni.core.db.connect import connect_rw, write_tx
from chavanni.core.db.full_backup import (
    create_full_backup_file,
    decrypt_payload_file,
    prepare_full_backup_state,
    restore_full_backup,
)
from chavanni.core.db.migrate import migrate
from chavanni.core.db.restore import (
    LOCK_FILENAME,
    RESTORE_JOURNAL_FILENAME,
    RESTORE_MUTEX_FILENAME,
    DatabaseInUseError,
    RestoreError,
    database_access_lock,
    finalize_staged_database,
    restore_database,
)


def _make_cfg(tmp_path: Path) -> Config:
    cfg = Config.load_paths(data_dir=tmp_path / "data", config_dir=tmp_path / "config")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    return cfg


def _seed_pan(db_path: Path, pan: str, label: str) -> None:
    conn = connect_rw(db_path)
    try:
        with write_tx(conn):
            conn.execute(
                "INSERT OR REPLACE INTO pans (pan, label, is_primary, created_at) VALUES (?, ?, 1, '2026-01-01T00:00:00Z')",
                (pan, label),
            )
    finally:
        conn.close()


def _hold_lock_child(lock_path_str: str, mode: int, ready_q: multiprocessing.Queue, release_ev) -> None:
    with open(lock_path_str, "a") as fh:
        fcntl.flock(fh.fileno(), mode | fcntl.LOCK_NB)
        ready_q.put("locked")
        release_ev.wait(timeout=10.0)
        fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def _try_exclusive_child(lock_path_str: str, result_q: multiprocessing.Queue) -> None:
    with open(lock_path_str, "a") as fh:
        try:
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
            result_q.put("acquired")
        except BlockingIOError:
            result_q.put("blocked")


def test_database_access_lock_upgrade_downgrade_and_contention(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    ctx = multiprocessing.get_context("spawn")

    # 1. Clean upgrade and downgrade when no other process holds database.lock
    with database_access_lock(cfg) as db_lock:
        with db_lock.exclusive():
            # While upgraded, another process cannot acquire LOCK_EX or LOCK_SH
            q: multiprocessing.Queue = ctx.Queue()
            p = ctx.Process(target=_try_exclusive_child, args=(str(cfg.locks_dir / LOCK_FILENAME), q))
            p.start()
            p.join(timeout=5)
            assert q.get(timeout=2) == "blocked"

        # After downgrading, shared lock is still held (external LOCK_EX is still blocked)
        q2: multiprocessing.Queue = ctx.Queue()
        p2 = ctx.Process(target=_try_exclusive_child, args=(str(cfg.locks_dir / LOCK_FILENAME), q2))
        p2.start()
        p2.join(timeout=5)
        assert q2.get(timeout=2) == "blocked"

        # 2. External process holding LOCK_SH causes exclusive() to raise DatabaseInUseError
        #    AND re-acquire LOCK_SH cleanly.
        ready_q: multiprocessing.Queue = ctx.Queue()
        release_ev = ctx.Event()
        holder = ctx.Process(
            target=_hold_lock_child,
            args=(str(cfg.locks_dir / LOCK_FILENAME), fcntl.LOCK_SH, ready_q, release_ev),
        )
        holder.start()
        try:
            assert ready_q.get(timeout=5) == "locked"
            with pytest.raises(DatabaseInUseError):
                with db_lock.exclusive():
                    pass
        finally:
            release_ev.set()
            holder.join(timeout=5)

        # Shared lock MUST still be held by db_lock after failed upgrade!
        q3: multiprocessing.Queue = ctx.Queue()
        p3 = ctx.Process(target=_try_exclusive_child, args=(str(cfg.locks_dir / LOCK_FILENAME), q3))
        p3.start()
        p3.join(timeout=5)
        assert q3.get(timeout=2) == "blocked"


def test_restore_mutex_blocks_concurrent_cli_and_web_restores(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    ctx = multiprocessing.get_context("spawn")
    ready_q: multiprocessing.Queue = ctx.Queue()
    release_ev = ctx.Event()
    mutex_path = cfg.locks_dir / RESTORE_MUTEX_FILENAME

    # Hold restore.lock from another process (simulating simultaneous CLI restore)
    holder = ctx.Process(
        target=_hold_lock_child,
        args=(str(mutex_path), fcntl.LOCK_EX, ready_q, release_ev),
    )
    holder.start()
    try:
        assert ready_q.get(timeout=5) == "locked"
        with database_access_lock(cfg) as db_lock:
            with pytest.raises(DatabaseInUseError, match="already in progress"):
                with db_lock.exclusive():
                    pass
        with pytest.raises(DatabaseInUseError, match="already in progress"):
            with database_access_lock(cfg, exclusive=True):
                pass
    finally:
        release_ev.set()
        holder.join(timeout=5)

    # Also refuses when .restore-journal.json exists
    journal = cfg.data_dir / RESTORE_JOURNAL_FILENAME
    journal.write_text('{"format": 1}\n', encoding="utf-8")
    try:
        with database_access_lock(cfg, recovering=True) as db_lock:
            with pytest.raises(DatabaseInUseError, match="interrupted"):
                with db_lock.exclusive():
                    pass
    finally:
        journal.unlink(missing_ok=True)


def test_finalize_staged_database_hook_across_db_bundle_and_full_backup(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    _seed_pan(cfg.db_path, "ABCDE1234F", "Original Person")
    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            conn.execute(
                "INSERT INTO job_runs (job_name, status, started_at) VALUES ('backup', 'running', '2026-01-01T00:00:00Z')"
            )
            conn.execute(
                "INSERT INTO sessions (token_hash, scope, created_at, expires_at, last_seen_at, user_agent) "
                "VALUES ('oldhash', 'full', '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 'Old')"
            )
        backup_db = cfg.backups_dir / "daily" / "chavanni-2026-01-01.db"
        backup_db.parent.mkdir(parents=True, exist_ok=True)
        write_checked_backup(conn, backup_db)

        enc_path = tmp_path / "full.chavanni-backup"
        create_full_backup_file(cfg, conn, "correct-horse-battery-staple", enc_path)
    finally:
        conn.close()

    def _scrub_and_mint(stage_conn: sqlite3.Connection) -> None:
        stage_conn.execute("DELETE FROM sessions")
        stage_conn.execute(
            "INSERT INTO sessions (token_hash, scope, created_at, expires_at, last_seen_at, user_agent) "
            "VALUES ('freshhash', 'full', '2026-01-02T00:00:00Z', '2099-01-02T00:00:00Z', '2026-01-02T00:00:00Z', 'Fresh')"
        )

    # 1. Direct finalize_staged_database
    staged_copy = tmp_path / "staged-direct.db"
    staged_copy.write_bytes(backup_db.read_bytes())
    finalize_staged_database(staged_copy, post_stage_hook=_scrub_and_mint)
    c = connect_rw(staged_copy)
    try:
        assert c.execute("SELECT count(*) FROM job_runs WHERE status = 'running'").fetchone()[0] == 0
        hashes = [r[0] for r in c.execute("SELECT token_hash FROM sessions").fetchall()]
        assert hashes == ["freshhash"]
    finally:
        c.close()

    # 2. restore_database with held db_lock + post_stage_hook
    with database_access_lock(cfg) as db_lock:
        restore_database(cfg, backup_db, db_lock=db_lock, post_stage_hook=_scrub_and_mint)
    c = connect_rw(cfg.db_path)
    try:
        assert [r[0] for r in c.execute("SELECT token_hash FROM sessions").fetchall()] == ["freshhash"]
    finally:
        c.close()

    # 3. restore_full_backup with held db_lock + post_stage_hook (also produces a pre-restore bundle)
    with database_access_lock(cfg) as db_lock:
        res_full = restore_full_backup(
            cfg,
            enc_path,
            "correct-horse-battery-staple",
            allow_overwrite=True,
            db_lock=db_lock,
            post_stage_hook=_scrub_and_mint,
        )
    assert res_full.saved_current is not None and res_full.saved_current.is_dir()
    c = connect_rw(cfg.db_path)
    try:
        assert [r[0] for r in c.execute("SELECT token_hash FROM sessions").fetchall()] == ["freshhash"]
    finally:
        c.close()

    # 4. restore_bundle_atomically with held db_lock + post_stage_hook
    with database_access_lock(cfg) as db_lock:
        restore_bundle_atomically(
            cfg,
            res_full.saved_current,
            db_lock=db_lock,
            post_stage_hook=_scrub_and_mint,
        )
    c = connect_rw(cfg.db_path)
    try:
        assert [r[0] for r in c.execute("SELECT token_hash FROM sessions").fetchall()] == ["freshhash"]
    finally:
        c.close()


def test_invalid_config_toml_refused_before_swap(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    _seed_pan(cfg.db_path, "ABCDE1234F", "Keep Me")
    db_bytes = cfg.db_path.read_bytes()

    bad_state = StateToInstall(
        db_bytes=db_bytes,
        imports={},
        config_files={"config.toml": b"[web]\ncookie_secure = 'not-a-bool'\n"},
    )
    with pytest.raises(RestoreError, match="cookie_secure"):
        install_state_atomically(cfg, bad_state, source=Path("bad"), allow_overwrite=True)

    # Syntax-error TOML is also refused
    bad_toml = StateToInstall(
        db_bytes=db_bytes,
        imports={},
        config_files={"config.toml": b"[web\nbroken = true"},
    )
    with pytest.raises(RestoreError, match="Nothing was changed"):
        install_state_atomically(cfg, bad_toml, source=Path("bad"), allow_overwrite=True)


def test_streaming_decrypt_payload_file_and_prepare_state(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    _seed_pan(cfg.db_path, "ABCDE1234F", "Stream Test")
    enc_path = tmp_path / "stream.chavanni-backup"
    conn = connect_rw(cfg.db_path)
    try:
        create_full_backup_file(cfg, conn, "stream-passphrase-1234", enc_path)
    finally:
        conn.close()

    payload = decrypt_payload_file(enc_path, "stream-passphrase-1234")
    assert len(payload) > 0

    state = prepare_full_backup_state(enc_path, "stream-passphrase-1234")
    assert len(state.db_bytes) > 0

    with pytest.raises(RestoreError, match="Wrong passphrase"):
        decrypt_payload_file(enc_path, "wrong-passphrase-9999")


def test_resolve_backup_entry_refuses_traversal_symlinks_and_unverified(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    daily_dir = cfg.backups_dir / "daily"
    pre_restore_dir = cfg.backups_dir / "pre-restore"
    daily_dir.mkdir(parents=True, exist_ok=True)
    pre_restore_dir.mkdir(parents=True, exist_ok=True)

    valid_db = daily_dir / "chavanni-2026-01-01.db"
    conn = connect_rw(cfg.db_path)
    try:
        write_checked_backup(conn, valid_db)
    finally:
        conn.close()

    # Valid verified daily backup resolves cleanly
    resolved, is_bundle = resolve_backup_entry(cfg, "daily", valid_db.name)
    assert resolved == valid_db
    assert is_bundle is False
    listed = list_backup_files(cfg)
    assert any(e["name"] == valid_db.name and e["is_bundle"] is False for e in listed)

    # Path traversal, unknown kinds, dotfiles
    for kind, name in [
        ("unknown-tier", valid_db.name),
        ("daily", "../chavanni.db"),
        ("daily", "sub/chavanni-2026-01-01.db"),
        ("daily", ".hidden.db"),
        ("daily", ".."),
        ("daily", ""),
    ]:
        with pytest.raises(RestoreError):
            resolve_backup_entry(cfg, kind, name)

    # Symlink refused
    outside = tmp_path / "outside.db"
    outside.write_bytes(valid_db.read_bytes())
    symlink_entry = daily_dir / "chavanni-2026-01-02.db"
    os.symlink(outside, symlink_entry)
    with pytest.raises(RestoreError, match="symbolic link"):
        resolve_backup_entry(cfg, "daily", symlink_entry.name)

    # Unverified pre-restore file refused
    unverified_file = pre_restore_dir / "chavanni-pre-restore-20260101T000000-unverified.db"
    unverified_file.write_bytes(valid_db.read_bytes())
    with pytest.raises(RestoreError, match="unverified"):
        resolve_backup_entry(cfg, "pre-restore", unverified_file.name)
