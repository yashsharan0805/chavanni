"""Passphrase-encrypted copies in the second backup folder (issue #209).

The second folder is often a cloud drive or a USB disk, so its copies can be encrypted with a
passphrase the user chooses. An encrypted copy is an ordinary full backup (`db/full_backup.py`): it
restores on a new computer with the passphrase alone.

Whether to encrypt is recorded in two places, and either one is enough:

* the passphrase, in the encrypted `secrets` table;
* the folder's marker file, with the id of the passphrase in use.

Restoring an older database takes the first one away, and a ledger archive imported on another
computer brings the folder's path without it. The marker still says "encrypted", so the backup
fails and asks for the passphrase instead of quietly writing readable copies. Only turning
encryption off in Settings clears both.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import tempfile
import time
import uuid
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import TYPE_CHECKING

from cryptography.exceptions import InvalidTag

from chavanni.core.backup_folders import (
    ENCRYPTED_COPY_EXTENSION,
    ENCRYPTED_DAILY_RE,
    ENCRYPTED_MONTHLY_RE,
    MARKER_FORMAT,
    SECOND_DAILY_RE,
    SECOND_MONTHLY_RE,
    SecondBackupError,
    choose_copy_path,
    copy_meta_path,
    ensure_second_folder_ready,
    ensure_second_subdir,
    file_sha256,
    fsync_dir,
    is_own_second_copy,
    looks_own,
    marker_encryption_id,
    no_backup_running,
    prune_own_copies,
    read_marker,
    read_second_copy_metadata,
    write_marker,
    write_second_copy_metadata,
)
from chavanni.core.installation import installation_id
from chavanni.core.permissions import PRIVATE_FILE_MODE
from chavanni.core.secrets import (
    SecretKeyError,
    delete_secret,
    ensure_master_key,
    get_secret,
    master_key_path,
    set_secret,
)

if TYPE_CHECKING:
    from chavanni.core.config import Config

PASSPHRASE_SECRET = "backup_encryption.passphrase"
# An encrypted copy holds every saved statement and never deduplicates in a cloud drive, so fewer
# are kept than of the plain database copies.
ENCRYPTED_DAILY_KEEP = 7
ENCRYPTED_MONTHLY_KEEP = 3
_PLAIN_TEMP_RE = re.compile(
    r"^\.chavanni-\d{4}-\d{2}(-\d{2})?(-\d+)?\.db\..+\.tmp(-wal|-shm|-journal)?$"
)
_ENCRYPTED_TEMP_RE = re.compile(
    r"^\.chavanni-\d{4}-\d{2}(-\d{2})?(-\d+)?" + re.escape(ENCRYPTED_COPY_EXTENSION) + r"\..+\.tmp$"
)
_TEMP_MAX_AGE_SECONDS = 24 * 60 * 60
_ENTER_AGAIN = (
    "Enter the backup passphrase again in Settings. Until then no copy is written to this folder."
)


@dataclass(frozen=True, slots=True)
class EncryptionState:
    """Whether copies must be encrypted, and why they cannot be right now."""

    enabled: bool
    problem: str | None = None
    encryption_id: str | None = None
    passphrase: str | None = field(default=None, repr=False)


def _second_folder(conn: sqlite3.Connection) -> Path | None:
    row = conn.execute("SELECT value FROM app_settings WHERE key = 'backup_second_dir'").fetchone()
    text = str(row[0] or "").strip() if row is not None else ""
    return Path(text) if text else None


def encryption_state(
    conn: sqlite3.Connection, config: Config, folder: Path | None
) -> EncryptionState:
    """Combine the saved passphrase with what the folder's marker says."""
    if config.sample_mode:
        return EncryptionState(enabled=False)
    folder_id = marker_encryption_id(folder) if folder is not None else None
    try:
        stored = get_secret(conn, config, PASSPHRASE_SECRET)
    except SecretKeyError:
        return EncryptionState(
            True,
            "The saved backup passphrase could not be read: the master key at "
            f"{master_key_path(config)} is missing or can't be used. {_ENTER_AGAIN}",
            folder_id,
        )
    except InvalidTag:
        return EncryptionState(
            True,
            "The saved backup passphrase could not be read with this computer's master key. "
            + _ENTER_AGAIN,
            folder_id,
        )
    if stored is None:
        if folder_id is None:
            return EncryptionState(enabled=False)
        return EncryptionState(
            True,
            "Copies in this folder are encrypted, but this installation has no backup passphrase. "
            + _ENTER_AGAIN,
            folder_id,
        )
    try:
        data = json.loads(stored)
        encryption_id, passphrase = str(data["id"]), str(data["passphrase"])
    except (ValueError, KeyError, TypeError):
        return EncryptionState(
            True, f"The saved backup passphrase is damaged. {_ENTER_AGAIN}", folder_id
        )
    if folder_id is not None and folder_id != encryption_id:
        return EncryptionState(
            True,
            "The saved backup passphrase is not the last one set for this folder, for example "
            f"because an older backup was restored. {_ENTER_AGAIN}",
            encryption_id,
        )
    return EncryptionState(True, None, encryption_id, passphrase)


