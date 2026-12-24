"""Issue #209: passphrase-encrypted copies in the second backup folder."""

from __future__ import annotations

import fcntl
import hashlib
import json
import logging
import os
import shutil
import stat
import subprocess
import sys
import time
from datetime import date, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from chavanni.core import backup_encryption, backup_folders, jobs
from chavanni.core.analytics.data_health import build_data_health
from chavanni.core.clock import today_ist
from chavanni.core.config import Config
from chavanni.core.db import full_backup as fb
from chavanni.core.db.connect import connect_rw
from chavanni.core.db.migrate import migrate
from chavanni.core.db.restore import restore_database
from chavanni.core.jobs import run_job
from chavanni.core.ledger.engine import load_ledger
from chavanni.core.ledger_export import export_ledger_archive, parse_ledger_export
from chavanni.core.secrets import get_secret, set_secret
from chavanni.core.seed_demo import seed_demo_data
from chavanni.web.app import create_app
from chavanni.web.auth import create_session, session_cookie_name

PASS = "correct horse battery staple"
NEW_PASS = "a different long passphrase"
HDRS = {"Origin": "https://localhost"}
ENCRYPTION = "/api/settings/second-backup/encryption"
PLAIN_COPIES = "/api/settings/second-backup/plain-copies"


class Install:
    """One Chavanni installation, driven through the same API and jobs its users have."""

    def __init__(self, root: Path, *, seed: bool = True) -> None:
        self.cfg = Config.load(data_dir=root / "data", config_dir=root / "cfg")
        self.cfg.ensure_dirs()
        if not self.cfg.db_path.exists():
            migrate(self.cfg.db_path)
            if seed:
                with self.db() as conn:
                    seed_demo_data(conn)
        with self.db() as conn:
            session = create_session(conn, scope="full")
        self.client = TestClient(create_app(self.cfg), base_url="https://localhost", headers=HDRS)
        self.client.cookies.set(session_cookie_name(self.cfg), session.session_id)

    def db(self):
        from contextlib import closing

        return closing(connect_rw(self.cfg.db_path))

    def use_folder(self, folder: Path):
        res = self.client.patch(
            "/api/settings/preferences",
            json={
                "preferences": {"backup_second_dir": str(folder)},
                "confirm_backup_second_dir": True,
            },
        )
        assert res.status_code == 200, res.text
        return res.json()["second_backup"]

    def encrypt(self, passphrase: str = PASS):
        res = self.client.put(ENCRYPTION, json={"passphrase": passphrase})
        assert res.status_code == 200, res.text
        return res.json()

    def backup(self) -> dict:
        """Run the job; whatever happens to the second folder, the local copy must be good."""
        result = run_job(self.cfg, "backup")
        assert result.status == "ok"
        assert Path(str(result.summary["backup_path"])).is_file()
        return result.summary["second_backup"]

    def status(self) -> dict:
        return self.client.get("/api/settings/summary").json()["second_backup"]

    def health_codes(self) -> set[str]:
        with self.db() as conn:
            return {i["code"] for i in build_data_health(load_ledger(conn), conn, self.cfg)["items"]}


def _copies(folder: Path) -> set[str]:
    """Every backup in the folder; leaves out the marker and the metadata files."""
    return {
        p.relative_to(folder).as_posix()
        for p in folder.rglob("*")
        if p.is_file() and not p.name.endswith(".json") and p.name != ".chavanni-backup-folder"
    }


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    path = tmp_path / "cloud-drive"
    path.mkdir()
    return path


@pytest.fixture
def home(tmp_path: Path, folder: Path) -> Install:
    install = Install(tmp_path / "home")
    install.use_folder(folder)
    return install


