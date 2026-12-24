"""The optional second backup folder, its marker, copy metadata and safe cleanup (issue #33).

A mounted drive that is not mounted leaves an empty mount-point directory on the same disk behind.
Chavanni marks a second backup folder in Settings only when the user saves the folder and confirms
it; the marker carries this installation's id. A backup never creates a marker: from then on a
missing marker is always a failure, whatever filesystem the folder is on. Another installation's
folder is refused unless the user explicitly chooses to use it for this installation, and copies
of the other installation are left untouched.
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import logging
import os
import re
import stat
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

from chavanni.core.install_kind import restore_command
from chavanni.core.installation import installation_id
from chavanni.core.permissions import PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, open_private_lock_file

if TYPE_CHECKING:
    from chavanni.core.config import Config

log = logging.getLogger(__name__)

MARKER_FILENAME = ".chavanni-backup-folder"
MARKER_FORMAT = 1
# Written while copies in the folder are encrypted. Versions without encryption do not know this
# format and stop, instead of putting readable copies beside the encrypted ones.
MARKER_FORMAT_ENCRYPTED = 2
COPY_META_SUFFIX = ".chavanni-copy.json"
COPY_META_FORMAT = 1
SECOND_DAILY_RE = re.compile(r"^chavanni-(\d{4}-\d{2}-\d{2})(?:-\d+)?\.db$")
SECOND_MONTHLY_RE = re.compile(r"^chavanni-(\d{4}-\d{2})(?:-\d+)?\.db$")
# A statement still being saved in imports/ (`statement_files.store_statement`).
STATEMENT_TEMP_RE = re.compile(r"^\.[0-9a-f]{12}-[a-z0-9_]{8}$")
ENCRYPTED_COPY_EXTENSION = ".chavanni-backup"
ENCRYPTED_DAILY_RE = re.compile(r"^chavanni-(\d{4}-\d{2}-\d{2})(?:-\d+)?\.chavanni-backup$")
ENCRYPTED_MONTHLY_RE = re.compile(r"^chavanni-(\d{4}-\d{2})(?:-\d+)?\.chavanni-backup$")
SECOND_DAILY_BASE_RE = re.compile(r"^chavanni-(\d{4}-\d{2}-\d{2})\.db$")
SECOND_MONTHLY_BASE_RE = re.compile(r"^chavanni-(\d{4}-\d{2})\.db$")
ALLOWED_BACKUP_KINDS = frozenset(
    {"daily", "monthly", "pre-migration", "pre-upgrade", "pre-restore"}
)


class SecondBackupError(RuntimeError):
    """The second backup folder is missing, unavailable, or not ours."""


class SecondBackupConfirmRequired(SecondBackupError):
    """Saving this folder needs the user's explicit confirmation to mark/claim it."""


class BackupBusyError(RuntimeError):
    """A backup is running, so the files it reads or writes must not be changed now."""


@contextmanager
def no_backup_running(config: Config) -> Iterator[None]:
    """Hold the backup job's own lock, so a running backup never sees a half-made change."""
    config.ensure_dirs()
    fh = open_private_lock_file(config.locks_dir / "backup.lock", "w")
    try:
        try:
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise BackupBusyError("A backup is running. Try again when it has finished.") from exc
        yield
    finally:
        fh.close()


def marker_path(folder: Path) -> Path:
    return folder / MARKER_FILENAME


def read_marker(folder: Path) -> dict[str, Any] | None:
    marker = marker_path(folder)
    try:
        if marker.is_symlink() or not marker.is_file():
            return None
        raw = marker.read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, ValueError, UnicodeDecodeError):
        return None
    if (
        not isinstance(data, dict)
        or data.get("format") not in (MARKER_FORMAT, MARKER_FORMAT_ENCRYPTED)
        or data.get("app") != "chavanni"
        or not isinstance(data.get("installation_id"), str)
    ):
        return None
    if data["format"] == MARKER_FORMAT_ENCRYPTED and not isinstance(data.get("encryption_id"), str):
        return None
    return data


def marker_encryption_id(folder: Path) -> str | None:
    """The id of the passphrase this folder's copies use, or None when they are not encrypted."""
    info = read_marker(folder)
    if info is None or info["format"] != MARKER_FORMAT_ENCRYPTED:
        return None
    return str(info["encryption_id"])