def _require_folder(conn: sqlite3.Connection, config: Config) -> Path:
    if config.sample_mode:
        raise SecondBackupError("Not available with sample data.")
    folder = _second_folder(conn)
    if folder is None:
        raise SecondBackupError("Save a second backup folder first.")
    ensure_second_folder_ready(folder, config)
    return folder


def enable_encryption(conn: sqlite3.Connection, config: Config, passphrase: str) -> None:
    """Encrypt every later copy with `passphrase`. Copies already in the folder are not changed."""
    from chavanni.core.db.full_backup import check_passphrase

    check_passphrase(passphrase)
    folder = _require_folder(conn, config)
    with no_backup_running(config):
        ensure_master_key(config)
        # The same passphrase keeps its id, so drives used in turn ask for it only once each.
        saved = encryption_state(conn, config, None)
        encryption_id = saved.encryption_id if saved.passphrase == passphrase else None
        encryption_id = encryption_id or uuid.uuid4().hex
        # The marker first: if saving the passphrase then fails, backups stop and ask for it.
        write_marker(folder, installation_id(config), encryption_id=encryption_id)
        set_secret(
            conn,
            config,
            PASSPHRASE_SECRET,
            json.dumps({"id": encryption_id, "passphrase": passphrase}),
        )


def disable_encryption(conn: sqlite3.Connection, config: Config) -> None:
    """Write plain copies again. Encrypted copies stay and still need their passphrase."""
    if config.sample_mode:
        raise SecondBackupError("Not available with sample data.")
    folder = _second_folder(conn)
    if folder is not None:
        ensure_second_folder_ready(folder, config)
    with no_backup_running(config):
        if folder is not None:
            write_marker(folder, installation_id(config))
        delete_secret(conn, PASSPHRASE_SECRET)


def _remove_old_temp_files(directory: Path) -> None:
    """Remove unfinished copies, readable or encrypted, left by a backup that was killed."""
    limit = time.time() - _TEMP_MAX_AGE_SECONDS
    for path in directory.iterdir():
        try:
            if (
                (_ENCRYPTED_TEMP_RE.match(path.name) or _PLAIN_TEMP_RE.match(path.name))
                and path.is_file()
                and not path.is_symlink()
                and path.stat().st_mtime < limit
            ):
                path.unlink()
        except OSError:
            continue


def _copy_file(source: Path, destination: Path, sha256: str) -> None:
    fd, name = tempfile.mkstemp(
        dir=destination.parent, prefix=f".{destination.name}.", suffix=".tmp"
    )
    tmp = Path(name)
    try:
        with os.fdopen(fd, "wb") as out, source.open("rb") as src:
            shutil.copyfileobj(src, out, 1 << 20)
            out.flush()
            os.fsync(out.fileno())
        os.chmod(tmp, PRIVATE_FILE_MODE)
        if file_sha256(tmp) != sha256:
            raise SecondBackupError(f"{destination.name} was not copied correctly.")
        os.replace(tmp, destination)
        fsync_dir(destination.parent)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def write_encrypted_copies(
    conn: sqlite3.Connection, folder: Path, config: Config, state: EncryptionState, today: date
) -> tuple[Path, Path]:
    """Write today's encrypted copy, and this month's if there is none yet. Returns both paths."""
    from chavanni.core.db.full_backup import create_full_backup_file

    if state.problem is not None or state.passphrase is None or state.encryption_id is None:
        raise SecondBackupError(state.problem or _ENTER_AGAIN)
    install_id = installation_id(config)
    marker = read_marker(folder)
    if marker is None or marker["installation_id"] != install_id:
        # A backup never marks a folder: the drive may be gone, leaving an empty mount point.
        raise SecondBackupError(f"The second backup folder {folder} is no longer available.")
    if marker["format"] == MARKER_FORMAT:
        # Saved for another folder, or marked again by an older version of Chavanni.
        write_marker(folder, install_id, encryption_id=state.encryption_id)
    daily_dir = ensure_second_subdir(folder, "daily", config)
    monthly_dir = ensure_second_subdir(folder, "monthly", config)
    for directory in (daily_dir, monthly_dir):
        _remove_old_temp_files(directory)

    day, month = today.isoformat(), today.strftime("%Y-%m")
    daily = choose_copy_path(daily_dir, day, install_id, ENCRYPTED_COPY_EXTENSION)
    create_full_backup_file(config, conn, state.passphrase, daily, overwrite=True)
    write_second_copy_metadata(daily, install_id, "daily", day, encryption_id=state.encryption_id)

    # The folder can vanish between the two copies: check its marker again.
    ensure_second_folder_ready(folder, config)
    # Judged by metadata and size: reading it would make a cloud drive download it every night.
    # A changed passphrase replaces the month's copy, so the newest passphrase opens both.
    monthly = next(
        (
            path
            for path in monthly_dir.glob(f"chavanni-{month}*{ENCRYPTED_COPY_EXTENSION}")
            if looks_own(path, install_id)
            and (read_second_copy_metadata(path) or {}).get("encryption_id") == state.encryption_id
        ),
        None,
    )
    if monthly is None:
        monthly = choose_copy_path(monthly_dir, month, install_id, ENCRYPTED_COPY_EXTENSION)
        checked = read_second_copy_metadata(daily) or {}
        _copy_file(daily, monthly, str(checked.get("sha256")))
        write_second_copy_metadata(
            monthly, install_id, "monthly", month, encryption_id=state.encryption_id
        )
    prune_own_copies(
        daily_dir, ENCRYPTED_DAILY_RE, ENCRYPTED_DAILY_KEEP, install_id, check_kept=False
    )
    prune_own_copies(
        monthly_dir, ENCRYPTED_MONTHLY_RE, ENCRYPTED_MONTHLY_KEEP, install_id, check_kept=False
    )
    return daily, monthly