def test_lost_computer_is_restored_from_the_folder_with_only_the_passphrase(
    tmp_path: Path, home: Install, folder: Path
) -> None:
    statement = b"an original statement"
    (home.cfg.imports_dir / ("a" * 64)).write_bytes(statement)
    with home.db() as conn:
        set_secret(conn, home.cfg, "cas_password_primary", "statement password")
        pans = [str(r[0]) for r in conn.execute("SELECT pan FROM pans")]
        events = conn.execute("SELECT count(*) FROM ledger_events").fetchone()[0]
    assert pans and events

    assert home.encrypt()["encrypted"] is True
    summary = home.backup()
    assert summary["status"] == "ok", summary

    names = _copies(folder)
    assert names and all(n.endswith(".chavanni-backup") for n in names)
    assert {n.split("/")[0] for n in names} == {"daily", "monthly"}
    for name in names:
        content = (folder / name).read_bytes()
        assert stat.S_IMODE((folder / name).stat().st_mode) == 0o600
        for readable in (b"SQLite format 3", statement, *(p.encode() for p in pans)):
            assert readable not in content
    status = home.status()
    assert (status["status"], status["latest_encrypted"]) == ("ok", True)
    assert "backup_second_failed" not in home.health_codes()

    # Everything on the first computer is gone; only the folder and the passphrase are left.
    shutil.rmtree(tmp_path / "home")
    new = Config.load(data_dir=tmp_path / "new" / "data", config_dir=tmp_path / "new" / "cfg")
    fb.restore_full_backup(new, folder / summary["kind"] / summary["file"], PASS)
    assert (new.imports_dir / ("a" * 64)).read_bytes() == statement
    replacement = Install(tmp_path / "new")
    with replacement.db() as conn:
        assert get_secret(conn, new, "cas_password_primary") == "statement password"
        assert conn.execute("SELECT count(*) FROM ledger_events").fetchone()[0] == events
    # Its own backups go on, still encrypted.
    assert replacement.backup()["status"] == "ok"
    assert all(n.endswith(".chavanni-backup") for n in _copies(folder))


def _restore_copy_from_before_encryption(home: Install, tmp_path: Path) -> None:
    restore_database(home.cfg, tmp_path / "before.db")


def _lose_master_key(home: Install, _tmp_path: Path) -> None:
    (home.cfg.config_dir / "master.key").unlink()


def _replace_master_key(home: Install, _tmp_path: Path) -> None:
    (home.cfg.config_dir / "master.key").write_bytes(os.urandom(32))


def _restore_copy_with_the_previous_passphrase(home: Install, tmp_path: Path) -> None:
    home.backup()
    local = next((home.cfg.backups_dir / "daily").glob("*.db"))
    shutil.copy(local, tmp_path / "previous.db")
    home.encrypt(NEW_PASS)
    restore_database(home.cfg, tmp_path / "previous.db")


@pytest.mark.parametrize(
    "lose_passphrase",
    [
        _restore_copy_from_before_encryption,
        _restore_copy_with_the_previous_passphrase,
        _lose_master_key,
        _replace_master_key,
    ],
)
def test_backups_stop_and_ask_when_the_passphrase_is_lost_and_never_turn_readable(
    tmp_path: Path, home: Install, folder: Path, lose_passphrase
) -> None:
    home.backup()
    shutil.copy(next((home.cfg.backups_dir / "daily").glob("*.db")), tmp_path / "before.db")
    shutil.rmtree(folder / "daily")
    shutil.rmtree(folder / "monthly")
    home.encrypt()

    lose_passphrase(home, tmp_path)
    home = Install(tmp_path / "home")  # a restore ends the old session
    before = _copies(folder)

    # Settings and Quality say so at once, not only after the next backup.
    status = home.status()
    assert (status["status"], status["encrypted"]) == ("failed", True)
    assert "passphrase again" in status["encryption_error"]
    assert "backup_second_failed" in home.health_codes()

    summary = home.backup()
    assert summary["status"] == "failed"
    assert "passphrase again" in summary["error"]
    # Saving the folder again must not count as an answer either.
    home.use_folder(folder)
    assert home.backup()["status"] == "failed"
    assert _copies(folder) == before

    home.encrypt(NEW_PASS)
    assert home.backup()["status"] == "ok"
    assert home.status()["status"] == "ok"
    assert all(n.endswith(".chavanni-backup") for n in _copies(folder))


