"""Complete encrypted backup and restore (issue #33, review B fixes).

One file holds the SQLite database (copied with SQLite's online backup API into memory), the
32-byte master key, `config.toml`, the installation id and every raw statement under `imports/`
(including subfolders). It is protected by a passphrase: scrypt derives a 256-bit key from the
passphrase and salt, and the payload is written as authenticated AES-GCM chunks whose AAD binds
the header, chunk number and final marker. Nothing plaintext is written to disk while making the
file, and a new backup is read back through the same checks the restore uses before it is reported
as written.

Making a file and reading it back are streamed. The scheduler does this on small machines too, so
memory use follows the size of the database, not the size of every saved statement together. A
restore decrypts in chunks but holds the statements in memory until they are put in place.
"""

from __future__ import annotations

import hashlib
import hmac
import io
import json
import os
import sqlite3
import struct
import tarfile
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import IO

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

from chavanni.core.backup_folders import STATEMENT_TEMP_RE, write_second_copy_metadata
from chavanni.core.config import Config, ConfigError, validate_config_toml_bytes
from chavanni.core.db.atomic_restore import (
    StateToInstall,
    install_state_atomically,
    recover_restore_journal,
    safe_import_relpath,
    validate_db_bytes,
)
from chavanni.core.db.backup import BackupError, fsync_dir, integrity_problems, run_backup
from chavanni.core.db.restore import DatabaseAccessLock, RestoreError
from chavanni.core.installation import installation_id
from chavanni.core.permissions import PRIVATE_FILE_MODE
from chavanni.core.secrets import SecretKeyError, load_master_key, master_key_path

FULL_BACKUP_MAGIC = b"CHAVANNI-ENC-V1\n"
FULL_BACKUP_FORMAT = "chavanni-full-backup"
FULL_BACKUP_FORMAT_VERSION = 1
FULL_BACKUP_EXTENSION = ".chavanni-backup"
MIN_PASSPHRASE_LENGTH = 12
SCRYPT_N = 2**15
SCRYPT_R = 8
SCRYPT_P = 1
SALT_BYTES = 16
CHUNK_SIZE = 64 * 1024
MAX_TAR_PAYLOAD_BYTES = 2 * 1024 * 1024 * 1024
_VERIFIER_BYTES = 32
_FIXED_HEADER = struct.Struct(">16sIIII")  # salt, n, r, p, chunk_size
_FIXED_HEADER_SIZE = len(FULL_BACKUP_MAGIC) + _FIXED_HEADER.size + _VERIFIER_BYTES
_RECORD_HEADER = struct.Struct(">BQI")  # kind (0 data, 1 end), index, ciphertext length
_ALLOWED_PLAIN = frozenset(
    {"manifest.json", "chavanni.db", "master.key", "config.toml", "installation_id"}
)


class PassphraseError(ValueError):
    """The passphrase is missing, too short or not encodable (never includes the passphrase)."""


@dataclass(frozen=True, slots=True)
class FullRestoreResult:
    source: Path
    source_version: int
    restored_version: int
    saved_current: Path | None
    saved_current_verified: bool
    master_key_restored: bool
    statements_restored: int
    config_restored: bool
    saved_master_key: Path | None
    saved_config: Path | None


@dataclass(frozen=True, slots=True)
class FullBackupContents:
    manifest: dict[str, object]
    db_bytes: bytes
    master_key: bytes | None
    config_toml: bytes | None
    installation_id: bytes | None
    imports: dict[str, bytes]


def check_passphrase(passphrase: str) -> None:
    if not isinstance(passphrase, str):
        raise PassphraseError("The passphrase must be text.")
    try:
        encoded = passphrase.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise PassphraseError(
            "The passphrase contains characters that cannot be used; use ordinary text."
        ) from exc
    if len(passphrase) < MIN_PASSPHRASE_LENGTH or len(encoded) == 0:
        raise PassphraseError(
            f"The passphrase must be at least {MIN_PASSPHRASE_LENGTH} characters long."
        )


