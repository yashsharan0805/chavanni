"""API integration tests for in-app backup restore and diagnostics endpoints (#228)."""

from __future__ import annotations

import asyncio
import fcntl
import json
import logging
import multiprocessing
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from chavanni.cli.start import start_mode_config
from chavanni.core import install_kind
from chavanni.core.config import Config
from chavanni.core.db.backup import write_checked_backup
from chavanni.core.db.connect import SCHEMA_VERSION, connect_rw, write_tx
from chavanni.core.db.full_backup import create_full_backup_file
from chavanni.core.db.migrate import migrate
from chavanni.core.db.restore import LOCK_FILENAME, database_access_lock
from chavanni.core.diagnostics import get_diagnostics_ring_handler
from chavanni.core.secrets import get_secret, set_secret
from chavanni.web.app import create_app
from chavanni.web.auth import create_session, session_cookie_name


def _make_cfg(tmp_path: Path, *, cookie_secure: bool = False) -> Config:
    data_dir = tmp_path / "data"
    config_dir = tmp_path / "config"
    config_dir.mkdir(parents=True, exist_ok=True)
    (config_dir / "config.toml").write_text(
        f"[web]\ncookie_secure = {'true' if cookie_secure else 'false'}\n",
        encoding="utf-8",
    )
    cfg = Config.load(data_dir=data_dir, config_dir=config_dir)
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    return cfg


def _seed_pan(db_path: Path, pan: str, label: str) -> None:
    conn = connect_rw(db_path)
    try:
        with write_tx(conn):
            conn.execute(
                "INSERT OR REPLACE INTO pans (pan, label, is_primary, created_at) "
                "VALUES (?, ?, 1, '2026-01-01T00:00:00Z')",
                (pan, label),
            )
    finally:
        conn.close()


def _authed_headers(client: TestClient, cfg: Config, *, origin: str = "http://testserver") -> dict[str, str]:
    conn = connect_rw(cfg.db_path)
    try:
        sess = create_session(conn, scope="full", device="Test Browser")
    finally:
        conn.close()
    client.cookies.set(session_cookie_name(cfg), sess.session_id)
    return {"Origin": origin}


def _hold_shared_db_lock(lock_path_str: str, ready_q: multiprocessing.Queue, release_ev) -> None:
    with open(lock_path_str, "a") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_SH | fcntl.LOCK_NB)
        ready_q.put("locked")
        release_ev.wait(timeout=10.0)
        fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def test_local_db_and_prerestore_bundle_restore_clears_cache_and_scrubs_sessions(
    tmp_path: Path,
) -> None:
    cfg = _make_cfg(tmp_path)
    _seed_pan(cfg.db_path, "ABCDE1234F", "Before Mutation")

    # Create an extra session that will be baked into the backup
    conn = connect_rw(cfg.db_path)
    try:
        old_sess = create_session(conn, scope="full", device="Old Stale Device")
        backup_path = cfg.backups_dir / "daily" / "chavanni-2026-01-01.db"
        backup_path.parent.mkdir(parents=True, exist_ok=True)
        write_checked_backup(conn, backup_path)
    finally:
        conn.close()

    # Mutate DB after backup
    _seed_pan(cfg.db_path, "ABCDE1234F", "After Mutation")

    with database_access_lock(cfg) as db_lock:
        app = create_app(cfg, held_db_lock=db_lock)
        with TestClient(app) as client:
            headers = _authed_headers(client, cfg)

            # Prime LedgerCache so we verify it is cleared on restore
            meta_before = client.get("/api/meta", headers=headers)
            assert meta_before.status_code == 200
            assert meta_before.json()["pans"][0]["label"] == "After Mutation"

            # Restore local .db backup
            res = client.post(
                "/api/backup/restore",
                json={"kind": "daily", "name": backup_path.name, "confirm": True},
                headers=headers,
            )
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["restored"] is True
            assert body["session_preserved"] is True
            assert body["reauth_required"] is False
            assert body["saved_current_name"] is not None
            assert body["saved_current_verified"] is True
            assert body["has_matching_passkey"] is False
            assert body["passkey_warning"] is not None

            # Caller's fresh cookie works immediately and LedgerCache reflects restored data
            meta_after = client.get("/api/meta", headers=headers)
            assert meta_after.status_code == 200
            assert meta_after.json()["pans"][0]["label"] == "Before Mutation"

            # Resurrected session from the backup was scrubbed!
            stale_client = TestClient(app)
            stale_client.cookies.set(session_cookie_name(cfg), old_sess.session_id)
            assert stale_client.get("/api/meta").status_code == 401

            # Restore the pre-restore entry to undo back to "After Mutation"
            saved_name = body["saved_current_name"]
            res_undo = client.post(
                "/api/backup/restore",
                json={"kind": "pre-restore", "name": saved_name, "confirm": True},
                headers=headers,
            )
            assert res_undo.status_code == 200, res_undo.text
            meta_undone = client.get("/api/meta", headers=headers)
            assert meta_undone.status_code == 200
            assert meta_undone.json()["pans"][0]["label"] == "After Mutation"


