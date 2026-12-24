"""Local `chavanni start` launcher: loopback binding, browser handoff, and instance coordination."""

from __future__ import annotations

import asyncio
import contextlib
import errno
import hmac
import html
import http.client
import json
import logging
import os
import re
import secrets
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import time
import webbrowser
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import uvicorn

from chavanni import __version__
from chavanni.core.clock import now_ist
from chavanni.core.config import Config
from chavanni.core.db.backup import BackupError, write_checked_backup
from chavanni.core.db.connect import SCHEMA_VERSION, connect_rw, write_tx
from chavanni.core.db.migrate import inspect_database, migrate
from chavanni.core.db.restore import DatabaseAccessLock
from chavanni.core.log_redaction import uvicorn_log_config
from chavanni.core.permissions import PRIVATE_FILE_MODE, ensure_private_dir
from chavanni.web.app import create_app
from chavanni.web.auth import (
    LOCAL_START_HOST,
    issue_start_signin_code,
    new_handoff_path,
    sweep_handoff_files,
)
from chavanni.web.routes import spa
from chavanni.web.runtime_state import (
    WEB_LOCK_FILENAME,
    RuntimeHeartbeat,
    RuntimeRecord,
    WebProcessLock,
    detect_live_cross_host_owner,
    instance_id_hash,
    read_runtime_record,
    remove_runtime_record,
    remove_stale_runtime_record,
    runtime_record_path,
    write_runtime_record,
    write_runtime_record_if_owner,
)

log = logging.getLogger(__name__)

DEFAULT_START_PORT = 8765
LAST_STARTED_VERSION_KEY = "_last_started_version"
PRE_UPGRADE_DIRNAME = "pre-upgrade"
_IPV6_UNAVAILABLE_ERRNOS = frozenset(
    {errno.EAFNOSUPPORT, errno.EADDRNOTAVAIL, errno.EPROTONOSUPPORT}
)
_EPHEMERAL_BIND_ATTEMPTS = 10


class StartError(RuntimeError):
    """Raised when `chavanni start` cannot start or reopen cleanly."""


class _StatusEmitter:
    """Single-line NDJSON writer for `--status-fd` launcher events."""

    def __init__(self, status_fd: int | None) -> None:
        self._fd = status_fd
        self._closed = status_fd is None

    def emit(self, payload: dict[str, Any]) -> None:
        if self._fd is None or self._closed:
            return
        raw = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
        view = memoryview(raw)
        written = 0
        try:
            while written < len(raw):
                n = os.write(self._fd, view[written:])
                if n <= 0:
                    break
                written += n
        except OSError:
            self.close()

    def close(self) -> None:
        if self._fd is None or self._closed:
            return
        self._closed = True
        with contextlib.suppress(OSError):
            os.close(self._fd)


def emit_status_error(status_fd: int | None, message: str) -> None:
    """Emit a single `error` NDJSON event to `--status-fd` and close it."""
    emitter = _StatusEmitter(status_fd)
    try:
        emitter.emit({"event": "error", "message": message})
    finally:
        emitter.close()


def _safe_version_label(version: str | None) -> str:
    raw = (version or "").strip()
    if not raw:
        return "unknown"
    cleaned = re.sub(r"[^0-9A-Za-z._-]+", "_", raw).strip("._-")
    return cleaned or "unknown"


def _store_started_version(conn: sqlite3.Connection, version: str) -> None:
    now_iso = datetime.now(UTC).isoformat()
    with write_tx(conn):
        conn.execute(
            """
            INSERT INTO app_settings (key, value, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            """,
            (LAST_STARTED_VERSION_KEY, version, now_iso),
        )


