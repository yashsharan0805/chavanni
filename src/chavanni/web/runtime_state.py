"""Process lock and runtime state coordination for `chavanni web` and `chavanni start`."""

from __future__ import annotations

import contextlib
import errno
import fcntl
import hashlib
import http.client
import json
import logging
import os
import secrets
import socket
import threading
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import IO, Any, Literal

from chavanni.core.config import Config
from chavanni.core.permissions import (
    PRIVATE_FILE_MODE,
    ensure_private_dir,
    open_private_lock_file,
)

log = logging.getLogger(__name__)

WEB_LOCK_FILENAME = "web.lock"
WEB_RUNTIME_FILENAME = "web.runtime.json"
HEARTBEAT_INTERVAL_SECONDS = 20.0
STALE_HEARTBEAT_SECONDS = 60.0


class WebProcessLock:
    """Exclusive non-blocking flock on `locks/web.lock`."""

    def __init__(self, fh: IO[str]) -> None:
        self._fh: IO[str] | None = fh

    @classmethod
    def acquire(cls, cfg: Config) -> WebProcessLock | None:
        ensure_private_dir(cfg.locks_dir)
        fh = open_private_lock_file(cfg.locks_dir / WEB_LOCK_FILENAME, "a")
        try:
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            fh.close()
            return None
        except BaseException:
            fh.close()
            raise
        return cls(fh)

    def release(self) -> None:
        fh = self._fh
        if fh is None:
            return
        self._fh = None
        try:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        except OSError:
            pass
        finally:
            try:
                fh.close()
            except OSError:
                pass

    def __enter__(self) -> WebProcessLock:
        return self

    def __exit__(self, _exc_type: object, _exc: object, _tb: object) -> None:
        self.release()


@dataclass(frozen=True, slots=True)
class RuntimeRecord:
    mode: Literal["start", "web"]
    status: Literal["starting", "ready"]
    pid: int
    host: str
    port: int
    hostname: str
    started_at: str
    updated_at: str
    instance_id: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "status": self.status,
            "pid": self.pid,
            "host": self.host,
            "port": self.port,
            "hostname": self.hostname,
            "started_at": self.started_at,
            "updated_at": self.updated_at,
            "instance_id": self.instance_id,
        }

    @classmethod
    def from_dict(cls, data: object) -> RuntimeRecord | None:
        if not isinstance(data, dict):
            return None
        mode = data.get("mode")
        status = data.get("status")
        pid = data.get("pid")
        host = data.get("host")
        port = data.get("port")
        hostname = data.get("hostname")
        started_at = data.get("started_at")
        updated_at = data.get("updated_at")
        instance_id = data.get("instance_id")
        if mode not in ("start", "web") or status not in ("starting", "ready"):
            return None
        if isinstance(pid, bool) or not isinstance(pid, int):
            return None
        if isinstance(port, bool) or not isinstance(port, int):
            return None
        if not all(
            isinstance(v, str) and v
            for v in (host, hostname, started_at, updated_at, instance_id)
        ):
            return None
        return cls(
            mode=mode,
            status=status,
            pid=pid,
            host=host,
            port=port,
            hostname=hostname,
            started_at=started_at,
            updated_at=updated_at,
            instance_id=instance_id,
        )


def runtime_record_path(cfg: Config) -> Path:
    return cfg.locks_dir / WEB_RUNTIME_FILENAME


def read_runtime_record(cfg: Config) -> RuntimeRecord | None:
    """Safely read and parse `locks/web.runtime.json`; returns None if missing or corrupt."""
    path = runtime_record_path(cfg)
    try:
        raw = path.read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, ValueError):
        return None
    return RuntimeRecord.from_dict(data)


def _write_all_and_sync(fd: int, payload: bytes) -> None:
    view = memoryview(payload)
    written = 0
    while written < len(payload):
        written += os.write(fd, view[written:])
    os.fsync(fd)


_LINK_UNSUPPORTED_ERRNOS = frozenset(
    {
        errno.EPERM,
        errno.EXDEV,
        errno.EMLINK,
        errno.ENOSYS,
        getattr(errno, "EOPNOTSUPP", errno.EPERM),
    }
)


def write_runtime_record(
    cfg: Config, record: RuntimeRecord, *, exclusive: bool = False
) -> None:
    """Write `locks/web.runtime.json` with 0600 permissions atomically."""
    ensure_private_dir(cfg.locks_dir)
    path = runtime_record_path(cfg)
    payload = (json.dumps(record.to_dict(), indent=2, sort_keys=True) + "\n").encode("utf-8")
    tmp = cfg.locks_dir / f".{WEB_RUNTIME_FILENAME}.{os.getpid()}.{secrets.token_hex(6)}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, PRIVATE_FILE_MODE)
    try:
        try:
            _write_all_and_sync(fd, payload)
        finally:
            os.close(fd)

        if exclusive:
            try:
                os.link(tmp, path)
                return
            except FileExistsError:
                raise
            except OSError as exc:
                if exc.errno not in _LINK_UNSUPPORTED_ERRNOS:
                    raise
                # Fallback for filesystems that do not support hard links.
                direct_fd = os.open(
                    path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, PRIVATE_FILE_MODE
                )
                try:
                    _write_all_and_sync(direct_fd, payload)
                except BaseException:
                    with contextlib.suppress(OSError):
                        path.unlink(missing_ok=True)
                    raise
                finally:
                    os.close(direct_fd)
                return

        os.replace(tmp, path)
    finally:
        with contextlib.suppress(OSError):
            tmp.unlink(missing_ok=True)