def is_encrypted_full_backup_bytes(data: bytes) -> bool:
    return data.startswith(FULL_BACKUP_MAGIC)


def is_encrypted_full_backup_file(path: Path) -> bool:
    try:
        with path.open("rb") as fh:
            return fh.read(len(FULL_BACKUP_MAGIC)) == FULL_BACKUP_MAGIC
    except OSError:
        return False


def _derive_key(passphrase: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    kdf = Scrypt(salt=salt, length=32, n=n, r=r, p=p)
    return kdf.derive(passphrase.encode("utf-8"))


def _header_prefix(salt: bytes, n: int, r: int, p: int, chunk_size: int) -> bytes:
    return FULL_BACKUP_MAGIC + _FIXED_HEADER.pack(salt, n, r, p, chunk_size)


def _make_header(passphrase: str) -> tuple[bytes, bytes]:
    salt = os.urandom(SALT_BYTES)
    prefix = _header_prefix(salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, CHUNK_SIZE)
    key = _derive_key(passphrase, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P)
    verifier = hmac.new(key, prefix, hashlib.sha256).digest()
    return prefix + verifier, key


class _EncryptingWriter:
    """Encrypts what is written to it into `fh`, in fixed-size authenticated chunks."""

    def __init__(self, fh: IO[bytes], passphrase: str) -> None:
        check_passphrase(passphrase)
        self._fh = fh
        self._header, key = _make_header(passphrase)
        self._aes = AESGCM(key)
        self._pending = bytearray()
        self._index = 0
        self._total = 0
        fh.write(self._header)

    def _record(self, kind: int, plaintext: bytes) -> None:
        nonce = os.urandom(12)
        aad = self._header + struct.pack(">BQ", kind, self._index)
        ciphertext = self._aes.encrypt(nonce, plaintext, aad)
        self._fh.write(_RECORD_HEADER.pack(kind, self._index, len(ciphertext)))
        self._fh.write(nonce)
        self._fh.write(ciphertext)
        self._index += 1

    def write(self, data: bytes) -> int:
        self._total += len(data)
        if self._total > MAX_TAR_PAYLOAD_BYTES:
            raise _too_large_error()
        view = memoryview(data)
        while view:
            take = view[: CHUNK_SIZE - len(self._pending)]
            self._pending += take
            view = view[len(take) :]
            if len(self._pending) == CHUNK_SIZE:
                self._record(0, bytes(self._pending))
                self._pending.clear()
        return len(data)

    def finish(self) -> None:
        if self._pending:
            self._record(0, bytes(self._pending))
            self._pending.clear()
        self._record(1, b"")


class _PayloadReader:
    """File-like view of the decrypted chunks, so the tar can be read without joining them."""

    def __init__(self, chunks: Iterator[bytes]) -> None:
        self._chunks = chunks
        self._pending = b""

    def read(self, size: int) -> bytes:
        if not self._pending:
            self._pending = next(self._chunks, b"")
        out, self._pending = self._pending[:size], self._pending[size:]
        return out

    def drain(self) -> None:
        """Read to the authenticated end marker, so a cut-off file is never accepted."""
        self._pending = b""
        for _chunk in self._chunks:
            pass


def _read_exact(fh: IO[bytes], n: int) -> bytes:
    """Read up to `n` bytes from `fh`, looping until `n` bytes or EOF."""
    buf = bytearray()
    while len(buf) < n:
        chunk = fh.read(n - len(buf))
        if not chunk:
            break
        buf.extend(chunk)
    return bytes(buf)


def _iter_payload(fh: IO[bytes], passphrase: str) -> Iterator[bytes]:
    """Verify and decrypt an encrypted backup chunk by chunk, up to its end marker."""
    magic = _read_exact(fh, len(FULL_BACKUP_MAGIC))
    if magic != FULL_BACKUP_MAGIC:
        raise RestoreError("This file is not a Chavanni encrypted full backup. Nothing was changed.")
    rest_header = _read_exact(fh, _FIXED_HEADER_SIZE - len(FULL_BACKUP_MAGIC))
    if len(rest_header) < _FIXED_HEADER_SIZE - len(FULL_BACKUP_MAGIC):
        raise RestoreError(
            "The backup file is cut off (incomplete) before its header ends. Nothing was changed."
        )
    header = magic + rest_header
    prefix_end = len(FULL_BACKUP_MAGIC) + _FIXED_HEADER.size
    salt, n, r, p, chunk_size = _FIXED_HEADER.unpack_from(header, len(FULL_BACKUP_MAGIC))
    if (n, r, p, chunk_size) != (SCRYPT_N, SCRYPT_R, SCRYPT_P, CHUNK_SIZE):
        raise RestoreError(
            "The backup file header is damaged or uses unsupported encryption parameters. "
            "Nothing was changed."
        )
    verifier = header[prefix_end:]
    try:
        key = _derive_key(passphrase, salt, n, r, p)
    except (ValueError, MemoryError) as exc:
        raise RestoreError("The backup file header is damaged. Nothing was changed.") from exc
    expected_verifier = hmac.new(key, header[:prefix_end], hashlib.sha256).digest()
    if not hmac.compare_digest(expected_verifier, verifier):
        raise RestoreError(
            "Wrong passphrase, or the backup file header has been changed. Nothing was changed."
        )
    aes = AESGCM(key)
    expected_index = 0
    ended = False
    total = 0
    while True:
        rec_hdr = _read_exact(fh, _RECORD_HEADER.size)
        if not rec_hdr:
            break
        if len(rec_hdr) < _RECORD_HEADER.size:
            raise RestoreError(
                "The backup file is cut off (incomplete) in the middle of a record. Nothing was changed."
            )
        kind, index, length = _RECORD_HEADER.unpack(rec_hdr)
        if index != expected_index:
            raise RestoreError(
                "The backup file is damaged: chunks are out of order or missing. Nothing was changed."
            )
        if kind not in (0, 1):
            raise RestoreError(
                "The backup file is damaged: an unknown chunk type was found. Nothing was changed."
            )
        max_length = (chunk_size + 16) if kind == 0 else 16
        if length > max_length:
            raise RestoreError(
                "The backup file is damaged: a chunk has an impossible length. Nothing was changed."
            )
        nonce = _read_exact(fh, 12)
        if len(nonce) < 12:
            raise RestoreError(
                "The backup file is cut off (incomplete) in the middle of a chunk. Nothing was changed."
            )
        ciphertext = _read_exact(fh, length)
        if len(ciphertext) < length:
            raise RestoreError(
                "The backup file is cut off (incomplete) in the middle of a chunk. Nothing was changed."
            )
        aad = header + struct.pack(">BQ", kind, index)
        try:
            plaintext = aes.decrypt(nonce, ciphertext, aad)
        except InvalidTag as exc:
            raise RestoreError(
                "The backup file is damaged: a chunk failed its authentication check. Nothing was changed."
            ) from exc
        if kind == 1:
            if plaintext != b"":
                raise RestoreError(
                    "The backup file is damaged: the end marker is wrong. Nothing was changed."
                )
            ended = True
            expected_index += 1
            break
        total += len(plaintext)
        if total > MAX_TAR_PAYLOAD_BYTES:
            raise RestoreError(
                f"The backup file expands past the {MAX_TAR_PAYLOAD_BYTES // (1024 * 1024)} MB "
                "limit and is too large to restore. Nothing was changed."
            )
        expected_index += 1
        yield plaintext
    if not ended:
        raise RestoreError(
            "The backup file is cut off (incomplete) before its end marker. Nothing was changed."
        )
    if fh.read(1):
        raise RestoreError(
            "The backup file is damaged: unexpected data after the end marker. Nothing was changed."
        )


def _read_master_key_for_backup(config: Config, conn: sqlite3.Connection) -> bytes | None:
    key_path = master_key_path(config)
    if key_path.exists() or key_path.is_symlink():
        try:
            return load_master_key(config)
        except SecretKeyError as exc:
            raise BackupError(str(exc)) from exc
    secret_count = int(conn.execute("SELECT count(*) FROM secrets").fetchone()[0])
    if secret_count:
        raise BackupError(
            f"Master key not found at {key_path}, but the database has {secret_count} encrypted "
            "secret(s). A complete backup needs the master key; restore or create it first."
        )
    return None


def _too_large_error() -> BackupError:
    return BackupError(
        f"The backup is too large: it exceeds the {MAX_TAR_PAYLOAD_BYTES // (1024 * 1024)} MB limit "
        "(same limit restore accepts). Nothing was written."
    )


def _list_imports(config: Config) -> list[tuple[str, Path]]:
    """Every regular file under imports/ recursively; refuse links and special files."""
    root = config.imports_dir
    if not root.exists():
        return []
    if root.is_symlink() or not root.is_dir():
        raise BackupError(f"{root} is not a regular folder; cannot back up the raw statements.")
    found: list[tuple[str, Path]] = []
    total = 0
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        base = Path(dirpath)
        for dname in list(dirnames):
            p = base / dname
            if p.is_symlink():
                raise BackupError(
                    f"Cannot back up {p.relative_to(root)}: it is a symbolic link. Remove the "
                    "link (or move it outside imports/) and try again."
                )
        for fname in filenames:
            if base == root and STATEMENT_TEMP_RE.match(fname):
                continue  # an import is still writing it, and will rename it
            p = base / fname
            if p.is_symlink():
                raise BackupError(
                    f"Cannot back up {p.relative_to(root)}: it is a symbolic link. Remove the "
                    "link (or move it outside imports/) and try again."
                )
            if not p.is_file():
                raise BackupError(
                    f"Cannot back up {p.relative_to(root)}: it is not a regular file."
                )
            rel = p.relative_to(root).as_posix()
            try:
                safe_import_relpath(rel)
            except RestoreError as exc:
                raise BackupError(
                    f"Cannot back up {rel!r}: a backup can't hold a file with this name. Rename it "
                    "and try again. Nothing was written."
                ) from exc
            try:
                size = p.stat().st_size
            except OSError as exc:
                raise BackupError(f"Cannot read {p.relative_to(root)} ({exc}).") from exc
            total += size
            if total > MAX_TAR_PAYLOAD_BYTES:
                raise BackupError(
                    f"The backup is too large: the raw statements exceed the "
                    f"{MAX_TAR_PAYLOAD_BYTES // (1024 * 1024)} MB limit (same limit restore "
                    "accepts). Nothing was written."
                )
            found.append((rel, p))
    return sorted(found)


def _add_import(tf: tarfile.TarFile, rel: str, path: Path) -> None:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except OSError as exc:
        raise BackupError(f"Cannot read {rel} ({exc}). Nothing was written.") from exc
    with os.fdopen(fd, "rb") as fh:
        _add_entry(tf, f"imports/{rel}", fh, os.fstat(fh.fileno()).st_size)


def _add_entry(tf: tarfile.TarFile, name: str, content: IO[bytes], size: int) -> None:
    info = tarfile.TarInfo(name=name)
    info.size = size
    info.mode = PRIVATE_FILE_MODE
    info.mtime = 0
    tf.addfile(info, content)


def _database_bytes(conn: sqlite3.Connection) -> bytes:
    """A checked copy of the database, made in memory (never written to disk)."""
    mem = sqlite3.connect(":memory:")
    try:
        run_backup(conn, mem)
        problems = integrity_problems(mem)
        if problems:
            raise BackupError(
                f"Database integrity_check failed while backing up: {'; '.join(problems)}"
            )
        return bytes(mem.serialize())
    finally:
        mem.close()


def _write_full_backup(
    config: Config, conn: sqlite3.Connection, passphrase: str, fh: IO[bytes]
) -> None:
    """Write one encrypted backup to `fh`: the tar goes straight into the encrypted chunks."""
    imports = _list_imports(config)
    master_key = _read_master_key_for_backup(config, conn)
    config_bytes: bytes | None = None
    config_file = config.config_dir / "config.toml"
    if config_file.is_file() and not config_file.is_symlink():
        config_bytes = config_file.read_bytes()
    try:
        install_id_bytes = (installation_id(config) + "\n").encode("ascii")
    except OSError as exc:
        raise BackupError(f"Could not read the installation id ({exc}). Nothing was written.") from exc
    manifest: dict[str, object] = {
        "format": FULL_BACKUP_FORMAT,
        "format_version": FULL_BACKUP_FORMAT_VERSION,
        "created_at": datetime.now(UTC).isoformat(),
        "schema_version": int(conn.execute("PRAGMA user_version").fetchone()[0]),
        "includes_master_key": master_key is not None,
        "includes_config": config_bytes is not None,
        "imports": [rel for rel, _path in imports],
    }
    entries: list[tuple[str, bytes]] = [
        ("manifest.json", json.dumps(manifest, sort_keys=True).encode("utf-8")),
        ("chavanni.db", _database_bytes(conn)),
        ("installation_id", install_id_bytes),
    ]
    if master_key is not None:
        entries.append(("master.key", master_key))
    if config_bytes is not None:
        entries.append(("config.toml", config_bytes))
    writer = _EncryptingWriter(fh, passphrase)
    with tarfile.open(fileobj=writer, mode="w|") as tf:  # type: ignore[call-overload]
        for name, content in entries:
            _add_entry(tf, name, io.BytesIO(content), len(content))
        for rel, path in imports:
            _add_import(tf, rel, path)
    writer.finish()


def verify_full_backup(fh: IO[bytes], passphrase: str) -> None:
    """Read a finished backup back with the same checks the restore performs."""
    contents = _read_full_backup(fh, passphrase, keep_imports=False)
    _version, secret_count = validate_db_bytes(contents.db_bytes, "The backup file")
    if secret_count and contents.master_key is None:
        raise RestoreError(
            "The backup contains encrypted secrets but no master key, so they could not be read. "
            "Nothing was changed."
        )


def _verify_new_backup(fh: IO[bytes], passphrase: str) -> None:
    try:
        verify_full_backup(fh, passphrase)
    except RestoreError as exc:
        raise BackupError(f"The new backup failed its read-back check: {exc}") from exc


def create_full_backup_bytes(config: Config, conn: sqlite3.Connection, passphrase: str) -> bytes:
    """Build, encrypt and read back a complete backup in memory."""
    check_passphrase(passphrase)
    out = io.BytesIO()
    _write_full_backup(config, conn, passphrase, out)
    out.seek(0)
    _verify_new_backup(out, passphrase)
    return out.getvalue()


def create_full_backup_file(
    config: Config,
    conn: sqlite3.Connection,
    passphrase: str,
    destination: Path,
    *,
    overwrite: bool = False,
) -> int:
    """Write an encrypted full backup atomically with 0600 permissions; read it back before success."""
    from chavanni.core.data_mode import guard_sample_write

    destination = guard_sample_write(config, destination.expanduser())
    if destination.exists() and destination.is_dir():
        raise BackupError(f"{destination} is a folder; choose a file path for the encrypted backup.")
    if destination.exists() and not overwrite:
        raise BackupError(
            f"{destination} already exists. Choose another file or pass --overwrite to replace it. "
            "Nothing was changed."
        )
    check_passphrase(passphrase)
    parent = destination.parent
    if not parent.is_dir():
        raise BackupError(f"The folder {parent} does not exist. Create it and try again.")
    fd, tmp_name = tempfile.mkstemp(dir=parent, prefix=f".{destination.name}.", suffix=".tmp")
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as fh:
            _write_full_backup(config, conn, passphrase, fh)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, PRIVATE_FILE_MODE)
        with tmp.open("rb") as fh:
            _verify_new_backup(fh, passphrase)
        size = tmp.stat().st_size
        os.replace(tmp, destination)
        fsync_dir(parent)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return size


