"""In-process restore coordinator, request gate, and post-restore reload (#228)."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import shutil
import sqlite3
import threading
import time
import tomllib
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from fastapi import HTTPException, Request

from chavanni.core.config import Config, ConfigError, ConfigHolder, _parse_config_toml_dict
from chavanni.core.data_mode import DataModeController
from chavanni.core.db.connect import connect_ro
from chavanni.core.db.restore import DatabaseAccessLock, DatabaseInUseError, RestoreError
from chavanni.core.feeds import immediate as import_prices
from chavanni.core.jobs import running_jobs
from chavanni.core.log_redaction import register_known_prans
from chavanni.core.scheduler import (
    ManagedScheduler,
    is_startup_sync_running,
    pause_startup_sync,
    resume_startup_sync,
)
from chavanni.web.auth import (
    SessionInfo,
    clear_challenges,
    create_session_in_tx,
    passkeys_for_rp,
    require_full_session,
    session_cookie_name,
    webauthn_status,
)

log = logging.getLogger(__name__)

_DRAIN_TIMEOUT_SECONDS = 5.0
_SCHEDULER_PAUSE_TIMEOUT_SECONDS = 5.0
_IMMEDIATE_PAUSE_TIMEOUT_SECONDS = 5.0
_UPLOAD_TEMP_PREFIX = ".upload-restore-"


class PostRestoreReloadError(RuntimeError):
    """The backup committed on disk, but reloading in-process state afterwards failed."""


@dataclass(frozen=True, slots=True)
class CoordinatedRestoreOutcome:
    result: Any
    reloaded_config: Config
    new_session: SessionInfo | None
    session_preserved: bool
    reauth_required: bool
    has_matching_passkey: bool
    passkey_warning: str | None


def sweep_orphaned_upload_dirs(data_dir: Path) -> None:
    """Remove any leftover `.upload-restore-*` temp directories under `data_dir` on startup."""
    if not data_dir.is_dir():
        return
    try:
        entries = list(data_dir.iterdir())
    except OSError:
        return
    for entry in entries:
        if not entry.name.startswith(_UPLOAD_TEMP_PREFIX):
            continue
        try:
            if entry.is_symlink():
                entry.unlink(missing_ok=True)
            elif entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)
        except OSError:
            pass


def _is_https_request(request: Request) -> bool:
    proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    if proto:
        return proto == "https"
    return (request.url.scheme or "").lower() == "https"


def predict_restored_cookie_secure(
    current_cfg: Config,
    *,
    launch_mode: Literal["web", "start"],
    runtime_port: int | None,
    restored_config_toml: bytes | None,
    replaces_config: bool,
) -> bool:
    """Determine what `cookie_secure` will be after the restore commits."""
    if launch_mode == "start" and runtime_port is not None:
        return False
    if not replaces_config:
        return current_cfg.cookie_secure
    if restored_config_toml is None:
        parsed = _parse_config_toml_dict({}, label="config.toml")
        return bool(parsed["cookie_secure"])
    try:
        raw_cfg = tomllib.loads(restored_config_toml.decode("utf-8"))
        parsed = _parse_config_toml_dict(raw_cfg, label="config.toml")
    except (UnicodeDecodeError, tomllib.TOMLDecodeError, ConfigError) as exc:
        raise RestoreError(
            f"Could not read config.toml: {exc}. Nothing was changed."
        ) from exc
    return bool(parsed["cookie_secure"])


def _can_preserve_session_cookie(
    request: Request,
    old_cfg: Config,
    new_cookie_secure: bool,
) -> bool:
    """Whether the caller's current HTTP transport can accept the restored config's session cookie."""
    if not new_cookie_secure:
        return True
    if _is_https_request(request):
        return True
    # Already authenticated with the Secure __Host- cookie on this transport (e.g. local test client
    # or TLS-terminated loopback without X-Forwarded-Proto).
    return session_cookie_name(old_cfg) == "__Host-chavanni_session" and (
        "__Host-chavanni_session" in request.cookies
    )


def _reregister_prans_from_db(db_path: Path) -> None:
    try:
        conn = connect_ro(db_path)
    except Exception:
        return
    try:
        rows = conn.execute(
            "SELECT DISTINCT external_id FROM accounts WHERE kind = 'nps' AND external_id IS NOT NULL"
        ).fetchall()
        register_known_prans(str(r["external_id"]) for r in rows if r["external_id"])
    except Exception:
        pass
    finally:
        conn.close()


class RestoreCoordinator:
    """Coordinates quiescence, locking, shielded swap, and clean reload for in-app restores."""

    def __init__(
        self,
        *,
        app: Any,
        config_holder: ConfigHolder,
        data_mode: DataModeController,
        db_lock: DatabaseAccessLock | None = None,
        managed_scheduler: ManagedScheduler | None = None,
        launch_mode: Literal["web", "start"] = "web",
        runtime_port: int | None = None,
    ) -> None:
        self._app = app
        self._config_holder = config_holder
        self._data_mode = data_mode
        self._db_lock = db_lock
        self._managed_scheduler = managed_scheduler
        self._launch_mode = launch_mode
        self._runtime_port = runtime_port

        self._lock = threading.Lock()
        self._restoring = False
        self._in_flight = 0
        self._admitting_imports = True
        self._active_imports = 0
        self._admitting_jobs = True
        self._active_jobs = 0
        self._upload_lock = threading.Lock()

    def set_managed_scheduler(self, scheduler: ManagedScheduler | None) -> None:
        self._managed_scheduler = scheduler

    def is_restoring(self) -> bool:
        with self._lock:
            return self._restoring

    def enter_request(self) -> bool:
        """Record an incoming non-exempt HTTP request. Returns False if a restore is active."""
        with self._lock:
            if self._restoring:
                return False
            self._in_flight += 1
            return True

    def exit_request(self) -> None:
        with self._lock:
            self._in_flight = max(0, self._in_flight - 1)

    @contextlib.contextmanager
    def upload_slot(self) -> Iterator[None]:
        """Allow at most one encrypted backup upload at a time."""
        if not self._upload_lock.acquire(blocking=False):
            raise HTTPException(
                status_code=409,
                detail="Another encrypted backup upload is already in progress. Wait for it to finish, then try again.",
            )
        try:
            yield
        finally:
            self._upload_lock.release()

    @contextlib.contextmanager
    def track_import(self) -> Iterator[None]:
        with self._lock:
            if self._restoring or not self._admitting_imports:
                raise HTTPException(
                    status_code=503,
                    detail="A backup restore is in progress. Try again in a moment.",
                    headers={"Retry-After": "2"},
                )
            self._active_imports += 1
        try:
            yield
        finally:
            with self._lock:
                self._active_imports = max(0, self._active_imports - 1)

    @contextlib.contextmanager
    def track_job(self) -> Iterator[None]:
        with self._lock:
            if self._restoring or not self._admitting_jobs:
                raise HTTPException(
                    status_code=503,
                    detail="A backup restore is in progress. Try again in a moment.",
                    headers={"Retry-After": "2"},
                )
            self._active_jobs += 1
        try:
            yield
        finally:
            with self._lock:
                self._active_jobs = max(0, self._active_jobs - 1)

    def _reopen_gate(self, *, resume_scheduler: bool) -> None:
        import_prices.resume()
        resume_startup_sync()
        if resume_scheduler and self._managed_scheduler is not None:
            self._managed_scheduler.resume(initial_delay=2.0)
        with self._lock:
            self._admitting_imports = True
            self._admitting_jobs = True
            self._restoring = False

    async def execute_restore(
        self,
        request: Request,
        *,
        restore_fn: Callable[[Callable[[sqlite3.Connection], None], DatabaseAccessLock | None], Any],
        replaces_config: bool,
        restored_config_toml: bytes | None = None,
    ) -> CoordinatedRestoreOutcome:
        """Quiesce the app, execute `restore_fn` in a shielded worker, and reload cleanly."""
        with self._lock:
            if self._restoring:
                raise HTTPException(
                    status_code=409,
                    detail="A backup restore is already in progress. Wait for it to finish, then try again.",
                )
            self._restoring = True
            self._admitting_imports = False
            self._admitting_jobs = False

        scheduler_paused = False
        handed_off = False
        try:
            # Close admission to background workers BEFORE checking active state.
            pause_startup_sync()
            import_prices.pause_and_wait(timeout=0.0)

            cfg = self._config_holder.current

            # Check active imports / jobs / startup sync / OS-level job locks.
            with self._lock:
                active_imports = self._active_imports
                active_jobs = self._active_jobs
            if active_imports > 0:
                raise HTTPException(
                    status_code=409,
                    detail="An import is currently running. Wait for it to finish before restoring.",
                )
            if active_jobs > 0:
                raise HTTPException(
                    status_code=409,
                    detail="A background job is currently running. Wait for it to finish before restoring.",
                )
            ext_jobs = running_jobs(cfg)
            if ext_jobs:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        f"A background job ({', '.join(ext_jobs)}) is currently running. "
                        "Wait for it to finish before restoring."
                    ),
                )
            if is_startup_sync_running():
                raise HTTPException(
                    status_code=409,
                    detail="Startup sync is currently running. Wait a moment for it to finish, then try again.",
                )

            if self._managed_scheduler is not None:
                paused = await asyncio.to_thread(
                    self._managed_scheduler.pause,
                    timeout=_SCHEDULER_PAUSE_TIMEOUT_SECONDS,
                )
                if not paused:
                    raise HTTPException(
                        status_code=409,
                        detail="A scheduled job is currently running. Wait for it to finish before restoring.",
                    )
                scheduler_paused = True

            if import_prices.is_running():
                stopped = await asyncio.to_thread(
                    import_prices.pause_and_wait,
                    _IMMEDIATE_PAUSE_TIMEOUT_SECONDS,
                )
                if not stopped:
                    raise HTTPException(
                        status_code=409,
                        detail="A background price refresh is currently running. Wait a moment and try again.",
                    )

            # Drain in-flight HTTP requests (bounded). If this restore request itself was counted
            # by RestoreGateMiddleware, wait until only this request remains (`inflight <= 1`).
            expected_self = 1 if getattr(request.state, "restore_gate_counted", False) else 0
            deadline = time.monotonic() + _DRAIN_TIMEOUT_SECONDS
            while True:
                with self._lock:
                    inflight = self._in_flight
                if inflight <= expected_self:
                    break
                if time.monotonic() >= deadline:
                    raise HTTPException(
                        status_code=409,
                        detail="Other requests are still finishing. Try restoring again in a moment.",
                    )
                await asyncio.sleep(0.02)

            # Re-verify sample mode and caller session after draining.
            if self._data_mode.current_mode() == "sample":
                raise HTTPException(
                    status_code=400,
                    detail="In-app restore is not available in sample mode. Leave sample mode first.",
                )
            auth_conn = connect_ro(cfg.db_path)
            try:
                require_full_session(request, auth_conn, cfg, touch=False)
            finally:
                auth_conn.close()

            # Re-check job locks one last time right before closing cache & swapping.
            ext_jobs = running_jobs(cfg)
            if ext_jobs:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        f"A background job ({', '.join(ext_jobs)}) is currently running. "
                        "Wait for it to finish before restoring."
                    ),
                )

            try:
                new_cookie_secure = predict_restored_cookie_secure(
                    cfg,
                    launch_mode=self._launch_mode,
                    runtime_port=self._runtime_port,
                    restored_config_toml=restored_config_toml,
                    replaces_config=replaces_config,
                )
            except RestoreError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            preserve_session = _can_preserve_session_cookie(request, cfg, new_cookie_secure)
            user_agent = request.headers.get("user-agent")

            # Close LedgerCache connection so SQLite sees no lingering reader in this process.
            self._data_mode.real_cache.close()

            # Run the actual swap + reload in a shielded worker thread so client disconnect mid-swap
            # cannot abort cleanup or prematurely reopen the gate before the worker finishes.
            worker_future = asyncio.ensure_future(
                asyncio.to_thread(
                    self._run_swap_and_reload_sync,
                    cfg,
                    request,
                    restore_fn,
                    preserve_session,
                    user_agent,
                    scheduler_paused,
                )
            )
            handed_off = True

            def _consume_worker_done(fut: asyncio.Future[Any]) -> None:
                if fut.cancelled():
                    return
                exc = fut.exception()
                if exc is not None and not isinstance(exc, HTTPException):
                    log.warning("Restore worker finished with error after disconnect: %s", exc)

            worker_future.add_done_callback(_consume_worker_done)
            return await asyncio.shield(worker_future)
        except BaseException:
            # Only reopen the gate here if we failed BEFORE handing off to
            # `_run_swap_and_reload_sync` (which always reopens the gate in its own finally).
            if not handed_off and self.is_restoring():
                self._reopen_gate(resume_scheduler=scheduler_paused)
            raise

    def _run_swap_and_reload_sync(
        self,
        old_cfg: Config,
        request: Request,
        restore_fn: Callable[[Callable[[sqlite3.Connection], None], DatabaseAccessLock | None], Any],
        preserve_session: bool,
        user_agent: str | None,
        scheduler_paused: bool,
    ) -> CoordinatedRestoreOutcome:
        minted_session: list[SessionInfo] = []

        def _post_stage_hook(conn: sqlite3.Connection) -> None:
            conn.execute("DELETE FROM sessions")
            conn.execute("DELETE FROM start_signin_codes")
            conn.execute("DELETE FROM bootstrap_tokens")
            if preserve_session:
                minted_session.append(
                    create_session_in_tx(conn, scope="full", user_agent=user_agent)
                )

        try:
            try:
                result = restore_fn(_post_stage_hook, self._db_lock)
            except DatabaseInUseError as exc:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        "Cannot restore while another Chavanni process (such as a separate "
                        "Docker scheduler container or CLI command) is using the database. "
                        "Stop the other process and try again, or use `chavanni restore`."
                    ),
                ) from exc
            except RestoreError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc

            # Restore committed on disk! From here on, any unexpected error must NOT say
            # "Nothing was changed".
            try:
                reloaded = Config.load(
                    data_dir=old_cfg.data_dir,
                    config_dir=old_cfg.config_dir,
                )
                if self._launch_mode == "start" and self._runtime_port is not None:
                    from chavanni.cli.start import start_mode_config

                    reloaded = start_mode_config(reloaded, self._runtime_port)

                self._config_holder.set(reloaded)
                self._app.state.config = reloaded
                self._app.state.real_config = reloaded
                self._data_mode.reload_after_restore(reloaded)

                from chavanni.web.routes.imports import clear_preview_cache

                clear_preview_cache()
                clear_challenges()
                import_prices.clear_attempted_cache()
                _reregister_prans_from_db(reloaded.db_path)

                has_matching_passkey = True
                passkey_warning: str | None = None
                if self._launch_mode == "web":
                    rp_id, _rp_err = webauthn_status(request, reloaded)
                    check_conn = connect_ro(reloaded.db_path)
                    try:
                        matching = passkeys_for_rp(
                            check_conn, rp_id, launch_mode=self._launch_mode
                        )
                    finally:
                        check_conn.close()
                    has_matching_passkey = len(matching) > 0
                    if not has_matching_passkey:
                        passkey_warning = (
                            "The restored backup has no passkey for this server address. "
                            "Register a new passkey in Settings → Security & Secrets before "
                            "signing out, or keep your recovery key handy."
                        )
            except Exception as exc:
                log.exception("Backup restored on disk, but post-restore reload failed")
                raise PostRestoreReloadError(
                    "The backup was restored on disk, but Chavanni could not finish reloading "
                    f"its in-memory state ({exc}). Restart Chavanni and reload the page."
                ) from exc

            new_sess = minted_session[0] if minted_session else None
            return CoordinatedRestoreOutcome(
                result=result,
                reloaded_config=reloaded,
                new_session=new_sess,
                session_preserved=new_sess is not None,
                reauth_required=new_sess is None,
                has_matching_passkey=has_matching_passkey,
                passkey_warning=passkey_warning,
            )
        finally:
            self._reopen_gate(resume_scheduler=scheduler_paused)


class RestoreGateMiddleware:
    """Pure ASGI gate that returns 503 during restore and tracks in-flight requests for drain."""

    def __init__(self, app: Any, coordinator: RestoreCoordinator) -> None:
        self.app = app
        self.coordinator = coordinator

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "") or "/"
        method = str(scope.get("method", "GET")).upper()
        if method == "GET" and path == "/api/health":
            await self.app(scope, receive, send)
            return

        if not self.coordinator.enter_request():
            body = json.dumps(
                {"detail": "A backup restore is in progress. Try again in a moment."}
            ).encode("utf-8")
            headers = [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode("ascii")),
                (b"retry-after", b"2"),
                (b"cache-control", b"no-store"),
            ]
            await send({"type": "http.response.start", "status": 503, "headers": headers})
            await send({"type": "http.response.body", "body": body})
            return

        scope.setdefault("state", {})["restore_gate_counted"] = True
        try:
            await self.app(scope, receive, send)
        finally:
            self.coordinator.exit_request()