def write_runtime_record_if_owner(cfg: Config, record: RuntimeRecord) -> bool:
    """Atomically update `locks/web.runtime.json` only if no other instance replaced it."""
    current = read_runtime_record(cfg)
    if current is not None and current.instance_id != record.instance_id:
        return False
    write_runtime_record(cfg, record, exclusive=False)
    return True


def _stat_identity(st: os.stat_result) -> tuple[int, int, int]:
    return (st.st_dev, st.st_ino, st.st_mtime_ns)


def remove_stale_runtime_record(
    cfg: Config,
    expected_stat: os.stat_result | None,
    expected_instance_id: str | None,
) -> bool:
    """Unlink a stale/corrupt `locks/web.runtime.json` only if it has not been replaced."""
    path = runtime_record_path(cfg)
    try:
        current_stat = os.lstat(path)
    except FileNotFoundError:
        return True
    except OSError:
        return False
    if expected_stat is None or _stat_identity(current_stat) != _stat_identity(expected_stat):
        return False
    if expected_instance_id is not None:
        current = read_runtime_record(cfg)
        if current is None or current.instance_id != expected_instance_id:
            return False
    try:
        path.unlink()
        return True
    except FileNotFoundError:
        return True
    except OSError:
        return False


def remove_runtime_record(cfg: Config, instance_id: str) -> bool:
    """Remove `locks/web.runtime.json` only if its `instance_id` matches."""
    current = read_runtime_record(cfg)
    if current is None or current.instance_id != instance_id:
        return False
    try:
        runtime_record_path(cfg).unlink()
        return True
    except FileNotFoundError:
        return False
    except OSError:
        return False


def _probe_local_health(port: int, *, timeout: float = 1.0) -> bool:
    if port <= 0 or port > 65535:
        return False
    conn: http.client.HTTPConnection | None = None
    try:
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
        conn.request("GET", "/api/health")
        resp = conn.getresponse()
        resp.read()
        return resp.status == 200
    except OSError:
        return False
    finally:
        if conn is not None:
            try:
                conn.close()
            except OSError:
                pass


def detect_live_cross_host_owner(cfg: Config, record: RuntimeRecord) -> bool:
    """Return True if `record` indicates a live server on another hostname sharing this folder.

    When `web.lock` is not held locally on the same hostname, the prior process is dead and its
    stale runtime file can be replaced. Across hosts (e.g., Docker Desktop bind mounts), `flock`
    is not shared across the VM boundary, so we check heartbeat freshness and a local health probe.
    """
    if record.hostname == socket.gethostname():
        return False
    try:
        updated = datetime.fromisoformat(record.updated_at)
        if updated.tzinfo is None:
            updated = updated.replace(tzinfo=UTC)
        age = (datetime.now(UTC) - updated).total_seconds()
        if age <= STALE_HEARTBEAT_SECONDS:
            return True
    except ValueError:
        pass
    return _probe_local_health(record.port)


class RuntimeHeartbeat:
    """Daemon thread that refreshes `updated_at` in `locks/web.runtime.json` periodically."""

    def __init__(
        self,
        cfg: Config,
        record: RuntimeRecord,
        *,
        interval_seconds: float = HEARTBEAT_INTERVAL_SECONDS,
        on_tick: Callable[[], None] | None = None,
        on_ownership_lost: Callable[[], None] | None = None,
    ) -> None:
        self._cfg = cfg
        self._record = record
        self._interval = max(0.1, interval_seconds)
        self._on_tick = on_tick
        self._on_ownership_lost = on_ownership_lost
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    def update_record(self, record: RuntimeRecord) -> None:
        with self._lock:
            self._record = record

    def start(self) -> None:
        if self._thread is not None:
            return
        t = threading.Thread(target=self._run, name="web-runtime-heartbeat", daemon=True)
        self._thread = t
        t.start()

    def _run(self) -> None:
        while not self._stop_event.wait(self._interval):
            with self._lock:
                rec = replace(self._record, updated_at=datetime.now(UTC).isoformat())
                self._record = rec
            try:
                wrote = write_runtime_record_if_owner(self._cfg, rec)
            except OSError as exc:
                log.warning("Could not refresh runtime heartbeat: %s", exc)
            else:
                if not wrote:
                    log.critical(
                        "Runtime record %s was replaced by another instance; stopping heartbeat.",
                        runtime_record_path(self._cfg),
                    )
                    self._stop_event.set()
                    if self._on_ownership_lost is not None:
                        try:
                            self._on_ownership_lost()
                        except Exception as exc:  # noqa: BLE001
                            log.warning("Runtime heartbeat ownership-loss hook failed: %s", exc)
                    return
            if self._on_tick is not None:
                try:
                    self._on_tick()
                except Exception as exc:  # noqa: BLE001
                    log.warning("Runtime heartbeat tick hook failed: %s", exc)

    def stop(self, timeout: float = 2.0) -> None:
        self._stop_event.set()
        t = self._thread
        if t is not None:
            t.join(timeout=timeout)
            self._thread = None


def instance_id_hash(instance_id: str) -> str:
    """SHA-256 hex digest of `instance_id` for `X-Chavanni-Instance-Hash`."""
    return hashlib.sha256(instance_id.encode("utf-8")).hexdigest()