def _read_full_backup(
    fh: IO[bytes], passphrase: str, *, keep_imports: bool = True
) -> FullBackupContents:
    """Decrypt and check a whole backup before anything is written into place.

    With `keep_imports=False` the statements are read and checked but not held in memory.
    """
    reader = _PayloadReader(_iter_payload(fh, passphrase))
    try:
        tf = tarfile.open(fileobj=reader, mode="r|")  # type: ignore[call-overload]
    except (tarfile.TarError, OSError, EOFError) as exc:
        raise RestoreError(
            f"The backup payload is damaged and could not be opened ({exc}). Nothing was changed."
        ) from exc
    entries: dict[str, bytes] = {}
    total = 0
    try:
        with tf:
            for member in tf:
                name = member.name
                if not member.isfile():
                    raise RestoreError(
                        "The backup file contains an entry that is not a regular file (a link or "
                        "folder) and was refused. Nothing was changed."
                    )
                if name in _ALLOWED_PLAIN:
                    pass
                elif name.startswith("imports/"):
                    rel = name[len("imports/") :]
                    safe_import_relpath(rel)
                else:
                    raise RestoreError(
                        "The backup file contains an unexpected entry and was refused. Nothing was changed."
                    )
                if name in entries:
                    raise RestoreError(
                        "The backup file contains duplicate entries and was refused. Nothing was changed."
                    )
                if member.size < 0:
                    raise RestoreError(
                        "The backup file contains an entry with an invalid size. Nothing was changed."
                    )
                total += member.size
                if total > MAX_TAR_PAYLOAD_BYTES:
                    raise RestoreError(
                        f"The backup file expands past the {MAX_TAR_PAYLOAD_BYTES // (1024 * 1024)} "
                        "MB limit and is too large to restore. Nothing was changed."
                    )
                content = tf.extractfile(member)
                if content is None:
                    raise RestoreError(
                        "The backup file contains an unreadable entry. Nothing was changed."
                    )
                keep = keep_imports or name in _ALLOWED_PLAIN
                parts: list[bytes] = []
                size = 0
                while part := content.read(1 << 20):
                    size += len(part)
                    if keep:
                        parts.append(part)
                if size != member.size:
                    raise RestoreError(
                        "The backup file is damaged: an entry is incomplete. Nothing was changed."
                    )
                entries[name] = b"".join(parts)
        reader.drain()
    except (tarfile.TarError, EOFError, OSError) as exc:
        raise RestoreError(
            f"The backup payload is damaged ({exc}). Nothing was changed."
        ) from exc
    if "manifest.json" not in entries or "chavanni.db" not in entries:
        raise RestoreError(
            "The backup file is missing its manifest or database. Nothing was changed."
        )
    try:
        manifest = json.loads(entries.pop("manifest.json").decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RestoreError("The backup manifest is damaged. Nothing was changed.") from exc
    if (
        not isinstance(manifest, dict)
        or manifest.get("format") != FULL_BACKUP_FORMAT
        or manifest.get("format_version") != FULL_BACKUP_FORMAT_VERSION
    ):
        raise RestoreError(
            "This is not a Chavanni full backup this version can restore (unknown format or "
            "version). Nothing was changed."
        )
    db_bytes = entries.pop("chavanni.db")
    master_key = entries.pop("master.key", None)
    if master_key is not None and len(master_key) != 32:
        raise RestoreError(
            "The backup file's master key is damaged (it must be 32 bytes). Nothing was changed."
        )
    config_toml = entries.pop("config.toml", None)
    install_id = entries.pop("installation_id", None)
    if install_id is not None:
        try:
            install_text = install_id.decode("utf-8").strip()
        except UnicodeDecodeError as exc:
            raise RestoreError(
                "The backup file's installation id is damaged. Nothing was changed."
            ) from exc
        if len(install_text) != 32 or any(ch not in "0123456789abcdef" for ch in install_text):
            raise RestoreError(
                "The backup file's installation id is damaged. Nothing was changed."
            )
    imports = {name[len("imports/") :]: content for name, content in entries.items()}
    return FullBackupContents(
        manifest=manifest,
        db_bytes=db_bytes,
        master_key=master_key,
        config_toml=config_toml,
        installation_id=install_id,
        imports=imports,
    )


def prepare_full_backup_state(
    source: Path,
    passphrase: str,
    *,
    validate_config: bool = True,
) -> StateToInstall:
    """Decrypt and validate a full backup file into a ready-to-install state before quiescing."""
    source = source.expanduser()
    if not source.is_file():
        raise RestoreError(f"Backup file not found: {source}. Nothing was changed.")
    try:
        with source.open("rb") as fh:
            contents = _read_full_backup(fh, passphrase)
    except OSError as exc:
        raise RestoreError(f"Could not read {source} ({exc}). Nothing was changed.") from exc
    _version, secret_count = validate_db_bytes(contents.db_bytes, str(source))
    if secret_count and contents.master_key is None:
        raise RestoreError(
            "The backup contains encrypted secrets but no master key, so they could not be read. "
            "Nothing was changed."
        )
    if validate_config and contents.config_toml is not None:
        try:
            validate_config_toml_bytes(contents.config_toml, label=f"{source}:config.toml")
        except ConfigError as exc:
            raise RestoreError(f"{exc} Nothing was changed.") from exc
    return StateToInstall(
        db_bytes=contents.db_bytes,
        imports=contents.imports,
        config_files={
            "master.key": contents.master_key,
            "config.toml": contents.config_toml,
            "installation_id": contents.installation_id,
        },
    )


def restore_full_backup(
    config: Config,
    source: Path,
    passphrase: str,
    *,
    allow_overwrite: bool = False,
    validate_config: bool | None = None,
    db_lock: DatabaseAccessLock | None = None,
    post_stage_hook: Callable[[sqlite3.Connection], None] | None = None,
    _step_hook=None,
) -> FullRestoreResult:
    """Restore database, master key, config and statements atomically from an encrypted backup."""
    source = source.expanduser()
    should_validate_config = (db_lock is not None) if validate_config is None else validate_config
    state = prepare_full_backup_state(
        source, passphrase, validate_config=should_validate_config
    )
    result = install_state_atomically(
        config,
        state,
        source=source,
        allow_overwrite=allow_overwrite,
        validate_config=should_validate_config,
        db_lock=db_lock,
        post_stage_hook=post_stage_hook,
        _step_hook=_step_hook,
    )
    return FullRestoreResult(
        source=source,
        source_version=result.source_version,
        restored_version=result.restored_version,
        saved_current=result.saved_current,
        saved_current_verified=result.saved_current_verified,
        master_key_restored=result.master_key_restored,
        statements_restored=result.statements_restored,
        config_restored=result.config_restored,
        saved_master_key=result.saved_master_key,
        saved_config=result.saved_config,
    )


__all__ = [
    "CHUNK_SIZE",
    "FULL_BACKUP_EXTENSION",
    "FULL_BACKUP_FORMAT",
    "FULL_BACKUP_FORMAT_VERSION",
    "FULL_BACKUP_MAGIC",
    "MAX_TAR_PAYLOAD_BYTES",
    "MIN_PASSPHRASE_LENGTH",
    "BackupError",
    "FullBackupContents",
    "FullRestoreResult",
    "PassphraseError",
    "RestoreError",
    "check_passphrase",
    "create_full_backup_bytes",
    "create_full_backup_file",
    "installation_id",
    "is_encrypted_full_backup_bytes",
    "is_encrypted_full_backup_file",
    "prepare_full_backup_state",
    "recover_restore_journal",
    "restore_full_backup",
    "verify_full_backup",
    "write_second_copy_metadata",
]