def test_encrypted_full_backup_upload_restore_and_error_cases(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    _seed_pan(cfg.db_path, "ABCDE1234F", "Encrypted Original")
    (cfg.imports_dir / "statement.csv").write_text("date,amount\n2026-01-01,100\n", encoding="utf-8")
    conn = connect_rw(cfg.db_path)
    try:
        set_secret(conn, cfg, "cas_pwd", "super-secret-cas-123")
        enc_file = tmp_path / "backup.chavanni-backup"
        create_full_backup_file(cfg, conn, "long-valid-passphrase-123", enc_file)
    finally:
        conn.close()

    # Mutate DB, imports, and secret after backup
    _seed_pan(cfg.db_path, "ABCDE1234F", "Mutated State")
    (cfg.imports_dir / "statement.csv").unlink()

    with database_access_lock(cfg) as db_lock:
        app = create_app(cfg, held_db_lock=db_lock)
        with TestClient(app) as client:
            headers = _authed_headers(client, cfg)

            # Wrong passphrase -> 400
            bad_res = client.post(
                "/api/backup/restore/upload",
                files={"file": ("backup.chavanni-backup", enc_file.read_bytes(), "application/octet-stream")},
                data={"passphrase": "wrong-passphrase-0000", "confirm": "true"},
                headers=headers,
            )
            assert bad_res.status_code == 400
            assert "Wrong passphrase" in bad_res.json()["detail"]

            # Correct passphrase -> 200, DB + master key + imports restored
            ok_res = client.post(
                "/api/backup/restore/upload",
                files={"file": ("backup.chavanni-backup", enc_file.read_bytes(), "application/octet-stream")},
                data={"passphrase": "long-valid-passphrase-123", "confirm": "true"},
                headers=headers,
            )
            assert ok_res.status_code == 200, ok_res.text
            body = ok_res.json()
            assert body["restored"] is True
            assert body["master_key_restored"] is True
            assert body["statements_restored"] == 1
            assert body["config_restored"] is True
            assert body["session_preserved"] is True

            assert (cfg.imports_dir / "statement.csv").is_file()
            c = connect_rw(cfg.db_path)
            try:
                assert get_secret(c, cfg, "cas_pwd") == "super-secret-cas-123"
            finally:
                c.close()
            meta = client.get("/api/meta", headers=headers)
            assert meta.status_code == 200
            assert meta.json()["pans"][0]["label"] == "Encrypted Original"


def test_oversized_upload_returns_413_without_buffering(tmp_path: Path, monkeypatch) -> None:
    import chavanni.web.request_limits as rl

    cfg = _make_cfg(tmp_path)
    # Temporarily shrink the upload limit to 64 KiB for a fast test
    monkeypatch.setattr(rl, "FULL_BACKUP_UPLOAD_REQUEST_LIMIT", 64 * 1024)

    with database_access_lock(cfg) as db_lock:
        app = create_app(cfg, held_db_lock=db_lock)
        with TestClient(app) as client:
            headers = _authed_headers(client, cfg)
            big_payload = b"x" * (128 * 1024)
            res = client.post(
                "/api/backup/restore/upload",
                files={"file": ("huge.chavanni-backup", big_payload, "application/octet-stream")},
                data={"passphrase": "long-valid-passphrase-123", "confirm": "true"},
                headers=headers,
            )
            assert res.status_code == 413
            assert "too large" in res.json()["detail"].lower()


def test_restore_safety_refusals(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = _make_cfg(tmp_path)
    backup_path = cfg.backups_dir / "daily" / "chavanni-2026-01-01.db"
    backup_path.parent.mkdir(parents=True, exist_ok=True)
    conn = connect_rw(cfg.db_path)
    try:
        write_checked_backup(conn, backup_path)
    finally:
        conn.close()

    with database_access_lock(cfg) as db_lock:
        app = create_app(cfg, held_db_lock=db_lock)
        with TestClient(app) as client:
            headers = _authed_headers(client, cfg)
            coord = app.state.restore_coordinator

            # 1. confirm=false -> 400
            r_no_confirm = client.post(
                "/api/backup/restore",
                json={"kind": "daily", "name": backup_path.name, "confirm": False},
                headers=headers,
            )
            assert r_no_confirm.status_code == 400

            # 2. Active import -> 409
            with coord.track_import():
                r_imp = client.post(
                    "/api/backup/restore",
                    json={"kind": "daily", "name": backup_path.name, "confirm": True},
                    headers=headers,
                )
                assert r_imp.status_code == 409
                assert "import" in r_imp.json()["detail"].lower()

            # 3. Active job -> 409
            with coord.track_job():
                r_job = client.post(
                    "/api/backup/restore",
                    json={"kind": "daily", "name": backup_path.name, "confirm": True},
                    headers=headers,
                )
                assert r_job.status_code == 409
                assert "job" in r_job.json()["detail"].lower()

            # 4. Concurrent request during active restore -> 503 with Retry-After
            with coord._lock:
                coord._restoring = True
            try:
                r_503 = client.get("/api/meta", headers=headers)
                assert r_503.status_code == 503
                assert r_503.headers.get("retry-after") == "2"
                # /api/health remains exempt
                assert client.get("/api/health").status_code == 200
            finally:
                with coord._lock:
                    coord._restoring = False

            # 5. External process holding database.lock -> 409 with actionable message
            ctx = multiprocessing.get_context("spawn")
            ready_q: multiprocessing.Queue = ctx.Queue()
            release_ev = ctx.Event()
            holder = ctx.Process(
                target=_hold_shared_db_lock,
                args=(str(cfg.locks_dir / LOCK_FILENAME), ready_q, release_ev),
            )
            holder.start()
            try:
                assert ready_q.get(timeout=5) == "locked"
                r_ext = client.post(
                    "/api/backup/restore",
                    json={"kind": "daily", "name": backup_path.name, "confirm": True},
                    headers=headers,
                )
                assert r_ext.status_code == 409
                assert "another chavanni process" in r_ext.json()["detail"].lower()
                # The Compose setup always has a scheduler container, so give its command.
                monkeypatch.setenv("CHAVANNI_IN_DOCKER", "1")
                r_docker = client.post(
                    "/api/backup/restore",
                    json={"kind": "daily", "name": backup_path.name, "confirm": True},
                    headers=headers,
                )
                assert r_docker.status_code == 409
                assert "docker compose stop scheduler" in r_docker.json()["detail"]
                # The desktop app has neither a separate scheduler nor a `chavanni` command.
                monkeypatch.delenv("CHAVANNI_IN_DOCKER")
                monkeypatch.setattr(install_kind, "SOURCE_ROOT", tmp_path)
                r_app = client.post(
                    "/api/backup/restore",
                    json={"kind": "daily", "name": backup_path.name, "confirm": True},
                    headers=headers,
                )
                assert r_app.status_code == 409
                assert "AI app" in r_app.json()["detail"]
                assert "`" not in r_app.json()["detail"]
            finally:
                release_ev.set()
                holder.join(timeout=5)

            # 6. Sample mode -> 400
            r_enter = client.post("/api/sample-data/enter", headers=headers)
            assert r_enter.status_code == 200
            try:
                r_sample = client.post(
                    "/api/backup/restore",
                    json={"kind": "daily", "name": backup_path.name, "confirm": True},
                    headers=headers,
                )
                assert r_sample.status_code == 400
                assert "sample" in r_sample.json()["detail"].lower()
            finally:
                client.post(
                    "/api/sample-data/leave",
                    headers={**headers, "X-Chavanni-Data-Mode": "sample"},
                )


def test_start_mode_preserves_start_config_and_session(tmp_path: Path) -> None:
    # config.toml has cookie_secure = true, but start mode overrides to cookie_secure = false
    cfg = _make_cfg(tmp_path, cookie_secure=True)
    start_cfg = start_mode_config(cfg, 8765)
    _seed_pan(cfg.db_path, "ABCDE1234F", "Start Mode Original")
    conn = connect_rw(cfg.db_path)
    try:
        enc_file = tmp_path / "start-full.chavanni-backup"
        create_full_backup_file(cfg, conn, "start-passphrase-1234", enc_file)
    finally:
        conn.close()

    with database_access_lock(start_cfg) as db_lock:
        app = create_app(
            start_cfg,
            launch_mode="start",
            runtime_port=8765,
            held_db_lock=db_lock,
        )
        with TestClient(app) as client:
            headers = _authed_headers(client, start_cfg, origin="http://chavanni.localhost:8765")
            res = client.post(
                "/api/backup/restore/upload",
                files={"file": ("start-full.chavanni-backup", enc_file.read_bytes(), "application/octet-stream")},
                data={"passphrase": "start-passphrase-1234", "confirm": "true"},
                headers=headers,
            )
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["session_preserved"] is True
            assert body["passkey_warning"] is None
            # In-memory config still has start_mode_config overrides!
            assert app.state.config_holder.current.cookie_secure is False
            assert app.state.config_holder.current.hostname == "chavanni.localhost"


def test_web_mode_cookie_secure_mismatch_requires_reauth(tmp_path: Path) -> None:
    # Backup has cookie_secure = true, live server has cookie_secure = false over plain HTTP
    cfg = _make_cfg(tmp_path, cookie_secure=True)
    conn = connect_rw(cfg.db_path)
    try:
        enc_file = tmp_path / "secure-cfg.chavanni-backup"
        create_full_backup_file(cfg, conn, "secure-passphrase-1234", enc_file)
    finally:
        conn.close()

    # Switch live config to cookie_secure = false
    (cfg.config_dir / "config.toml").write_text("[web]\ncookie_secure = false\n", encoding="utf-8")
    insecure_cfg = Config.load(data_dir=cfg.data_dir, config_dir=cfg.config_dir)

    with database_access_lock(insecure_cfg) as db_lock:
        app = create_app(insecure_cfg, launch_mode="web", held_db_lock=db_lock)
        with TestClient(app) as client:
            headers = _authed_headers(client, insecure_cfg)
            res = client.post(
                "/api/backup/restore/upload",
                files={"file": ("secure-cfg.chavanni-backup", enc_file.read_bytes(), "application/octet-stream")},
                data={"passphrase": "secure-passphrase-1234", "confirm": "true"},
                headers=headers,
            )
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["session_preserved"] is False
            assert body["reauth_required"] is True
            assert app.state.config_holder.current.cookie_secure is True


def test_diagnostics_endpoints_auth_redaction_and_sample_mode(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    _seed_pan(cfg.db_path, "ABCDE1234F", "Diag Person")

    with database_access_lock(cfg) as db_lock:
        app = create_app(cfg, held_db_lock=db_lock)
        with TestClient(app) as client:
            # Unauthenticated -> 401
            assert client.get("/api/settings/diagnostics").status_code == 401
            assert client.get("/api/settings/diagnostics/download").status_code == 401

            headers = _authed_headers(client, cfg)
            handler = get_diagnostics_ring_handler()
            handler.clear()
            logging.getLogger("chavanni.scheduler").info(
                "Scheduled tick for PAN ABCDE1234F token=chv_secret123"
            )

            r_json = client.get("/api/settings/diagnostics?lines=50", headers=headers)
            assert r_json.status_code == 200
            assert r_json.headers.get("cache-control") == "no-store"
            data = r_json.json()
            assert data["schema_version"] == SCHEMA_VERSION
            assert data["log_source"] == "memory"
            joined = "\n".join(data["lines"])
            assert "ABCDE1234F" not in joined
            assert "chv_secret123" not in joined
            assert "******234F" in joined

            r_dl = client.get("/api/settings/diagnostics/download?lines=100", headers=headers)
            assert r_dl.status_code == 200
            assert r_dl.headers.get("cache-control") == "no-store"
            assert "attachment;" in r_dl.headers.get("content-disposition", "")
            assert "chavanni-diagnostics-" in r_dl.headers.get("content-disposition", "")
            assert "ABCDE1234F" not in r_dl.text
            assert "chv_secret123" not in r_dl.text

            # Also works in sample mode
            assert client.post("/api/sample-data/enter", headers=headers).status_code == 200
            try:
                r_sample = client.get("/api/settings/diagnostics?lines=50", headers=headers)
                assert r_sample.status_code == 200
                assert r_sample.json()["data_mode"] == "sample"
            finally:
                client.post(
                    "/api/sample-data/leave",
                    headers={**headers, "X-Chavanni-Data-Mode": "sample"},
                )


def test_chunked_streaming_upload_without_content_length_returns_413(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify streaming counting_receive enforces limit when Content-Length header is absent."""
    import chavanni.web.request_limits as rl

    cfg = _make_cfg(tmp_path)
    monkeypatch.setattr(rl, "FULL_BACKUP_UPLOAD_REQUEST_LIMIT", 16 * 1024)

    conn = connect_rw(cfg.db_path)
    try:
        sess = create_session(conn, scope="full", device="Chunked Test")
    finally:
        conn.close()
    cookie_hdr = f"{session_cookie_name(cfg)}={sess.session_id}".encode("ascii")

    app = create_app(cfg)

    async def _run_raw_chunked_asgi() -> tuple[int, dict[str, object]]:
        # Send valid multipart chunks totaling > 16 KiB with NO Content-Length header
        boundary = b"----chavanniboundary"
        part_header = (
            b"--" + boundary + b"\r\n"
            b'Content-Disposition: form-data; name="file"; filename="big.chavanni-backup"\r\n'
            b"Content-Type: application/octet-stream\r\n\r\n"
        )
        chunks = [part_header + (b"A" * 8192), b"B" * 8192, b"C" * 8192]
        idx = 0
        sent_messages: list[dict[str, object]] = []

        async def receive() -> dict[str, object]:
            nonlocal idx
            if idx < len(chunks):
                chunk = chunks[idx]
                idx += 1
                return {"type": "http.request", "body": chunk, "more_body": idx < len(chunks)}
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(message: dict[str, object]) -> None:
            sent_messages.append(message)

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/api/backup/restore/upload",
            "raw_path": b"/api/backup/restore/upload",
            "query_string": b"",
            "headers": [
                (b"host", b"testserver"),
                (b"origin", b"http://testserver"),
                (b"cookie", cookie_hdr),
                (b"content-type", b"multipart/form-data; boundary=----chavanniboundary"),
                (b"transfer-encoding", b"chunked"),
            ],
        }
        await app(scope, receive, send)
        start = next(m for m in sent_messages if m["type"] == "http.response.start")
        body = b"".join(
            bytes(m.get("body", b""))  # type: ignore[arg-type]
            for m in sent_messages
            if m["type"] == "http.response.body"
        )
        return int(start["status"]), json.loads(body.decode("utf-8"))  # type: ignore[arg-type]

    status_code, payload = asyncio.run(_run_raw_chunked_asgi())
    assert status_code == 413
    assert "too large" in str(payload["detail"]).lower()


def test_cancelled_error_mid_swap_keeps_gate_closed_until_worker_finishes(tmp_path: Path) -> None:
    """If the HTTP request is cancelled mid-swap, the gate stays closed until the worker ends."""
    from starlette.requests import Request as StarletteRequest

    cfg = _make_cfg(tmp_path)
    conn = connect_rw(cfg.db_path)
    try:
        sess = create_session(conn, scope="full", device="Cancel Test")
    finally:
        conn.close()

    app = create_app(cfg)
    coord = app.state.restore_coordinator

    worker_started = threading.Event()
    release_worker = threading.Event()

    def _slow_restore(_post_stage_hook, _db_lock):
        worker_started.set()
        release_worker.wait(timeout=5.0)
        from chavanni.core.db.restore import RestoreResult

        return RestoreResult(
            source=cfg.db_path,
            source_version=SCHEMA_VERSION,
            restored_version=SCHEMA_VERSION,
            saved_current=None,
            saved_current_verified=False,
        )

    async def _run() -> None:
        cookie_hdr = f"{session_cookie_name(cfg)}={sess.session_id}".encode("ascii")
        scope = {
            "type": "http",
            "app": app,
            "method": "POST",
            "scheme": "http",
            "path": "/api/backup/restore",
            "headers": [
                (b"host", b"testserver"),
                (b"origin", b"http://testserver"),
                (b"cookie", cookie_hdr),
            ],
            "query_string": b"",
            "state": {},
        }
        req = StarletteRequest(scope)
        task = asyncio.create_task(
            coord.execute_restore(
                req,
                restore_fn=_slow_restore,
                replaces_config=False,
            )
        )
        # Wait for the worker thread to enter _slow_restore
        for _ in range(100):
            if worker_started.is_set():
                break
            await asyncio.sleep(0.01)
        assert worker_started.is_set()
        assert coord.is_restoring() is True

        # Cancel the HTTP task (simulating client disconnect mid-swap)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

        # Gate MUST still be closed while worker is running!
        assert coord.is_restoring() is True

        # Now let worker finish and verify gate reopens cleanly
        release_worker.set()
        for _ in range(100):
            if not coord.is_restoring():
                break
            await asyncio.sleep(0.01)
        assert coord.is_restoring() is False

    asyncio.run(_run())


def test_concurrent_restore_blocked_at_gate_with_503_without_opening_sqlite(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _make_cfg(tmp_path)
    with database_access_lock(cfg) as db_lock:
        app = create_app(cfg, held_db_lock=db_lock)
        with TestClient(app) as client:
            headers = _authed_headers(client, cfg)
            coord = app.state.restore_coordinator

            opened_db = False

            def _fail_if_db_opened(*_args, **_kwargs):
                nonlocal opened_db
                opened_db = True
                raise AssertionError("SQLite must not be opened while restore gate is closed")

            with coord._lock:
                coord._restoring = True
            try:
                monkeypatch.setattr("chavanni.web.routes.settings.connect_rw", _fail_if_db_opened)
                r = client.post(
                    "/api/backup/restore",
                    json={"kind": "daily", "name": "chavanni-2026-01-01.db", "confirm": True},
                    headers=headers,
                )
                assert r.status_code == 503
                assert r.headers.get("retry-after") == "2"
                assert opened_db is False
            finally:
                with coord._lock:
                    coord._restoring = False


def test_managed_scheduler_stays_alive_after_pause_timeout(tmp_path: Path) -> None:
    from chavanni.core.scheduler import ManagedScheduler

    cfg = _make_cfg(tmp_path)
    job_started = threading.Event()
    release_job = threading.Event()

    def _slow_runner(_cfg: Config, _job_name: str) -> object:
        job_started.set()
        release_job.wait(timeout=5.0)
        return type("Res", (), {"status": "ok"})()

    sched = ManagedScheduler(
        lambda: cfg,
        poll_seconds=1.0,
        shutdown_timeout=5.0,
        emit_stdout=False,
        runner=_slow_runner,
    )
    sched.start()
    try:
        assert job_started.wait(timeout=5.0)
        # Pause times out because _slow_runner is still running
        assert sched.pause(timeout=0.05) is False
        # Scheduler thread MUST remain alive!
        assert sched.is_alive() is True

        # Once the slow job finishes, pause() succeeds cleanly and resume() keeps it alive
        release_job.set()
        assert sched.pause(timeout=3.0) is True
        assert sched.is_alive() is True
        sched.resume(initial_delay=0.1)
        time.sleep(0.05)
        assert sched.is_alive() is True
    finally:
        release_job.set()
        sched.stop()


def test_corrupt_config_in_prerestore_bundle_returns_400_and_reload_error_returns_500(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _make_cfg(tmp_path)
    _seed_pan(cfg.db_path, "ABCDE1234F", "Live Person")

    # Build a pre-restore bundle with corrupt config.toml
    bundle_dir = cfg.backups_dir / "pre-restore" / "chavanni-pre-restore-20260101T000000-abcdef123456"
    bundle_dir.mkdir(parents=True, exist_ok=True)
    conn = connect_rw(cfg.db_path)
    try:
        write_checked_backup(conn, bundle_dir / "chavanni.db")
    finally:
        conn.close()
    (bundle_dir / "bundle.json").write_text('{"format": 1, "verified": true}\n', encoding="utf-8")
    (bundle_dir / "config.toml").write_text("[web\nbroken = true\n", encoding="utf-8")

    # Also create a valid daily backup for the PostRestoreReloadError test
    daily_db = cfg.backups_dir / "daily" / "chavanni-2026-01-01.db"
    daily_db.parent.mkdir(parents=True, exist_ok=True)
    conn = connect_rw(cfg.db_path)
    try:
        write_checked_backup(conn, daily_db)
    finally:
        conn.close()

    with database_access_lock(cfg) as db_lock:
        app = create_app(cfg, held_db_lock=db_lock)
        with TestClient(app) as client:
            headers = _authed_headers(client, cfg)

            # 1. Corrupt config.toml in pre-restore bundle -> 400 (NOT 500)
            r_bad = client.post(
                "/api/backup/restore",
                json={"kind": "pre-restore", "name": bundle_dir.name, "confirm": True},
                headers=headers,
            )
            assert r_bad.status_code == 400
            assert "Nothing was changed" in r_bad.json()["detail"]

            # 2. Simulated post-restore reload failure -> 500 clearly stating backup WAS restored
            def _boom(*_args, **_kwargs):
                raise RuntimeError("simulated reload failure")

            monkeypatch.setattr(app.state.data_mode, "reload_after_restore", _boom)
            r_reload = client.post(
                "/api/backup/restore",
                json={"kind": "daily", "name": daily_db.name, "confirm": True},
                headers=headers,
            )
            assert r_reload.status_code == 500
            detail = r_reload.json()["detail"]
            assert "restored on disk" in detail.lower()
            assert "nothing was changed" not in detail.lower()