def test_archive_import_on_another_computer_does_not_add_readable_copies(
    tmp_path: Path, home: Install, folder: Path
) -> None:
    from chavanni.core.ingest.pipeline import preview_import
    from chavanni.core.ledger_export import commit_ledger_export

    home.encrypt()
    home.backup()
    before = _copies(folder)
    with home.db() as conn:
        archive = export_ledger_archive(conn)
    assert PASS.encode() not in archive

    other = Install(tmp_path / "other", seed=False)
    with other.db() as conn:
        commit_ledger_export(
            conn, preview_import(conn, archive, "export.zip"), parse_ledger_export(archive)
        )
    # The archive brings the folder's path. The folder still belongs to the first computer.
    assert other.backup()["status"] == "failed"
    # Even after the user takes the folder over, it stays an encrypted folder.
    assert other.use_folder(folder)["encrypted"] is True
    assert other.backup()["status"] == "failed"
    assert _copies(folder) == before


def test_older_versions_refuse_an_encrypted_folder_and_accept_it_again_once_turned_off(
    home: Install, folder: Path
) -> None:
    marker = folder / ".chavanni-backup-folder"
    # Versions before encryption accept exactly `"format": 1` and stop at anything else.
    assert json.loads(marker.read_text())["format"] == 1
    home.encrypt()
    assert json.loads(marker.read_text())["format"] != 1
    home.backup()
    encrypted = _copies(folder)

    res = home.client.delete(ENCRYPTION)
    assert res.status_code == 200 and res.json()["encrypted"] is False
    assert json.loads(marker.read_text())["format"] == 1
    assert home.backup()["status"] == "ok"
    added = _copies(folder) - encrypted
    assert added and all(n.endswith(".db") for n in added)
    assert encrypted <= _copies(folder)


def test_encryption_follows_the_user_to_a_new_folder(
    tmp_path: Path, home: Install, folder: Path
) -> None:
    home.encrypt()
    res = home.client.patch(
        "/api/settings/preferences", json={"preferences": {"backup_second_dir": ""}}
    )
    assert res.json()["second_backup"]["encrypted"] is True

    replacement = tmp_path / "new-drive"
    replacement.mkdir()
    assert home.use_folder(replacement)["encrypted"] is True
    assert home.backup()["status"] == "ok"
    assert all(n.endswith(".chavanni-backup") for n in _copies(replacement))
    assert _copies(folder) == set()