def ensure_upgrade_backup(
    cfg: Config,
    *,
    is_new_db: bool,
    migration_backed_up: bool,
    current_version: str = __version__,
) -> Path | None:
    """Write a checked pre-upgrade backup when the app version changes on an existing DB."""
    conn = connect_rw(cfg.db_path)
    try:
        row = conn.execute(
            "SELECT value FROM app_settings WHERE key = ?",
            (LAST_STARTED_VERSION_KEY,),
        ).fetchone()
        stored_version = (
            str(row[0]).strip() if row is not None and row[0] is not None else None
        ) or None

        if is_new_db:
            _store_started_version(conn, current_version)
            return None

        if stored_version == current_version:
            return None

        backup_path: Path | None = None
        if not migration_backed_up:
            pre_upgrade_dir = cfg.backups_dir / PRE_UPGRADE_DIRNAME
            old_label = _safe_version_label(stored_version)
            new_label = _safe_version_label(current_version)
            stamp = now_ist().strftime("%Y%m%dT%H%M%S")
            try:
                ensure_private_dir(pre_upgrade_dir)
                base = pre_upgrade_dir / f"chavanni-v{old_label}-to-v{new_label}-{stamp}.db"
                target = base
                suffix = 1
                while target.exists():
                    suffix += 1
                    target = base.with_name(f"{base.stem}-{suffix}{base.suffix}")
                write_checked_backup(conn, target)
                backup_path = target
            except (OSError, sqlite3.Error, BackupError, RuntimeError) as exc:
                raise StartError(
                    f"Could not write pre-upgrade backup before starting Chavanni "
                    f"v{current_version}: {exc}"
                ) from exc

        _store_started_version(conn, current_version)
        return backup_path
    finally:
        conn.close()


def has_gui_session() -> bool:
    """Return True when the current process appears to have an interactive desktop GUI session."""
    if sys.platform == "darwin":
        is_ssh = bool(os.environ.get("SSH_CONNECTION") or os.environ.get("SSH_TTY"))
        try:
            proc = subprocess.run(
                ["launchctl", "managername"],
                capture_output=True,
                text=True,
                timeout=2.0,
                check=False,
            )
        except (OSError, subprocess.SubprocessError):
            return not is_ssh
        manager = (proc.stdout or "").strip()
        if proc.returncode == 0 and manager == "Aqua":
            return True
        if is_ssh:
            return False
        return False

    if sys.platform == "win32":
        return not bool(os.environ.get("SSH_CONNECTION") or os.environ.get("SSH_TTY"))

    return bool(
        (os.environ.get("DISPLAY") or "").strip()
        or (os.environ.get("WAYLAND_DISPLAY") or "").strip()
    )


def check_frontend_built() -> Path:
    """Verify built frontend assets exist before starting or touching the data folder."""
    index_path = spa.STATIC_DIR / "index.html"
    if not index_path.is_file():
        raise StartError(
            f"Built frontend assets are missing (expected {index_path}). "
            "Run `pnpm --dir frontend build` first."
        )
    return index_path


def _try_bind_port(port: int) -> list[socket.socket] | None:
    """Bind `127.0.0.1:port` and `::1:port` (when IPv6 loopback is available).

    Returns bound+listening sockets, or None if the port is already occupied on either IPv4 or IPv6.
    """
    v4 = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        if os.name == "posix":
            v4.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        v4.bind(("127.0.0.1", port))
        v4.listen(128)
        actual_port = int(v4.getsockname()[1])
    except OSError as exc:
        with contextlib.suppress(OSError):
            v4.close()
        if exc.errno == errno.EADDRINUSE:
            return None
        raise

    try:
        v6 = socket.socket(socket.AF_INET6, socket.SOCK_STREAM)
    except OSError as exc:
        if exc.errno in _IPV6_UNAVAILABLE_ERRNOS:
            return [v4]
        with contextlib.suppress(OSError):
            v4.close()
        raise

    try:
        if hasattr(socket, "IPV6_V6ONLY"):
            v6.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        if os.name == "posix":
            v6.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        v6.bind(("::1", actual_port))
        v6.listen(128)
    except OSError as exc:
        with contextlib.suppress(OSError):
            v6.close()
        if exc.errno in _IPV6_UNAVAILABLE_ERRNOS:
            return [v4]
        with contextlib.suppress(OSError):
            v4.close()
        if exc.errno == errno.EADDRINUSE:
            return None
        raise

    return [v4, v6]