def _own_copies(folder: Path, install_id: str, *patterns: re.Pattern[str]) -> list[Path]:
    """This installation's copies by name and metadata only (their contents are not read)."""
    found: list[Path] = []
    for kind in ("daily", "monthly"):
        try:
            children = sorted((folder / kind).iterdir())
        except OSError:
            continue
        for path in children:
            if not any(p.match(path.name) for p in patterns) or path.is_symlink():
                continue
            info = read_second_copy_metadata(path)
            if info is not None and info["installation_id"] == install_id:
                found.append(path)
    return found


def _readable_files(folder: Path) -> list[Path]:
    """Every file named like an unencrypted copy, finished or not, whoever wrote it."""
    patterns = (SECOND_DAILY_RE, SECOND_MONTHLY_RE, _PLAIN_TEMP_RE)
    return [
        path
        for kind in ("daily", "monthly")
        if (folder / kind).is_dir()
        for path in sorted((folder / kind).iterdir())
        if any(p.match(path.name) for p in patterns) and path.is_file() and not path.is_symlink()
    ]


def has_plain_copies(folder: Path) -> bool:
    """Whether to warn about readable files, including ones Chavanni would not delete itself."""
    try:
        return bool(_readable_files(folder))
    except OSError:
        return False


def delete_plain_copies(conn: sqlite3.Connection, config: Config) -> tuple[int, int]:
    """Delete this installation's unencrypted copies, once a good encrypted one is in the folder.

    Returns how many copies were deleted, and how many readable files are still there because they
    could not be deleted or are not known to be Chavanni's.
    """
    folder = _require_folder(conn, config)
    install_id = installation_id(config)
    with no_backup_running(config):
        state = encryption_state(conn, config, folder)
        if not state.enabled or state.problem is not None:
            raise SecondBackupError(state.problem or "Turn on encryption first.")
        encrypted = [
            path
            for path in _own_copies(folder, install_id, ENCRYPTED_DAILY_RE, ENCRYPTED_MONTHLY_RE)
            if (read_second_copy_metadata(path) or {}).get("encryption_id") == state.encryption_id
        ]
        if not any(is_own_second_copy(path, install_id) for path in reversed(encrypted)):
            raise SecondBackupError(
                "There is no good encrypted copy in this folder yet. Run a backup first."
            )
        deleted = 0
        for path in _own_copies(folder, install_id, SECOND_DAILY_RE, SECOND_MONTHLY_RE):
            # A file changed since Chavanni wrote it is not ours to delete.
            if not is_own_second_copy(path, install_id):
                continue
            try:
                path.unlink()
                deleted += 1
                copy_meta_path(path).unlink(missing_ok=True)
            except OSError:
                continue
        for path in _readable_files(folder):
            # No backup is running, so an unfinished copy is left over from one that was killed.
            if _PLAIN_TEMP_RE.match(path.name):
                try:
                    path.unlink()
                except OSError:
                    continue
        return deleted, len(_readable_files(folder))