def test_retention_same_day_runs_and_files_from_elsewhere(
    home: Install, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    today = date(2025, 1, 25)
    monkeypatch.setattr(jobs, "today_ist", lambda: today)
    home.backup()
    plain = _copies(folder)
    assert plain == {"daily/chavanni-2025-01-25.db", "monthly/chavanni-2025-01.db"}

    foreign = folder / "daily" / "chavanni-2025-01-26.chavanni-backup"
    foreign.write_bytes(b"put here by someone else")
    home.encrypt()
    monthly_writes = 0
    for offset in range(1, 100, 3):
        today = date(2025, 1, 25) + timedelta(days=offset)
        month = folder / "monthly" / f"chavanni-{today:%Y-%m}.chavanni-backup"
        existed = month.stat().st_mtime_ns if month.exists() else None
        assert home.backup()["status"] == "ok"
        monthly_writes += month.stat().st_mtime_ns != existed
    last = _copies(folder)
    assert home.backup()["status"] == "ok"  # again on the same day: replaces its own copy
    assert _copies(folder) == last

    encrypted = {n for n in last if n.endswith(".chavanni-backup")} - {f"daily/{foreign.name}"}
    assert len([n for n in encrypted if n.startswith("daily/")]) == 7
    assert sorted(n for n in encrypted if n.startswith("monthly/")) == [
        "monthly/chavanni-2025-03.chavanni-backup",
        "monthly/chavanni-2025-04.chavanni-backup",
        "monthly/chavanni-2025-05.chavanni-backup",
    ]
    assert monthly_writes == 5  # once a month, so a cloud drive does not upload it every day
    assert foreign.read_bytes() == b"put here by someone else"
    assert plain <= last  # never removed without being asked


def test_changing_the_passphrase_applies_to_the_months_copy_too(
    home: Install, folder: Path
) -> None:
    home.encrypt()
    home.backup()
    home.encrypt(NEW_PASS)
    assert home.backup()["status"] == "ok"
    for name in _copies(folder):
        assert fb.prepare_full_backup_state(folder / name, NEW_PASS).db_bytes
        with pytest.raises(fb.RestoreError, match="Wrong passphrase"):
            fb.prepare_full_backup_state(folder / name, PASS)


def test_deleting_readable_copies_needs_a_good_encrypted_one_and_spares_other_files(
    home: Install, folder: Path
) -> None:
    home.backup()
    plain = _copies(folder)
    assert home.client.delete(PLAIN_COPIES).status_code == 400  # encryption is off
    home.encrypt()
    assert home.client.delete(PLAIN_COPIES).status_code == 400  # no encrypted copy yet
    assert _copies(folder) == plain

    home.backup()
    foreign = folder / "daily" / "chavanni-2020-01-01.db"
    foreign.write_bytes(b"from another computer")
    changed = folder / next(n for n in plain if n.startswith("monthly/"))
    with changed.open("ab") as fh:
        fh.write(b"edited")
    # A plain backup that was killed leaves a readable file, which is always Chavanni's.
    unfinished = folder / "daily" / ".chavanni-2025-01-01.db.abc.tmp"
    unfinished.write_bytes(b"SQLite format 3")
    encrypted = {n for n in _copies(folder) if n.endswith(".chavanni-backup")}
    assert home.status()["plain_copies"] is True

    # A damaged encrypted copy is no reason to delete the readable ones.
    originals = {n: (folder / n).read_bytes() for n in encrypted}
    for name, content in originals.items():
        (folder / name).write_bytes(content[:-1] + bytes([content[-1] ^ 1]))
    assert home.client.delete(PLAIN_COPIES).status_code == 400
    for name, content in originals.items():
        (folder / name).write_bytes(content)

    res = home.client.delete(PLAIN_COPIES)
    assert (res.status_code, res.json()) == (200, {"deleted": 1, "kept": 2})
    assert _copies(folder) == encrypted | {
        "daily/chavanni-2020-01-01.db",
        changed.relative_to(folder).as_posix(),
    }
    # Still a warning when no copy with metadata is left: the other file is readable all the same.
    changed.unlink()
    assert home.status()["plain_copies"] is True
    foreign.unlink()
    assert home.status()["plain_copies"] is False
    # Backups on this computer are not part of this.
    assert list((home.cfg.backups_dir / "daily").glob("*.db"))


def test_changes_wait_for_a_running_backup(home: Install, folder: Path) -> None:
    lock = (home.cfg.locks_dir / "backup.lock").open("w")
    fcntl.flock(lock, fcntl.LOCK_EX)
    try:
        for res in (
            home.client.put(ENCRYPTION, json={"passphrase": PASS}),
            home.client.delete(ENCRYPTION),
            home.client.delete("/api/settings/statements"),
        ):
            assert res.status_code == 409, res.text
        assert home.status()["encrypted"] is False
    finally:
        lock.close()


def test_failed_and_killed_runs_leave_nothing_behind_and_the_last_good_copy(
    home: Install, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home.encrypt()
    home.backup()
    good = {n: (folder / n).read_bytes() for n in _copies(folder)}

    link = home.cfg.imports_dir / "link"
    link.symlink_to(folder)
    summary = home.backup()
    assert summary["status"] == "failed" and "symbolic link" in summary["error"]
    assert summary["last_good_date"]
    link.unlink()

    def unreadable(_fh: object, _passphrase: str) -> None:
        raise fb.RestoreError("a chunk failed its authentication check")

    def out_of_memory(*_args: object, **_kwargs: object) -> None:
        raise MemoryError

    for name, broken in (("verify_full_backup", unreadable), ("_database_bytes", out_of_memory)):
        with monkeypatch.context() as patch:
            patch.setattr(fb, name, broken)
            assert home.backup()["status"] == "failed"
    assert {n: (folder / n).read_bytes() for n in _copies(folder)} == good

    # A killed run cannot clean up after itself; the next day's run does. A fresh temporary file
    # may belong to a run that is still going, and other files are never touched.
    old = folder / "daily" / ".chavanni-2025-01-01.chavanni-backup.abc.tmp"
    plain = folder / "daily" / ".chavanni-2024-12-31.db.abc.tmp"
    fresh = folder / "monthly" / ".chavanni-2025-01.chavanni-backup.def.tmp"
    other = folder / "daily" / ".someone-elses.tmp"
    for path in (old, plain, fresh, other):
        path.write_bytes(b"partial")
    for path in (old, plain, other):
        os.utime(path, (time.time() - 3 * 86400,) * 2)
    assert home.backup()["status"] == "ok"
    assert not old.exists() and not plain.exists()
    assert fresh.exists() and other.exists()


def test_the_passphrase_is_never_shown_or_logged(
    home: Install, folder: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    short = home.client.put(ENCRYPTION, json={"passphrase": "tooshort"})
    odd = home.client.put(ENCRYPTION, json={"passphrase": {"do_not_echo": PASS}})
    assert (short.status_code, odd.status_code) == (400, 400)
    assert "tooshort" not in short.text and PASS not in odd.text
    assert home.status()["encrypted"] is False

    seen = [json.dumps(home.encrypt()), json.dumps(home.backup())]
    for path in (
        "/api/settings/summary",
        "/api/settings/secrets",
        "/api/settings/diagnostics",
        "/api/settings/diagnostics/download",
        "/api/data-health",
    ):
        res = home.client.get(path)
        assert res.status_code == 200, path
        seen.append(res.text)
    with home.db() as conn:
        seen.extend(str(tuple(r)) for r in conn.execute("SELECT * FROM job_runs"))
        seen.extend(str(bytes(r[0])) for r in conn.execute("SELECT ciphertext FROM secrets"))
    seen.extend(p.read_text() for p in folder.rglob("*.json"))
    assert PASS not in "\n".join(seen) + caplog.text

    # The general secrets API can neither list, replace nor remove it.
    name = "backup_encryption.passphrase"
    assert name not in home.client.get("/api/settings/secrets").text
    save = home.client.post("/api/settings/secrets", json={"name": name, "value": "x" * 20})
    assert save.status_code == 400
    assert home.client.delete(f"/api/settings/secrets/{name}").status_code == 400
    assert home.status()["encrypted"] is True


def test_encryption_needs_an_available_folder(tmp_path: Path, folder: Path) -> None:
    install = Install(tmp_path / "home")
    assert install.client.put(ENCRYPTION, json={"passphrase": PASS}).status_code == 400
    install.use_folder(tmp_path / "not-mounted")
    assert install.client.put(ENCRYPTION, json={"passphrase": PASS}).status_code == 400
    assert install.status()["encrypted"] is False


def test_sample_data_cannot_change_real_backups_or_statements(
    home: Install, folder: Path
) -> None:
    home.encrypt()
    statement = home.cfg.imports_dir / ("a" * 64)
    statement.write_bytes(b"real")
    marker = (folder / ".chavanni-backup-folder").read_bytes()
    assert home.client.post("/api/sample-data/enter").status_code == 200
    mode = {"X-Chavanni-Data-Mode": "sample"}
    for res in (
        home.client.put(ENCRYPTION, json={"passphrase": NEW_PASS}, headers=mode),
        home.client.delete(ENCRYPTION, headers=mode),
        home.client.delete(PLAIN_COPIES, headers=mode),
        home.client.delete("/api/settings/statements", headers=mode),
    ):
        assert res.status_code == 400, res.text
    assert home.client.post("/api/sample-data/leave").status_code == 200
    assert statement.read_bytes() == b"real"
    assert (folder / ".chavanni-backup-folder").read_bytes() == marker
    assert home.backup()["status"] == "ok"


def test_opening_settings_does_not_read_whole_copies_every_time(
    home: Install, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home.encrypt()
    home.backup()
    home.status()
    reads: list[Path] = []
    real = backup_folders.file_sha256
    monkeypatch.setattr(backup_folders, "file_sha256", lambda p: reads.append(p) or real(p))
    assert home.status()["status"] == "ok"
    assert reads == []


def test_nightly_backup_does_not_download_the_copies_it_keeps(
    home: Install, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home.encrypt()
    today = date(2025, 1, 1)
    monkeypatch.setattr(jobs, "today_ist", lambda: today)
    for day in range(1, 8):
        today = date(2025, 1, day)
        home.backup()
    reads: list[str] = []
    real = backup_folders.file_sha256
    monkeypatch.setattr(backup_folders, "file_sha256", lambda p: reads.append(p.name) or real(p))
    today = date(2025, 1, 8)
    assert home.backup()["status"] == "ok"
    # Only the new copy, and the one that is checked before it is removed.
    assert set(reads) == {f"chavanni-2025-01-0{d}.chavanni-backup" for d in (1, 8)}
    assert not (folder / "daily" / "chavanni-2025-01-01.chavanni-backup").exists()


def test_damaged_unencrypted_copies_do_not_push_out_good_ones(
    home: Install, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    today = date(2025, 1, 1)
    monkeypatch.setattr(jobs, "today_ist", lambda: today)
    for day in range(1, 15):
        today = date(2025, 1, day)
        home.backup()
    good, *newer = sorted((folder / "daily").glob("*.db"))
    for path in newer:
        content = path.read_bytes()
        path.write_bytes(content[:-1] + bytes([content[-1] ^ 1]))
    today = date(2025, 1, 15)
    assert home.backup()["status"] == "ok"
    assert good.exists()


def test_a_good_encrypted_copy_is_not_remembered_as_damaged(
    home: Install, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home.encrypt()
    home.backup()
    write_metadata = backup_encryption.write_second_copy_metadata

    def settings_opened_first(*args, **kwargs) -> None:
        home.status()
        write_metadata(*args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(backup_encryption, "write_second_copy_metadata", settings_opened_first)
        second = home.backup()  # on the same day, so it replaces the first copy
    assert home.status()["file"] == second["file"]

    def unplugged(_path: Path) -> str:
        raise OSError("read error")

    os.utime(folder / "daily" / second["file"])  # so that it is checked again
    with monkeypatch.context() as patch:
        patch.setattr(backup_folders, "file_sha256", unplugged)
        assert home.status()["file"] != second["file"]
    assert home.status()["file"] == second["file"]


def test_importing_during_a_backup_does_not_stop_it(
    home: Install, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home.encrypt()
    name = hashlib.sha256(b"a statement").hexdigest()
    unfinished = home.cfg.imports_dir / f".{name[:12]}-abcd_123"
    unfinished.write_bytes(b"a statement")
    copy_database = fb._database_bytes

    def import_finishes(conn) -> bytes:
        unfinished.rename(home.cfg.imports_dir / name)
        return copy_database(conn)

    monkeypatch.setattr(fb, "_database_bytes", import_finishes)
    assert home.backup()["status"] == "ok"


@pytest.mark.parametrize("answer", ["enter", "turn off"])
def test_settings_stop_asking_once_the_passphrase_question_is_answered(
    home: Install, folder: Path, answer: str
) -> None:
    home.encrypt()
    home.backup()
    (home.cfg.config_dir / "master.key").unlink()
    assert home.backup()["status"] == "failed"
    assert "passphrase again" in home.status()["error"]
    if answer == "enter":
        home.encrypt()
    else:
        assert home.client.delete(ENCRYPTION).status_code == 200
    status = home.status()
    assert (status["status"], status["error"]) == ("ok", None)
    assert "backup_second_failed" not in home.health_codes()


def test_a_damaged_encrypted_copy_is_not_shown_as_the_last_good_one(
    home: Install, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home.encrypt()
    today = today_ist() - timedelta(days=1)
    monkeypatch.setattr(jobs, "today_ist", lambda: today)
    first = home.backup()
    today += timedelta(days=1)
    second = home.backup()
    assert home.status()["file"] == second["file"] != first["file"]

    newest = folder / "daily" / second["file"]
    content = newest.read_bytes()
    newest.write_bytes(content[:-1] + bytes([content[-1] ^ 1]))
    for monthly in (folder / "monthly").iterdir():
        monthly.unlink()
    assert home.status()["file"] == first["file"]


@pytest.mark.parametrize("encrypted", [False, True])
def test_a_drive_that_vanishes_during_a_backup_is_not_written_to_or_marked(
    home: Install, folder: Path, monkeypatch: pytest.MonkeyPatch, encrypted: bool
) -> None:
    if encrypted:
        home.encrypt()
    real = jobs.encryption_state

    def unplug(*args):
        # An unmounted drive can leave its empty mount point behind, on the computer's own disk.
        state = real(*args)
        shutil.rmtree(folder)
        folder.mkdir()
        return state

    monkeypatch.setattr(jobs, "encryption_state", unplug)
    assert home.backup()["status"] == "failed"
    assert not (folder / ".chavanni-backup-folder").exists()
    if encrypted:
        assert _copies(folder) == set()


def test_two_drives_used_in_turn_ask_for_a_new_passphrase_once_each(
    tmp_path: Path, home: Install, folder: Path
) -> None:
    # Both drives appear at the same path, as they do when they have the same name.
    home.encrypt()
    home.backup()
    shelf = tmp_path / "on-the-shelf"
    folder.rename(shelf)
    folder.mkdir()
    home.use_folder(folder)
    home.encrypt(NEW_PASS)
    assert home.backup()["status"] == "ok"

    def swap() -> None:
        folder.rename(tmp_path / "swap")
        shelf.rename(folder)
        (tmp_path / "swap").rename(shelf)

    swap()
    assert home.backup()["status"] == "failed"
    home.encrypt(NEW_PASS)
    for _ in range(3):
        assert home.backup()["status"] == "ok"
        swap()


def test_a_badly_copied_monthly_file_is_reported_and_not_kept(
    home: Install, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home.encrypt()

    def cut_short(src, out, _size) -> None:
        out.write(src.read()[:-1])

    with monkeypatch.context() as patch:
        patch.setattr(backup_encryption.shutil, "copyfileobj", cut_short)
        summary = home.backup()
    assert summary["status"] == "failed" and "not copied correctly" in summary["error"]
    assert list((folder / "monthly").iterdir()) == []
    assert home.backup()["status"] == "ok"
    assert len(_copies(folder / "monthly")) == 1


_RUN_AS_SCHEDULER = """
import json, resource, sys
from chavanni.core.clock import today_ist
from chavanni.core.config import Config
from chavanni.core.jobs import run_job
second = run_job(Config.load(), "backup").summary["second_backup"]
peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
print(json.dumps({"second": second, "peak_mb": peak / (1 << 20 if sys.platform == "darwin" else 1 << 10)}))
"""


def test_a_separate_scheduler_process_encrypts_without_holding_statements_in_memory(
    home: Install, folder: Path
) -> None:
    # Docker, systemd and the desktop apps run backups outside the web process, some of them on
    # machines with little memory. An out-of-memory kill there would repeat at every start.
    home.encrypt()
    env = {
        **os.environ,
        "CHAVANNI_DATA_DIR": str(home.cfg.data_dir),
        "CHAVANNI_CONFIG_DIR": str(home.cfg.config_dir),
    }

    def run() -> dict:
        out = subprocess.run(
            [sys.executable, "-c", _RUN_AS_SCHEDULER],
            env=env,
            capture_output=True,
            text=True,
            check=True,
        )
        return json.loads(out.stdout.splitlines()[-1])

    small = run()
    assert small["second"]["status"] == "ok"
    for i in range(6):
        with (home.cfg.imports_dir / f"{i:064x}").open("wb") as fh:
            fh.truncate(25 * 1024 * 1024)
    large = run()
    assert large["second"]["status"] == "ok"
    assert large["second"]["size_bytes"] > 150 * 1024 * 1024
    assert large["peak_mb"] - small["peak_mb"] < 50