def write_marker(folder: Path, install_id: str, *, encryption_id: str | None = None) -> None:
    """Write/refresh the folder marker, saying whether copies in it are encrypted."""
    payload: dict[str, object] = {
        "format": MARKER_FORMAT if encryption_id is None else MARKER_FORMAT_ENCRYPTED,
        "app": "chavanni",
        "installation_id": install_id,
        "created_at": datetime.now(UTC).isoformat(),
    }
    if encryption_id is not None:
        payload["encryption_id"] = encryption_id
    target = marker_path(folder)
    tmp = folder / f".{MARKER_FILENAME}.{os.getpid()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, PRIVATE_FILE_MODE)
    try:
        os.write(fd, (json.dumps(payload, sort_keys=True) + "\n").encode("utf-8"))
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp, target)
    fsync_dir(folder)


def marker_problem(folder: Path, config: Config) -> str | None:
    """Why the folder is not ready for this installation, or None when its marker matches."""
    try:
        st = folder.stat()
    except FileNotFoundError:
        return f"The second backup folder {folder} does not exist."
    except OSError as exc:
        return f"The second backup folder {folder} cannot be read ({exc.strerror or exc})."
    if not stat.S_ISDIR(st.st_mode):
        return f"The second backup location {folder} is not a folder."
    marker = marker_path(folder)
    if not marker.exists() and not marker.is_symlink():
        return (
            f"{folder} has no Chavanni marker file ({MARKER_FILENAME}). If this is a new or newly "
            "mounted drive, save the second backup folder in Settings again and confirm to mark it."
        )
    info = read_marker(folder)
    if info is None:
        return (
            f"{folder} contains {MARKER_FILENAME}, but it is not a valid Chavanni marker. Save the "
            "setting again to mark this folder."
        )
    if info["installation_id"] != installation_id(config):
        return (
            f"{folder} belongs to another Chavanni installation. Backups in it are left untouched; "
            "use 'Use this folder for this installation' in Settings to mark it for this one."
        )
    return None


def ensure_second_folder_ready(folder: Path, config: Config) -> None:
    problem = marker_problem(folder, config)
    if problem:
        raise SecondBackupError(problem)


def _folder_on_same_drive(folder: Path, config: Config) -> bool:
    try:
        return folder.stat().st_dev == config.data_dir.stat().st_dev
    except OSError:
        return False


def configure_second_backup_folder(
    config: Config, value: str, *, confirm: bool, encryption_id: str | None = None
) -> tuple[str, str | None]:
    """Validate a setting save and mark the folder only when the user explicitly confirms it.

    `encryption_id` is the saved backup passphrase's id. A folder already marked as encrypted keeps
    its own id: if that is not the saved passphrase's, its backups ask for the passphrase again.
    """
    from pathlib import Path as _Path

    if config.sample_mode:
        raise SecondBackupError("Not available with sample data.")
    text = str(value).strip()
    if not text:
        return "", None
    path = _Path(text).expanduser()
    if not path.is_absolute():
        raise SecondBackupError("The second backup folder must be an absolute path.")
    try:
        resolved = path.resolve()
        data_root = config.data_dir.resolve()
        config_root = config.config_dir.resolve()
    except OSError as exc:
        raise SecondBackupError(f"Could not check the folder {path} ({exc}).") from exc
    forbidden = [
        data_root,
        config_root,
        config.backups_dir.resolve(),
        config.imports_dir.resolve(),
        config.locks_dir.resolve(),
    ]
    if resolved in forbidden or resolved.is_relative_to(data_root) or resolved.is_relative_to(
        config_root
    ):
        raise SecondBackupError(
            "The second backup folder cannot be the data folder, the config folder, the backups "
            "folders or anything inside them. Choose a separate folder or mounted drive."
        )
    warning: str | None = None
    if not path.exists():
        warning = (
            f"The folder {path} does not exist yet. It is saved, but backups will warn until it is "
            "mounted/created and you save this setting again to mark it."
        )
        return str(path), warning
    if not path.is_dir():
        raise SecondBackupError(f"The second backup location {path} is not a folder.")
    now_id = installation_id(config)
    marker = marker_path(path)
    info = read_marker(path)
    keep_id = marker_encryption_id(path) or encryption_id
    try:
        if marker.exists() or marker.is_symlink():
            if info is None:
                if not confirm:
                    raise SecondBackupConfirmRequired(
                        f"{path} contains {MARKER_FILENAME}, but it is not a valid Chavanni marker. "
                        "Confirm to mark this folder for this installation."
                    )
                write_marker(path, now_id, encryption_id=keep_id)
            elif info["installation_id"] != now_id:
                if not confirm:
                    raise SecondBackupConfirmRequired(
                        f"{path} belongs to another Chavanni installation. Its copies will be kept. "
                        "Choose 'Use this folder for this installation' to mark it for this installation."
                    )
                write_marker(path, now_id, encryption_id=keep_id)
            elif keep_id != marker_encryption_id(path):
                write_marker(path, now_id, encryption_id=keep_id)
        else:
            if not confirm:
                raise SecondBackupConfirmRequired(
                    f"{path} has no Chavanni marker. Confirm to mark this folder for this installation "
                    f"(saving the setting again later also marks a new drive)."
                )
            write_marker(path, now_id, encryption_id=keep_id)
    except OSError as exc:
        raise SecondBackupError(
            f"Could not write the Chavanni marker file in {path}: {exc.strerror or exc}. "
            "Check that the folder is writable."
        ) from exc
    if _folder_on_same_drive(path, config):
        warning = (
            f"The second backup folder {path} is on the same disk/drive as the data folder, so one "
            "disk failure would lose both copies. A separate mounted drive is safer."
        )
    return str(path), warning