def bind_loopback_sockets(
    preferred_port: int | None = None,
) -> tuple[int, list[socket.socket], bool]:
    """Bind dual-stack loopback sockets.

    Returns `(chosen_port, sockets, fell_back_from_default)`.
    """
    if preferred_port is not None:
        sockets = _try_bind_port(preferred_port)
        if sockets is None:
            raise StartError(f"Port {preferred_port} is already in use.")
        return preferred_port, sockets, False

    sockets = _try_bind_port(DEFAULT_START_PORT)
    if sockets is not None:
        return DEFAULT_START_PORT, sockets, False

    for _ in range(_EPHEMERAL_BIND_ATTEMPTS):
        sockets = _try_bind_port(0)
        if sockets is not None:
            actual_port = int(sockets[0].getsockname()[1])
            return actual_port, sockets, True

    raise StartError("Could not bind a free loopback port on 127.0.0.1 and ::1.")


def _wait_for_ready_record(
    cfg: Config,
    record: RuntimeRecord,
    *,
    timeout: float = 5.0,
    poll_interval: float = 0.1,
) -> RuntimeRecord:
    """Wait briefly for a `starting` runtime record to transition to `ready`."""
    current = record
    deadline = time.monotonic() + timeout
    while current.status == "starting" and time.monotonic() < deadline:
        time.sleep(poll_interval)
        latest = read_runtime_record(cfg)
        if latest is None or latest.mode != "start":
            break
        current = latest
        if current.status == "ready":
            break
    return current


def verify_running_start_instance(
    record: RuntimeRecord,
    *,
    cfg: Config | None = None,
    ready_timeout: float = 5.0,
    probe_timeout: float = 2.0,
) -> bool:
    """Verify that `record` points to a live, matching `chavanni start` instance."""
    current = record
    if current.mode != "start":
        return False
    if current.status == "starting" and cfg is not None:
        current = _wait_for_ready_record(cfg, current, timeout=ready_timeout)
        if current.mode != "start":
            return False
    if current.port <= 0 or current.port > 65535:
        return False

    conn: http.client.HTTPConnection | None = None
    try:
        conn = http.client.HTTPConnection("127.0.0.1", current.port, timeout=probe_timeout)
        conn.request(
            "GET",
            "/api/auth/status",
            headers={"Host": f"{LOCAL_START_HOST}:{current.port}"},
        )
        resp = conn.getresponse()
        body = resp.read()
        if resp.status != 200:
            return False
        data = json.loads(body.decode("utf-8"))
        if not isinstance(data, dict) or data.get("launch_mode") != "start":
            return False
        got_hash = resp.getheader("X-Chavanni-Instance-Hash") or ""
        expected_hash = instance_id_hash(current.instance_id)
        return hmac.compare_digest(got_hash, expected_hash)
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        if conn is not None:
            with contextlib.suppress(OSError):
                conn.close()


def write_signin_handoff_file(path: Path, url: str, code: str) -> Path:
    """Write a private 0600 HTML file that auto-POSTs the one-time sign-in code.

    Using a local 0600 `file://` auto-POST form ensures the one-time code never appears in
    process argv, browser URL bars, browser history, or shell logs.
    """
    action = html.escape(f"{url.rstrip('/')}/api/auth/start-signin", quote=True)
    escaped_code = html.escape(code, quote=True)
    payload = (
        "<!doctype html>\n"
        '<html lang="en">\n'
        "<head>\n"
        '<meta charset="utf-8">\n'
        '<meta name="referrer" content="no-referrer">\n'
        "<title>Signing in to Chavanni</title>\n"
        "</head>\n"
        "<body>\n"
        "<p>Signing in to Chavanni&hellip;</p>\n"
        f'<form id="signin" method="POST" action="{action}">\n'
        f'<input type="hidden" name="code" value="{escaped_code}">\n'
        '<noscript><button type="submit">Continue to Chavanni</button></noscript>\n'
        "</form>\n"
        '<script>document.getElementById("signin").submit();</script>\n'
        "</body>\n"
        "</html>\n"
    ).encode()

    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, PRIVATE_FILE_MODE)
    try:
        try:
            view = memoryview(payload)
            written = 0
            while written < len(payload):
                written += os.write(fd, view[written:])
            os.fsync(fd)
        finally:
            os.close(fd)
    except BaseException:
        with contextlib.suppress(OSError):
            path.unlink(missing_ok=True)
        raise
    return path