def ensure_second_subdir(folder: Path, name: str, config: Config) -> Path:
    """Create a kind subfolder only while the folder still carries this install's marker."""
    ensure_second_folder_ready(folder, config)
    dest = folder / name
    if dest.exists():
        if not dest.is_dir() or dest.is_symlink():
            raise SecondBackupError(f"{dest} is not a folder.")
        return dest
    try:
        dest.mkdir(mode=PRIVATE_DIR_MODE)
    except FileExistsError:
        pass
    try:
        os.chmod(dest, PRIVATE_DIR_MODE)
    except OSError:
        pass
    ensure_second_folder_ready(folder, config)
    return dest


def fsync_dir(path: Path) -> None:
    try:
        fd = os.open(path, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def copy_meta_path(db_path: Path) -> Path:
    return db_path.with_name(db_path.name + COPY_META_SUFFIX)


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def write_second_copy_metadata(
    db_path: Path,
    install_id: str,
    kind: str,
    date_label: str | None = None,
    *,
    encryption_id: str | None = None,
) -> None:
    """Record that this installation wrote `db_path`, with its content hash."""
    if date_label is None:
        m = SECOND_DAILY_RE.match(db_path.name)
        date_label = m.group(1) if m else db_path.stem.removeprefix("chavanni-")
    payload: dict[str, object] = {
        "format": COPY_META_FORMAT,
        "installation_id": install_id,
        "kind": kind,
        "date": date_label,
        "name": db_path.name,
        "size": db_path.stat().st_size,
        "sha256": file_sha256(db_path),
        "written_at": datetime.now(UTC).isoformat(),
    }
    if encryption_id is not None:
        payload["encryption_id"] = encryption_id
    meta = copy_meta_path(db_path)
    tmp = meta.with_name(f".{meta.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, PRIVATE_FILE_MODE)
    try:
        os.write(fd, (json.dumps(payload, sort_keys=True) + "\n").encode("utf-8"))
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp, meta)
    fsync_dir(db_path.parent)


def read_second_copy_metadata(db_path: Path) -> dict[str, Any] | None:
    meta = copy_meta_path(db_path)
    try:
        if meta.is_symlink() or not meta.is_file():
            return None
        data = json.loads(meta.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeDecodeError):
        return None
    if (
        not isinstance(data, dict)
        or data.get("format") != COPY_META_FORMAT
        or not isinstance(data.get("installation_id"), str)
        or not isinstance(data.get("sha256"), str)
        or data.get("name") != db_path.name
    ):
        return None
    return data


def looks_own(db_path: Path, install_id: str) -> bool:
    """Whether metadata and size say this installation wrote the file, without reading it."""
    info = read_second_copy_metadata(db_path)
    try:
        return (
            info is not None
            and info["installation_id"] == install_id
            and info.get("size") == db_path.stat().st_size
        )
    except OSError:
        return False


def is_own_second_copy(db_path: Path, install_id: str) -> bool:
    if not looks_own(db_path, install_id):
        return False
    info = read_second_copy_metadata(db_path)
    try:
        return info is not None and file_sha256(db_path) == info["sha256"]
    except OSError:
        return False


def choose_copy_path(
    subdir: Path, date_label: str, install_id: str, extension: str = ".db"
) -> Path:
    """Where to write a copy: never over a file this installation did not write."""
    base = subdir / f"chavanni-{date_label}{extension}"
    if not base.exists() or is_own_second_copy(base, install_id):
        return base
    n = 2
    while True:
        candidate = subdir / f"chavanni-{date_label}-{n}{extension}"
        if not candidate.exists():
            return candidate
        if is_own_second_copy(candidate, install_id):
            return candidate
        n += 1


def write_second_copy(
    conn: Any,
    folder: Path,
    config: Config,
    install_id: str,
    kind: str,
    date_label: str,
    writer: Callable[..., int],
) -> Path:
    """Write one checked copy to the second folder under a name this app owns."""
    if config.sample_mode:
        raise SecondBackupError("Not available with sample data.")
    ensure_second_folder_ready(folder, config)
    subdir = ensure_second_subdir(folder, kind, config)
    dest = choose_copy_path(subdir, date_label, install_id)
    writer(conn, dest)
    write_second_copy_metadata(dest, install_id, kind, date_label)
    return dest


def prune_own_copies(
    directory: Path,
    pattern: re.Pattern[str],
    keep: int,
    install_id: str,
    *,
    check_kept: bool = True,
) -> list[Path]:
    """Remove old copies only when this app wrote them (matching metadata and content hash).

    A damaged copy does not count towards `keep`. With `check_kept=False` only the copies about to
    be removed are read in full, so a cloud drive does not have to download the others every night.
    Then a copy damaged without a change in size still counts, which can cost older copies but
    never the one just written.
    """
    counts = is_own_second_copy if check_kept else looks_own
    removed: list[Path] = []
    try:
        candidates = sorted(
            (
                p
                for p in directory.iterdir()
                if p.is_file()
                and not p.is_symlink()
                and pattern.match(p.name)
                and counts(p, install_id)
            ),
            key=lambda p: p.name,
            reverse=True,
        )
    except OSError:
        return removed
    for old in candidates[keep:]:
        if not check_kept and not is_own_second_copy(old, install_id):
            continue
        try:
            old.unlink()
            copy_meta_path(old).unlink(missing_ok=True)
            removed.append(old)
        except OSError:
            pass
    return removed


def list_backup_files(config: Config) -> list[dict[str, object]]:
    """Every backup Settings lists, including pre-migration and pre-restore bundles.

    A pre-restore bundle is one folder holding its database, master key, config and statements;
    its restore command brings all of it back.
    """
    backups_dir = Path(config.backups_dir)
    entries: list[dict[str, object]] = []

    def add(
        path: Path,
        kind: str,
        *,
        name: str | None = None,
        verified: bool = True,
        is_bundle: bool = False,
        command_path: Path | None = None,
        size_bytes: int | None = None,
        modified_at: str | None = None,
        mtime_ns: int | None = None,
    ) -> None:
        try:
            st = path.stat()
        except OSError:
            return
        restore_path = command_path if command_path is not None else path
        entries.append(
            {
                "name": name or path.name,
                "kind": kind,
                "size_bytes": size_bytes if size_bytes is not None else st.st_size,
                "modified_at": modified_at
                or datetime.fromtimestamp(st.st_mtime, tz=UTC).isoformat(),
                "path": str(path),
                "restore_command": (
                    restore_command(restore_path)
                    if verified and restore_path is not None
                    else None
                ),
                "verified": verified,
                "is_bundle": is_bundle,
                "_mtime_ns": mtime_ns if mtime_ns is not None else st.st_mtime_ns,
            }
        )

    for kind in ("daily", "monthly"):
        folder = backups_dir / kind
        try:
            paths = sorted(folder.glob("chavanni-*.db"), reverse=True)
        except OSError:
            paths = []
        for path in paths:
            if path.is_file() and not path.is_symlink():
                add(path, kind)
    pre_migration = backups_dir / "pre-migration"
    try:
        for path in sorted(pre_migration.glob("*.db"), reverse=True):
            if path.is_file() and not path.is_symlink():
                add(path, "pre-migration")
    except OSError:
        pass
    pre_upgrade = backups_dir / "pre-upgrade"
    try:
        for path in sorted(pre_upgrade.glob("*.db"), reverse=True):
            if path.is_file() and not path.is_symlink():
                add(path, "pre-upgrade")
    except OSError:
        pass
    pre_restore = backups_dir / "pre-restore"
    try:
        items = sorted(pre_restore.iterdir(), key=lambda p: p.name, reverse=True)
    except OSError:
        items = []
    for item in items:
        if item.name.startswith("."):
            continue
        if item.is_dir() and not item.is_symlink():
            db_file = item / "chavanni.db"
            # Without a database there is nothing to restore, but the old key or statements saved
            # here still have to be findable.
            has_db = db_file.is_file() and not db_file.is_symlink()
            if not has_db and not (item / "bundle.json").is_file():
                continue
            manifest: dict[str, Any] = {}
            try:
                manifest_file = item / "bundle.json"
                if manifest_file.is_file() and not manifest_file.is_symlink():
                    loaded = json.loads(manifest_file.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        manifest = loaded
            except (OSError, ValueError):
                manifest = {}
            verified = (
                has_db
                and bool(manifest.get("verified", True))
                and "-unverified" not in item.name
            )
            total = 0
            for dirpath, _dirs, files in os.walk(item):
                for fname in files:
                    try:
                        p = Path(dirpath) / fname
                        if p.is_file() and not p.is_symlink():
                            total += p.stat().st_size
                    except OSError:
                        pass
            try:
                st = item.stat()
            except OSError:
                continue
            add(
                item,
                "pre-restore",
                name=item.name,
                verified=verified,
                is_bundle=True,
                size_bytes=total,
                modified_at=datetime.fromtimestamp(st.st_mtime, tz=UTC).isoformat(),
                mtime_ns=st.st_mtime_ns,
            )
        elif item.is_file() and item.suffix == ".db":
            verified = "-unverified" not in item.name
            add(item, "pre-restore", verified=verified, is_bundle=False)
    entries.sort(key=lambda e: (str(e["modified_at"]), int(e["_mtime_ns"])), reverse=True)
    for entry in entries:
        entry.pop("_mtime_ns", None)
    return entries


def resolve_backup_entry(config: Config, kind: str, name: str) -> tuple[Path, bool]:
    """Resolve one verified local backup entry by `(kind, name)`, refusing traversal or symlinks."""
    from chavanni.core.db.restore import RestoreError

    if kind not in ALLOWED_BACKUP_KINDS:
        raise RestoreError(f"Unknown backup tier '{kind}'. Nothing was changed.")
    if (
        not isinstance(name, str)
        or not name
        or "\x00" in name
        or "/" in name
        or "\\" in name
        or name in (".", "..")
        or name.startswith(".")
    ):
        raise RestoreError("Invalid backup file name. Nothing was changed.")
    backups_dir = Path(config.backups_dir)
    kind_dir = backups_dir / kind
    if kind_dir.is_symlink() or not kind_dir.is_dir():
        raise RestoreError(f"Backup '{name}' was not found. Nothing was changed.")
    candidate = kind_dir / name
    if candidate.is_symlink():
        raise RestoreError(
            f"Backup '{name}' is a symbolic link and cannot be restored. Nothing was changed."
        )
    try:
        resolved_root = kind_dir.resolve()
        resolved_candidate = candidate.resolve()
    except OSError as exc:
        raise RestoreError(f"Could not inspect backup '{name}' ({exc}). Nothing was changed.") from exc
    if resolved_candidate.parent != resolved_root or resolved_candidate.name != name:
        raise RestoreError("Invalid backup path. Nothing was changed.")
    if not candidate.exists():
        raise RestoreError(f"Backup '{name}' was not found. Nothing was changed.")

    matched: dict[str, object] | None = None
    for entry in list_backup_files(config):
        if entry["kind"] == kind and entry["name"] == name:
            matched = entry
            break
    if matched is None:
        raise RestoreError(f"Backup '{name}' is not a restorable backup entry. Nothing was changed.")
    if not bool(matched.get("verified", False)):
        raise RestoreError(
            f"Backup '{name}' is unverified and cannot be restored in-app. Nothing was changed."
        )
    return candidate, bool(matched.get("is_bundle", False))