def _launch_browser_cmd(cmd: list[str], *, wait_timeout: float = 0.5) -> bool:
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        rc = proc.wait(timeout=wait_timeout)
    except subprocess.TimeoutExpired:
        return True
    return rc == 0


def open_in_browser(path_or_url: Path | str) -> bool:
    """Open a local handoff HTML file or URL in the user's default desktop browser.

    When passed a `Path` to a 0600 handoff file, argv only contains `file:///.../signin-<id>.html`
    (never the one-time sign-in code).
    """
    target_uri = (
        path_or_url.resolve().as_uri() if isinstance(path_or_url, Path) else str(path_or_url)
    )
    try:
        if sys.platform == "darwin":
            return _launch_browser_cmd(["open", target_uri])
        if sys.platform == "win32":
            return bool(webbrowser.open(target_uri))
        if shutil.which("xdg-open"):
            return _launch_browser_cmd(["xdg-open", target_uri])
        if shutil.which("gio"):
            return _launch_browser_cmd(["gio", "open", target_uri])
        return bool(webbrowser.open(target_uri))
    except OSError as exc:
        log.warning("Could not open browser for %s: %s", target_uri, exc)
        return False


def start_mode_config(cfg: Config, port: int) -> Config:
    """Return an in-memory Config override for `chavanni start` without modifying config.toml."""
    return replace(
        cfg,
        hostname=LOCAL_START_HOST,
        rp_id=LOCAL_START_HOST,
        allowed_origins=(f"http://{LOCAL_START_HOST}:{port}",),
        cookie_secure=False,
    )


class _StartUvicornServer(uvicorn.Server):
    """Uvicorn server subclass that runs a readiness hook once sockets are accepting traffic."""

    def __init__(self, config: uvicorn.Config, *, on_ready: Callable[[], None]) -> None:
        super().__init__(config)
        self._on_ready = on_ready

    async def startup(self, sockets: list[socket.socket] | None = None) -> None:
        await super().startup(sockets=sockets)
        if self.started:
            self._on_ready()


def _mint_and_open_browser(cfg: Config, *, instance_id: str, url: str) -> bool:
    ensure_private_dir(cfg.locks_dir)
    handoff_path = new_handoff_path(cfg.locks_dir)
    conn = connect_rw(cfg.db_path)
    try:
        code = issue_start_signin_code(conn, instance_id, handoff_file=handoff_path.name)
    finally:
        conn.close()
    write_signin_handoff_file(handoff_path, url, code)
    if not open_in_browser(handoff_path):
        print(
            f"Warning: could not open your browser automatically. Open {url} or re-run "
            "`chavanni start` once a browser is available.",
            file=sys.stderr,
            flush=True,
        )
        return False
    return True


def run_start_command(
    cfg: Config,
    *,
    port: int | None = None,
    log_file: Path | None = None,
    no_browser: bool = False,
    status_fd: int | None = None,
    reopen_only: bool = False,
    held_db_lock: DatabaseAccessLock | None = None,
) -> int:
    """Run `chavanni start` (or reopen an already-running local start instance)."""
    emitter = _StatusEmitter(status_fd)
    try:
        return _run_start_command_inner(
            cfg,
            port=port,
            log_file=log_file,
            no_browser=no_browser,
            reopen_only=reopen_only,
            emitter=emitter,
            held_db_lock=held_db_lock,
        )
    except Exception as exc:
        emitter.emit({"event": "error", "message": str(exc)})
        raise
    finally:
        emitter.close()


def _run_start_command_inner(
    cfg: Config,
    *,
    port: int | None = None,
    log_file: Path | None = None,
    no_browser: bool = False,
    reopen_only: bool = False,
    emitter: _StatusEmitter,
    held_db_lock: DatabaseAccessLock | None = None,
) -> int:
    check_frontend_built()
    if not no_browser and not has_gui_session():
        raise StartError(
            "`chavanni start` requires a desktop GUI session to open a browser. "
            "On a headless or remote server, use `chavanni web` with a bootstrap token "
            "instead, or pass `--no-browser`."
        )

    if reopen_only and not (cfg.locks_dir / WEB_LOCK_FILENAME).is_file():
        raise StartError("Chavanni is not running.")

    cfg.ensure_dirs()
    lock = WebProcessLock.acquire(cfg)
    if lock is None:
        record = read_runtime_record(cfg)
        if record is None:
            deadline = time.monotonic() + 0.5
            while record is None and time.monotonic() < deadline:
                time.sleep(0.05)
                record = read_runtime_record(cfg)
        if record is not None and record.mode == "start":
            if record.status == "starting":
                record = _wait_for_ready_record(cfg, record)
            if verify_running_start_instance(record, cfg=cfg):
                if inspect_database(cfg.db_path).version < SCHEMA_VERSION:
                    raise StartError(
                        "An older version of Chavanni is still running. Choose Quit Chavanni from "
                        "its icon (or press Ctrl+C in its terminal), then open Chavanni again. "
                        "If you can't find it, restart your computer."
                    )
                url = f"http://{LOCAL_START_HOST}:{record.port}"
                emitter.emit(
                    {
                        "event": "reopened",
                        "url": url,
                        "port": record.port,
                        "pid": record.pid,
                        "data_dir": str(cfg.data_dir),
                    }
                )
                if no_browser:
                    print(f"Chavanni is already running at {url}", flush=True)
                    return 0
                print(
                    f"Chavanni is already running at {url}; opening in your browser.",
                    flush=True,
                )
                if not _mint_and_open_browser(cfg, instance_id=record.instance_id, url=url):
                    raise StartError(
                        f"Chavanni is running at {url}, but could not open your browser "
                        f"automatically. Open {url} manually."
                    )
                return 0
            raise StartError(
                "Another Chavanni start instance holds this data folder, but did not respond cleanly."
            )
        raise StartError(
            "Chavanni is already running on this data folder (via `chavanni web`, Docker, or "
            "systemd). Stop that server before running `chavanni start`, or open it at its "
            "configured address."
        )

    if reopen_only:
        lock.release()
        raise StartError("Chavanni is not running.")

    instance_id: str | None = None
    heartbeat: RuntimeHeartbeat | None = None
    sockets: list[socket.socket] = []
    try:
        rt_path = runtime_record_path(cfg)
        try:
            snap_stat: os.stat_result | None = os.lstat(rt_path)
        except FileNotFoundError:
            snap_stat = None
        existing = read_runtime_record(cfg)
        if existing is not None and detect_live_cross_host_owner(cfg, existing):
            raise StartError(
                "Chavanni appears to be running on this data folder from another host/container "
                f"({existing.hostname}, mode={existing.mode}). Stop it before running "
                "`chavanni start`."
            )
        if existing is not None or snap_stat is not None:
            if not remove_stale_runtime_record(
                cfg,
                snap_stat,
                existing.instance_id if existing is not None else None,
            ):
                raise StartError(
                    "Another Chavanni process just claimed this data folder. Try again in a moment."
                )

        instance_id = secrets.token_hex(16)
        now_iso = datetime.now(UTC).isoformat()
        initial_record = RuntimeRecord(
            mode="start",
            status="starting",
            pid=os.getpid(),
            host=LOCAL_START_HOST,
            port=port or DEFAULT_START_PORT,
            hostname=socket.gethostname(),
            started_at=now_iso,
            updated_at=now_iso,
            instance_id=instance_id,
        )
        try:
            write_runtime_record(cfg, initial_record, exclusive=True)
        except FileExistsError as exc:
            raise StartError(
                "Another Chavanni process just claimed this data folder. Try again in a moment."
            ) from exc

        def _on_ownership_lost() -> None:
            log.critical(
                "Runtime record %s was claimed by another Chavanni instance; shutting down.",
                rt_path,
            )
            os.kill(os.getpid(), signal.SIGTERM)

        heartbeat = RuntimeHeartbeat(
            cfg,
            initial_record,
            on_tick=lambda: sweep_handoff_files(cfg.locks_dir, max_age_seconds=90.0),
            on_ownership_lost=_on_ownership_lost,
        )
        heartbeat.start()

        emitter.emit(
            {
                "event": "starting",
                "pid": os.getpid(),
                "data_dir": str(cfg.data_dir),
                "config_dir": str(cfg.config_dir),
                "version": __version__,
            }
        )

        db_info = inspect_database(cfg.db_path)
        was_new = db_info.is_new
        used_backups: list[Path] = []
        migrate(cfg.db_path, used_backup=used_backups)
        upgrade_backup = ensure_upgrade_backup(
            cfg,
            is_new_db=was_new,
            migration_backed_up=bool(used_backups),
            current_version=__version__,
        )

        chosen_port, sockets, fell_back = bind_loopback_sockets(port)
        if fell_back:
            print(
                f"Port {DEFAULT_START_PORT} is already in use; starting Chavanni on "
                f"http://{LOCAL_START_HOST}:{chosen_port}",
                flush=True,
            )

        start_cfg = start_mode_config(cfg, chosen_port)
        expected_host = f"{LOCAL_START_HOST}:{chosen_port}"
        url = f"http://{expected_host}"
        starting_record = replace(
            initial_record,
            port=chosen_port,
            updated_at=datetime.now(UTC).isoformat(),
        )
        write_runtime_record_if_owner(cfg, starting_record)
        heartbeat.update_record(starting_record)

        app = create_app(
            start_cfg,
            startup_sync=False,
            launch_mode="start",
            run_scheduler=True,
            expected_host=expected_host,
            held_web_lock=lock,
            held_db_lock=held_db_lock,
            instance_id=instance_id,
            runtime_port=chosen_port,
            heartbeat=heartbeat,
            log_file=log_file,
        )
        uv_config = uvicorn.Config(
            app,
            host="127.0.0.1",
            port=chosen_port,
            proxy_headers=False,
            log_config=uvicorn_log_config(
                startup_url_host=LOCAL_START_HOST,
                log_file=log_file,
            ),
        )

        def _on_ready() -> None:
            ready_record = replace(
                starting_record,
                status="ready",
                updated_at=datetime.now(UTC).isoformat(),
            )
            write_runtime_record_if_owner(cfg, ready_record)
            heartbeat.update_record(ready_record)
            logging.getLogger("uvicorn.error").info(
                "Uvicorn running on %s://%s:%d (Press CTRL+C to quit)",
                "http",
                LOCAL_START_HOST,
                chosen_port,
            )
            print(f"Chavanni ready at {url}", flush=True)
            emitter.emit(
                {
                    "event": "ready",
                    "url": url,
                    "port": chosen_port,
                    "pid": os.getpid(),
                    "instance_id": instance_id,
                    "data_dir": str(cfg.data_dir),
                    "upgrade_backup": str(upgrade_backup) if upgrade_backup else None,
                }
            )
            if not no_browser:
                if not _mint_and_open_browser(cfg, instance_id=instance_id, url=url):
                    emitter.emit(
                        {
                            "event": "browser_error",
                            "url": url,
                            "message": (
                                f"Could not open your browser automatically. Open {url} manually."
                            ),
                        }
                    )

        server = _StartUvicornServer(uv_config, on_ready=_on_ready)
        try:
            asyncio.run(server.serve(sockets=sockets))
        except KeyboardInterrupt:
            pass
        return 0
    finally:
        if heartbeat is not None:
            heartbeat.stop()
        for sock in sockets:
            with contextlib.suppress(OSError):
                sock.close()
        if instance_id is not None:
            remove_runtime_record(cfg, instance_id)
        lock.release()
