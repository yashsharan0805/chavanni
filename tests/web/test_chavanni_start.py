"""Focused tests for issue #219: `chavanni start`, local sign-in handoff, runtime coordination."""

from __future__ import annotations

import asyncio
import csv
import io
import json
import logging
import os
import re
import socket
import sqlite3
import stat
import subprocess
import sys
import threading
import time
import urllib.parse
import zipfile
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from chavanni.cli import main as cli_main
from chavanni.cli import start as start_cli
from chavanni.core.config import Config
from chavanni.core.db.connect import SCHEMA_VERSION, connect_rw, write_tx
from chavanni.core.db.migrate import migrate
from chavanni.core.ingest.models import IngestionError
from chavanni.core.ingest.pipeline import commit_import, preview_import
from chavanni.core.ledger_export import (
    export_ledger_archive,
    parse_ledger_export,
)
from chavanni.core.log_redaction import PanRedactingFilter, redact_text
from chavanni.core.scheduler import SCHEDULED_JOBS, update_job_schedule
from chavanni.core.seed_demo import seed_demo_data
from chavanni.web import auth as web_auth
from chavanni.web.app import create_app
from chavanni.web.auth import (
    LOCAL_START_HOST,
    create_session,
    issue_bootstrap_token,
    issue_start_signin_code,
    session_cookie_name,
)
from chavanni.web.runtime_state import (
    RuntimeHeartbeat,
    RuntimeRecord,
    WebProcessLock,
    read_runtime_record,
    remove_stale_runtime_record,
    runtime_record_path,
    write_runtime_record,
    write_runtime_record_if_owner,
)

verify_running_start_instance = start_cli.verify_running_start_instance

ORIGIN_FORM = {"content-type": "application/x-www-form-urlencoded"}
ORIGIN_JSON = {"content-type": "application/json"}


@pytest.fixture(autouse=True)
def _fake_spa_static_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Provide a self-contained fake frontend build so tests pass on clean CI checkouts."""
    static_dir = tmp_path / "_fake_static"
    static_dir.mkdir(parents=True, exist_ok=True)
    (static_dir / "index.html").write_text("<!doctype html><html></html>\n", encoding="utf-8")
    monkeypatch.setattr(start_cli.spa, "STATIC_DIR", static_dir)
    return static_dir


def _mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def _cfg(tmp_path: Path, name: str = "data") -> Config:
    cfg = Config.load(data_dir=tmp_path / name, config_dir=tmp_path / f"{name}-cfg")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    return cfg


def _start_app(
    cfg: Config,
    *,
    port: int = 8765,
    instance_id: str = "start-instance",
    **kwargs: Any,
):
    start_cfg = start_cli.start_mode_config(cfg, port)
    return (
        create_app(
            start_cfg,
            launch_mode="start",
            expected_host=f"{LOCAL_START_HOST}:{port}",
            instance_id=instance_id,
            **kwargs,
        ),
        start_cfg,
    )


def _asgi_call(
    app: Any,
    method: str,
    path: str,
    *,
    headers: list[tuple[str, str]],
    body: bytes = b"",
    host_port: int = 8765,
) -> tuple[int, dict[str, str], bytes]:
    async def call() -> tuple[int, dict[str, str], bytes]:
        scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "method": method,
            "scheme": "http",
            "path": path,
            "raw_path": path.encode("ascii"),
            "query_string": b"",
            "root_path": "",
            "headers": [
                (key.lower().encode("latin-1"), value.encode("latin-1"))
                for key, value in headers
            ],
            "client": ("127.0.0.1", 51234),
            "server": (LOCAL_START_HOST, host_port),
        }
        messages: list[dict[str, Any]] = []
        sent = False

        async def receive() -> dict[str, Any]:
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": body, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(message: dict[str, Any]) -> None:
            messages.append(message)

        await asyncio.wait_for(app(scope, receive, send), timeout=5)
        start = next(m for m in messages if m["type"] == "http.response.start")
        hdrs: dict[str, str] = {}
        for raw_key, raw_value in start["headers"]:
            key = raw_key.decode("latin-1").lower()
            value = raw_value.decode("latin-1")
            hdrs[key] = f"{hdrs[key]}, {value}" if key in hdrs else value
        payload = b"".join(
            m.get("body", b"") for m in messages if m["type"] == "http.response.body"
        )
        return int(start["status"]), hdrs, payload

    return asyncio.run(call())


def _issue_code(cfg: Config, instance_id: str, handoff_file: str | None = None) -> str:
    conn = connect_rw(cfg.db_path)
    try:
        return issue_start_signin_code(conn, instance_id, handoff_file=handoff_file)
    finally:
        conn.close()


def _session_count(cfg: Config) -> int:
    conn = connect_rw(cfg.db_path)
    try:
        return int(conn.execute("SELECT count(*) FROM sessions").fetchone()[0])
    finally:
        conn.close()


def _disable_scheduled_jobs(cfg: Config) -> None:
    conn = connect_rw(cfg.db_path)
    try:
        for spec in SCHEDULED_JOBS:
            update_job_schedule(conn, spec.job_name, enabled=False, cron=spec.default_cron)
    finally:
        conn.close()


# --- AllowedHostMiddleware (outermost) ----------------------------------------------------------


_HOST_PATHS = [
    ("GET", "/api/health", b"", []),
    ("GET", "/mcp", b"", []),
    ("GET", "/api/auth/status", b"", []),
    (
        "POST",
        "/api/auth/start-signin",
        b"code=chvs_invalid_token_value_1234567890",
        [("content-type", "application/x-www-form-urlencoded"), ("origin", "null")],
    ),
    ("GET", "/", b"", []),
]


@pytest.mark.parametrize(("method", "path", "body", "extra"), _HOST_PATHS)
@pytest.mark.parametrize(
    "host_headers",
    [
        [("host", "evil.com:8765")],
        [("host", "localhost:8765")],
        [("host", "127.0.0.1:8765")],
        [("host", "chavanni.localhost:8766")],
        [],
        [("host", "chavanni.localhost:8765"), ("host", "chavanni.localhost:8765")],
        [("host", "chavanni.localhost:8765"), ("host", "evil.com:8765")],
    ],
    ids=[
        "evil-host",
        "localhost-host",
        "ip-host",
        "wrong-port",
        "missing-host",
        "duplicate-host",
        "duplicate-mixed-host",
    ],
)
def test_outermost_allowed_host_refuses_every_wrong_host_with_security_headers(
    tmp_path: Path,
    method: str,
    path: str,
    body: bytes,
    extra: list[tuple[str, str]],
    host_headers: list[tuple[str, str]],
) -> None:
    cfg = _cfg(tmp_path)
    app, _ = _start_app(cfg, port=8765)
    status, headers, payload = _asgi_call(
        app, method, path, headers=[*host_headers, *extra], body=body
    )
    assert status == 403, (host_headers, path, status, payload)
    assert payload == b"Host not allowed."
    assert "default-src 'self'" in headers["content-security-policy"]
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["x-frame-options"] == "DENY"
    assert headers["referrer-policy"] == "same-origin"
    assert headers["cache-control"] == "no-store"
    if path == "/api/auth/start-signin":
        assert _session_count(cfg) == 0


@pytest.mark.parametrize(
    ("method", "path", "body", "extra"),
    [
        ("GET", "/api/health", b"", []),
        ("GET", "/mcp", b"", []),
        ("GET", "/api/auth/status", b"", []),
        ("GET", "/", b"", []),
    ],
)
def test_exact_allowed_host_is_not_refused(
    tmp_path: Path, method: str, path: str, body: bytes, extra: list[tuple[str, str]]
) -> None:
    cfg = _cfg(tmp_path)
    app, _ = _start_app(cfg, port=8765)
    status, headers, _payload = _asgi_call(
        app,
        method,
        path,
        headers=[("host", "chavanni.localhost:8765"), *extra],
        body=body,
    )
    assert status != 403, (path, status)
    assert "default-src 'self'" in headers["content-security-policy"]


# --- Automatic start sign-in code lifecycle ----------------------------------------------------


def test_start_signin_form_handoff_redeems_once_and_unlinks_handoff_file(tmp_path: Path) -> None:
    cfg = _cfg(tmp_path)
    port = 9123
    instance_id = "form-instance"
    code = _issue_code(cfg, instance_id, handoff_file="signin-form.html")
    handoff = start_cli.write_signin_handoff_file(
        cfg.locks_dir / "signin-form.html", f"http://{LOCAL_START_HOST}:{port}", code
    )
    assert _mode(handoff) == 0o600
    assert code.startswith("chvs_") and len(code) > 40

    app, start_cfg = _start_app(cfg, port=port, instance_id=instance_id)
    body = urllib.parse.urlencode({"code": code}).encode()
    status, headers, payload = _asgi_call(
        app,
        "POST",
        "/api/auth/start-signin",
        headers=[
            ("host", f"{LOCAL_START_HOST}:{port}"),
            ("origin", "null"),
            ("content-type", "application/x-www-form-urlencoded"),
        ],
        body=body,
        host_port=port,
    )
    assert status == 200, payload
    assert b'<meta http-equiv="refresh" content="0;url=/">' in payload
    cookie = headers["set-cookie"]
    assert cookie.startswith("chavanni_session=")
    assert "httponly" in cookie.lower()
    assert "samesite=strict" in cookie.lower()
    assert "secure" not in cookie.lower()
    assert not handoff.exists()
    assert _session_count(cfg) == 1
    conn = connect_rw(cfg.db_path)
    try:
        sess = conn.execute("SELECT scope FROM sessions").fetchone()
        assert sess["scope"] == "full"
        row = conn.execute("SELECT consumed_at FROM start_signin_codes").fetchone()
        assert row["consumed_at"] is not None
    finally:
        conn.close()

    # Reusing the same code is refused and does not create another session.
    reuse_status, reuse_headers, _ = _asgi_call(
        app,
        "POST",
        "/api/auth/start-signin",
        headers=[
            ("host", f"{LOCAL_START_HOST}:{port}"),
            ("origin", f"http://{LOCAL_START_HOST}:{port}"),
            ("content-type", "application/json"),
        ],
        body=json.dumps({"code": code}).encode(),
        host_port=port,
    )
    assert reuse_status == 403
    assert "set-cookie" not in reuse_headers
    assert _session_count(cfg) == 1


def test_start_signin_json_requires_and_accepts_exact_matching_origin(tmp_path: Path) -> None:
    cfg = _cfg(tmp_path)
    port = 9124
    instance_id = "json-instance"
    origin = f"http://{LOCAL_START_HOST}:{port}"
    app, _ = _start_app(cfg, port=port, instance_id=instance_id)

    missing_origin_code = _issue_code(cfg, instance_id)
    status, headers, payload = _asgi_call(
        app,
        "POST",
        "/api/auth/start-signin",
        headers=[
            ("host", f"{LOCAL_START_HOST}:{port}"),
            ("content-type", "application/json"),
        ],
        body=json.dumps({"code": missing_origin_code}).encode(),
        host_port=port,
    )
    assert status == 403, payload
    assert "set-cookie" not in headers

    cross_origin_code = _issue_code(cfg, instance_id)
    status, headers, _ = _asgi_call(
        app,
        "POST",
        "/api/auth/start-signin",
        headers=[
            ("host", f"{LOCAL_START_HOST}:{port}"),
            ("origin", "https://evil.com"),
            ("content-type", "application/json"),
        ],
        body=json.dumps({"code": cross_origin_code}).encode(),
        host_port=port,
    )
    assert status == 403
    assert "set-cookie" not in headers

    # Neither refused attempt consumed its code.
    conn = connect_rw(cfg.db_path)
    try:
        assert (
            conn.execute(
                "SELECT count(*) FROM start_signin_codes WHERE consumed_at IS NULL"
            ).fetchone()[0]
            == 2
        )
    finally:
        conn.close()

    status, headers, payload = _asgi_call(
        app,
        "POST",
        "/api/auth/start-signin",
        headers=[
            ("host", f"{LOCAL_START_HOST}:{port}"),
            ("origin", origin),
            ("content-type", "application/json"),
        ],
        body=json.dumps({"code": cross_origin_code}).encode(),
        host_port=port,
    )
    assert status == 200, payload
    assert json.loads(payload) == {"authenticated": True}
    assert headers["set-cookie"].startswith("chavanni_session=")
    assert _session_count(cfg) == 1

    # A cross-origin form post is refused too.
    form_code = _issue_code(cfg, instance_id)
    status, headers, _ = _asgi_call(
        app,
        "POST",
        "/api/auth/start-signin",
        headers=[
            ("host", f"{LOCAL_START_HOST}:{port}"),
            ("origin", "https://evil.com"),
            ("content-type", "application/x-www-form-urlencoded"),
        ],
        body=urllib.parse.urlencode({"code": form_code}).encode(),
        host_port=port,
    )
    assert status == 403
    assert "set-cookie" not in headers
    assert _session_count(cfg) == 1


def test_start_signin_refuses_expired_and_other_instance_codes_without_sessions(
    tmp_path: Path,
) -> None:
    cfg = _cfg(tmp_path)
    port = 9125
    instance_id = "bound-instance"
    origin = f"http://{LOCAL_START_HOST}:{port}"
    app, _ = _start_app(cfg, port=port, instance_id=instance_id)

    expired = _issue_code(cfg, instance_id)
    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            conn.execute(
                "UPDATE start_signin_codes SET expires_at = '2000-01-01T00:00:00+00:00' "
            )
    finally:
        conn.close()
    status, headers, _ = _asgi_call(
        app,
        "POST",
        "/api/auth/start-signin",
        headers=[
            ("host", f"{LOCAL_START_HOST}:{port}"),
            ("origin", origin),
            ("content-type", "application/json"),
        ],
        body=json.dumps({"code": expired}).encode(),
        host_port=port,
    )
    assert status == 403
    assert "set-cookie" not in headers

    other_instance = _issue_code(cfg, "different-instance")
    status, headers, _ = _asgi_call(
        app,
        "POST",
        "/api/auth/start-signin",
        headers=[
            ("host", f"{LOCAL_START_HOST}:{port}"),
            ("origin", origin),
            ("content-type", "application/json"),
        ],
        body=json.dumps({"code": other_instance}).encode(),
        host_port=port,
    )
    assert status == 403
    assert "set-cookie" not in headers
    assert _session_count(cfg) == 0


def test_start_signin_route_is_disabled_in_web_mode(tmp_path: Path) -> None:
    cfg = _cfg(tmp_path)
    conn = connect_rw(cfg.db_path)
    try:
        code = issue_start_signin_code(conn, "web-instance")
    finally:
        conn.close()
    app = create_app(cfg, launch_mode="web")
    status, _headers, payload = _asgi_call(
        app,
        "POST",
        "/api/auth/start-signin",
        headers=[
            ("host", "localhost:8765"),
            ("origin", "http://localhost:8765"),
            ("content-type", "application/json"),
        ],
        body=json.dumps({"code": code}).encode(),
    )
    assert status == 404
    assert b"Not Found" in payload


def test_start_signin_codes_are_redacted_by_redact_text_and_log_filter() -> None:
    code = "chvs_" + "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-"
    assert redact_text(f"GET /api/auth/start-signin?code={code}") == (
        "GET /api/auth/start-signin?code=chvs_***"
    )
    rec = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        'GET /api/auth/start-signin?code=%s %s',
        (code, "200"),
        None,
    )
    assert PanRedactingFilter().filter(rec) is True
    message = rec.getMessage()
    assert "chvs_***" in message
    assert code not in message

    rec2 = logging.LogRecord(
        "chavanni.web",
        logging.WARNING,
        __file__,
        1,
        "issued code",
        (),
        None,
    )
    rec2.msg = f"issued code {code}"
    assert PanRedactingFilter().filter(rec2) is True
    assert "chvs_***" in rec2.getMessage()
    assert code not in rec2.getMessage()


def test_invalid_start_signin_guesses_are_rate_limited_but_valid_code_still_succeeds(
    tmp_path: Path,
) -> None:
    cfg = _cfg(tmp_path)
    port = 9126
    instance_id = "rate-limit-instance"
    origin = f"http://{LOCAL_START_HOST}:{port}"
    app, _ = _start_app(cfg, port=port, instance_id=instance_id)
    now = [100.0]
    app.state.auth_limits.set_clock(lambda: now[0])
    valid_code = _issue_code(cfg, instance_id)

    def bad(code: str) -> tuple[int, dict[str, str], bytes]:
        return _asgi_call(
            app,
            "POST",
            "/api/auth/start-signin",
            headers=[
                ("host", f"{LOCAL_START_HOST}:{port}"),
                ("origin", origin),
                ("content-type", "application/json"),
            ],
            body=json.dumps({"code": code}).encode(),
            host_port=port,
        )

    for _ in range(5):
        status, _headers, _ = bad("chvs_" + "A" * 43)
        assert status == 403
    status, headers, payload = bad("chvs_" + "B" * 43)
    assert status == 429, payload
    assert int(headers["retry-after"]) >= 1

    # Even while the limiter denies wrong guesses, the real 256-bit code succeeds.
    status, headers, payload = _asgi_call(
        app,
        "POST",
        "/api/auth/start-signin",
        headers=[
            ("host", f"{LOCAL_START_HOST}:{port}"),
            ("origin", origin),
            ("content-type", "application/json"),
        ],
        body=json.dumps({"code": valid_code}).encode(),
        host_port=port,
    )
    assert status == 200, payload
    assert json.loads(payload) == {"authenticated": True}
    assert headers["set-cookie"].startswith("chavanni_session=")
    assert _session_count(cfg) == 1


# --- Existing install & RP-scoped passkeys -----------------------------------------------------


def test_start_mode_config_overrides_in_memory_without_touching_files_or_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg_dir = tmp_path / "cfg"
    cfg_dir.mkdir()
    cfg_file = cfg_dir / "config.toml"
    original = (
        '[web]\nhostname = "ledger.example.com"\nrp_id = "ledger.example.com"\n'
        'cookie_secure = true\nallowed_origins = ["https://ledger.example.com"]\n'
    )
    cfg_file.write_text(original, encoding="utf-8")
    monkeypatch.setenv("CHAVANNI_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(cfg_dir))
    cfg = Config.load()
    before_env = dict(os.environ)
    before_file = cfg_file.read_bytes()

    start_cfg = start_cli.start_mode_config(cfg, 9234)

    assert start_cfg is not cfg
    assert start_cfg.hostname == LOCAL_START_HOST
    assert start_cfg.rp_id == LOCAL_START_HOST
    assert start_cfg.allowed_origins == (f"http://{LOCAL_START_HOST}:9234",)
    assert start_cfg.cookie_secure is False
    assert start_cfg.db_path == cfg.db_path
    assert cfg.hostname == "ledger.example.com"
    assert cfg.rp_id == "ledger.example.com"
    assert cfg.cookie_secure is True
    assert cfg.allowed_origins == ("https://ledger.example.com",)
    assert cfg_file.read_bytes() == before_file
    assert dict(os.environ) == before_env


def test_legacy_passkey_is_hidden_in_start_mode_and_backfilled_in_web_mode(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _cfg(tmp_path)
    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            conn.execute(
                "INSERT INTO webauthn_credentials "
                "(credential_id, public_key, label, created_at, rp_id) "
                "VALUES (?, ?, ?, ?, NULL)",
                (b"legacy-passkey", b"legacy-pk", "Legacy Passkey", "2026-01-01T00:00:00+00:00"),
            )
    finally:
        conn.close()

    port = 9235
    start_port_origin = f"http://{LOCAL_START_HOST}:{port}"
    start_app, _ = _start_app(cfg, port=port, instance_id="legacy-instance")
    start_client = TestClient(start_app, base_url=start_port_origin)
    status_res = start_client.get("/api/auth/status")
    assert status_res.status_code == 200
    body = status_res.json()
    assert body["launch_mode"] == "start"
    assert body["rp_id"] == LOCAL_START_HOST
    assert body["has_passkeys"] is False
    assert body["passkey_count"] == 0
    assert body["has_legacy_passkeys"] is False
    refused = start_client.post(
        "/api/auth/login/options", headers={"Origin": start_port_origin}
    )
    assert refused.status_code == 400
    assert "No passkeys" in refused.json()["detail"]

    # Web mode still accepts the legacy credential and backfills its rp_id on authentication.
    monkeypatch.setattr(
        web_auth,
        "verify_authentication_response",
        lambda **_kwargs: SimpleNamespace(new_sign_count=1),
    )
    web_app = create_app(cfg, launch_mode="web")
    web_client = TestClient(web_app, base_url="https://localhost")
    status_res = web_client.get("/api/auth/status", headers={"Host": "localhost"})
    assert status_res.status_code == 200
    web_body = status_res.json()
    assert web_body["launch_mode"] == "web"
    assert web_body["rp_id"] == "localhost"
    assert web_body["has_passkeys"] is True
    assert web_body["passkey_count"] == 1
    assert web_body["has_legacy_passkeys"] is True

    options = web_client.post(
        "/api/auth/login/options", headers={"Origin": "https://localhost"}
    )
    assert options.status_code == 200, options.text
    assert options.json()["options"]["rpId"] == "localhost"
    import base64

    raw_id = base64.urlsafe_b64encode(b"legacy-passkey").rstrip(b"=").decode("ascii")
    verified = web_client.post(
        "/api/auth/login/verify",
        json={
            "challenge_id": options.json()["challenge_id"],
            "credential": {"id": raw_id, "rawId": raw_id},
        },
        headers={"Origin": "https://localhost"},
    )
    assert verified.status_code == 200, verified.text
    assert verified.json()["authenticated"] is True
    conn = connect_rw(cfg.db_path)
    try:
        assert (
            conn.execute(
                "SELECT rp_id FROM webauthn_credentials WHERE credential_id = ?",
                (b"legacy-passkey",),
            ).fetchone()["rp_id"]
            == "localhost"
        )
    finally:
        conn.close()


def test_local_start_passkey_in_web_mode_allows_new_server_passkey_via_bootstrap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _cfg(tmp_path)
    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            conn.execute(
                "INSERT INTO webauthn_credentials "
                "(credential_id, public_key, label, created_at, rp_id) "
                "VALUES (?, ?, ?, ?, ?)",
                (
                    b"local-passkey",
                    b"local-pk",
                    "Local Passkey",
                    "2026-01-01T00:00:00+00:00",
                    LOCAL_START_HOST,
                ),
            )
        token = issue_bootstrap_token(conn)
    finally:
        conn.close()

    server_cfg = replace(
        cfg,
        hostname="chavanni.example.com",
        rp_id="chavanni.example.com",
        allowed_origins=("https://chavanni.example.com",),
        cookie_secure=True,
    )
    origin = "https://chavanni.example.com"
    app = create_app(server_cfg, launch_mode="web")
    client = TestClient(app, base_url=origin)
    status_res = client.get("/api/auth/status")
    assert status_res.status_code == 200
    status_body = status_res.json()
    assert status_body["rp_id"] == "chavanni.example.com"
    assert status_body["has_passkeys"] is False
    assert status_body["passkey_count"] == 0
    assert status_body["has_legacy_passkeys"] is False

    monkeypatch.setattr(
        web_auth,
        "verify_registration_response",
        lambda **kwargs: SimpleNamespace(
            credential_id=b"server-passkey",
            credential_public_key=b"server-pk",
            sign_count=0,
        ),
    )
    options = client.post(
        "/api/auth/register/options",
        json={"bootstrap_token": token, "label": "Server Passkey"},
        headers={"Origin": origin},
    )
    assert options.status_code == 200, options.text
    assert options.json()["options"]["rp"]["id"] == "chavanni.example.com"
    verified = client.post(
        "/api/auth/register/verify",
        json={
            "challenge_id": options.json()["challenge_id"],
            "bootstrap_token": token,
            "label": "Server Passkey",
            "credential": {"id": "server-passkey"},
        },
        headers={"Origin": origin},
    )
    assert verified.status_code == 200, verified.text
    assert verified.json()["authenticated"] is True
    conn = connect_rw(cfg.db_path)
    try:
        rows = conn.execute(
            "SELECT credential_id, rp_id FROM webauthn_credentials ORDER BY id"
        ).fetchall()
        assert [(r["credential_id"], r["rp_id"]) for r in rows] == [
            (b"local-passkey", LOCAL_START_HOST),
            (b"server-passkey", "chavanni.example.com"),
        ]
        assert conn.execute("SELECT consumed_at FROM bootstrap_tokens").fetchone()[0] is not None
    finally:
        conn.close()
    after = client.get("/api/auth/status").json()
    assert after["has_passkeys"] is True
    assert after["passkey_count"] == 1


def test_start_mode_allows_removing_last_local_passkey_but_protects_last_web_passkey(
    tmp_path: Path,
) -> None:
    cfg = _cfg(tmp_path)
    port = 9236
    app, start_cfg = _start_app(cfg, port=port, instance_id="passkey-delete-instance")
    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            cur = conn.execute(
                "INSERT INTO webauthn_credentials "
                "(credential_id, public_key, label, created_at, rp_id) VALUES (?, ?, ?, ?, ?)",
                (
                    b"local-only",
                    b"pk1",
                    "Local",
                    "2026-01-01T00:00:00+00:00",
                    LOCAL_START_HOST,
                ),
            )
            local_id = int(cur.lastrowid)
        session = create_session(conn, scope="full")
    finally:
        conn.close()

    client = TestClient(app, base_url=f"http://{LOCAL_START_HOST}:{port}")
    client.cookies.set(session_cookie_name(start_cfg), session.session_id)
    origin_headers = {"Origin": f"http://{LOCAL_START_HOST}:{port}"}

    # The only local passkey can be removed in start mode.
    res = client.delete(f"/api/settings/passkeys/{local_id}", headers=origin_headers)
    assert res.status_code == 200, res.text
    assert res.json()["deleted"] is True

    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            cur = conn.execute(
                "INSERT INTO webauthn_credentials "
                "(credential_id, public_key, label, created_at, rp_id) VALUES (?, ?, ?, ?, ?)",
                (b"web-only", b"pk2", "Web", "2026-01-01T00:00:00+00:00", "localhost"),
            )
            web_id = int(cur.lastrowid)
            cur = conn.execute(
                "INSERT INTO webauthn_credentials "
                "(credential_id, public_key, label, created_at, rp_id) VALUES (?, ?, ?, ?, ?)",
                (
                    b"local-second",
                    b"pk3",
                    "Local 2",
                    "2026-01-01T00:00:00+00:00",
                    LOCAL_START_HOST,
                ),
            )
            local2_id = int(cur.lastrowid)
    finally:
        conn.close()

    refused = client.delete(f"/api/settings/passkeys/{web_id}", headers=origin_headers)
    assert refused.status_code == 400
    assert "only passkey" in refused.json()["detail"]
    accepted = client.delete(f"/api/settings/passkeys/{local2_id}", headers=origin_headers)
    assert accepted.status_code == 200, accepted.text
    conn = connect_rw(cfg.db_path)
    try:
        remaining = [
            int(r["id"])
            for r in conn.execute("SELECT id FROM webauthn_credentials ORDER BY id").fetchall()
        ]
        assert remaining == [web_id]
    finally:
        conn.close()


# --- CLI and runtime coordination --------------------------------------------------------------


def test_start_refuses_host_sample_missing_frontend_and_headless_before_touching_db(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    _fake_spa_static_dir: Path,
) -> None:
    def fresh_env(name: str) -> tuple[Path, Path]:
        data = tmp_path / name / "data"
        config = tmp_path / name / "config"
        monkeypatch.setenv("CHAVANNI_DATA_DIR", str(data))
        monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(config))
        return data, config

    data, config = fresh_env("host")
    with pytest.raises(SystemExit) as exc:
        cli_main.main(["start", "--host", "0.0.0.0", "--no-browser"])
    assert exc.value.code == 1
    err = capsys.readouterr().err
    assert "--host" in err and "listens on this computer only" in err
    assert not data.exists() and not config.exists()

    data, config = fresh_env("sample")
    with pytest.raises(SystemExit) as exc:
        cli_main.main(["--sample", "start"])
    assert exc.value.code == 1
    err = capsys.readouterr().err
    assert "--sample cannot be used" in err
    assert not data.exists() and not config.exists()

    data, config = fresh_env("frontend")
    monkeypatch.setattr(start_cli.spa, "STATIC_DIR", tmp_path / "missing-static")
    with pytest.raises(SystemExit) as exc:
        cli_main.main(["start", "--no-browser"])
    assert exc.value.code == 1
    err = capsys.readouterr().err
    assert "Built frontend assets are missing" in err
    assert not data.exists() and not config.exists()

    monkeypatch.setattr(start_cli.spa, "STATIC_DIR", _fake_spa_static_dir)
    data, config = fresh_env("headless")
    monkeypatch.setattr(start_cli, "has_gui_session", lambda: False)
    with pytest.raises(SystemExit) as exc:
        cli_main.main(["start"])
    assert exc.value.code == 1
    err = capsys.readouterr().err
    assert "requires a desktop GUI session" in err
    assert not data.exists() and not config.exists()


def test_start_is_an_allowed_upgrade_command_with_checked_pre_migration_backup(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    next_migration,
) -> None:
    data = tmp_path / "data"
    config = tmp_path / "config"
    monkeypatch.setenv("CHAVANNI_DATA_DIR", str(data))
    monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(config))
    db = data / "chavanni.db"
    next_migration.make_older_db(db)

    class FakeServer:
        def __init__(self, _config: Any, *, on_ready: Any) -> None:
            self._on_ready = on_ready

        async def serve(self, *, sockets: list[socket.socket] | None = None) -> None:
            self._on_ready()

    monkeypatch.setattr(start_cli, "_StartUvicornServer", FakeServer)
    monkeypatch.setattr(start_cli, "bind_loopback_sockets", lambda preferred=None: (9999, [], False))

    cli_main.main(["start", "--no-browser"])

    conn = sqlite3.connect(str(db))
    try:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == next_migration.target_version
    finally:
        conn.close()
    backups = sorted((data / "backups" / "pre-migration").glob("*.db"))
    assert len(backups) == 1
    assert f"chavanni-v{SCHEMA_VERSION}-to-v{next_migration.target_version}-" in backups[0].name
    backup_conn = sqlite3.connect(str(backups[0]))
    try:
        assert backup_conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert backup_conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
    finally:
        backup_conn.close()
    assert _mode(backups[0]) == 0o600
    assert "ready at http://chavanni.localhost:9999" in capsys.readouterr().out


def test_start_reopen_against_live_start_instance_mints_handoff_without_migrating_or_second_server(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    _fake_spa_static_dir: Path,
) -> None:
    data = tmp_path / "data"
    config = tmp_path / "config"
    cfg = Config.load(data_dir=data, config_dir=config)
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    _disable_scheduled_jobs(cfg)

    env = dict(os.environ)
    env["CHAVANNI_DATA_DIR"] = str(data)
    env["CHAVANNI_CONFIG_DIR"] = str(config)
    child_code = (
        "import pathlib; "
        "from chavanni.web.routes import spa; "
        f"spa.STATIC_DIR = pathlib.Path({str(_fake_spa_static_dir)!r}); "
        "from chavanni.cli.main import main; "
        "main(['start', '--no-browser'])"
    )
    proc = subprocess.Popen(
        [sys.executable, "-c", child_code],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        deadline = time.monotonic() + 15.0
        record: RuntimeRecord | None = None
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                out, err = proc.communicate(timeout=5)
                raise AssertionError(f"start child exited early ({proc.returncode}): {out}\n{err}")
            candidate = read_runtime_record(cfg)
            if (
                candidate is not None
                and candidate.mode == "start"
                and candidate.status == "ready"
                and verify_running_start_instance(candidate, cfg=cfg)
            ):
                record = candidate
                break
            time.sleep(0.05)
        assert record is not None, "start child did not become ready"

        opened: list[Path] = []
        monkeypatch.setattr(
            start_cli,
            "open_in_browser",
            lambda path: opened.append(Path(path)) or True,
        )

        def forbidden(*_args: Any, **_kwargs: Any) -> None:
            raise AssertionError("reopen must not migrate or start another server")

        monkeypatch.setattr(start_cli, "has_gui_session", lambda: True)
        monkeypatch.setattr(start_cli, "migrate", forbidden)
        monkeypatch.setattr(start_cli, "_StartUvicornServer", forbidden)

        rc = start_cli.run_start_command(cfg, no_browser=False)
        assert rc == 0
        assert len(opened) == 1
        handoff = opened[0]
        assert handoff.is_file()
        assert _mode(handoff) == 0o600
        assert handoff.parent == cfg.locks_dir
        html = handoff.read_text(encoding="utf-8")
        match = re.search(r'name="code" value="([^"]+)"', html)
        assert match is not None
        code = match.group(1)
        assert code.startswith("chvs_")
        assert f'action="http://{LOCAL_START_HOST}:{record.port}/api/auth/start-signin"' in html

        conn = connect_rw(cfg.db_path)
        try:
            row = conn.execute(
                "SELECT instance_id, handoff_file, consumed_at FROM start_signin_codes"
            ).fetchone()
            assert row["instance_id"] == record.instance_id
            assert row["handoff_file"] == handoff.name
            assert row["consumed_at"] is None
        finally:
            conn.close()
        out = capsys.readouterr().out
        assert "already running" in out
        assert f"http://{LOCAL_START_HOST}:{record.port}" in out
        # The original server is still the one answering on that port.
        assert verify_running_start_instance(record, cfg=cfg)
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
        for p in cfg.locks_dir.glob("signin-*.html"):
            p.unlink(missing_ok=True)


def test_start_refuses_when_web_lock_is_held_without_migrating(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    data = tmp_path / "data"
    config = tmp_path / "config"
    monkeypatch.setenv("CHAVANNI_DATA_DIR", str(data))
    monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(config))
    cfg = Config.load(data_dir=data, config_dir=config)
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    lock = WebProcessLock.acquire(cfg)
    assert lock is not None
    now = datetime.now(UTC).isoformat()
    existing = RuntimeRecord(
        mode="web",
        status="ready",
        pid=12345,
        host="127.0.0.1",
        port=8765,
        hostname=socket.gethostname(),
        started_at=now,
        updated_at=now,
        instance_id="running-web",
    )
    write_runtime_record(cfg, existing)
    monkeypatch.setattr(
        start_cli,
        "migrate",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            AssertionError("refusal must happen before migration")
        ),
    )
    try:
        with pytest.raises(SystemExit) as exc:
            cli_main.main(["start", "--no-browser"])
        assert exc.value.code == 1
        err = capsys.readouterr().err
        assert "already running" in err
        assert "chavanni web" in err or "Docker" in err
        assert read_runtime_record(cfg) == existing
    finally:
        lock.release()


def test_start_refuses_a_fresh_cross_host_runtime_record_without_migrating(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    data = tmp_path / "data"
    config = tmp_path / "config"
    monkeypatch.setenv("CHAVANNI_DATA_DIR", str(data))
    monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(config))
    cfg = Config.load(data_dir=data, config_dir=config)
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    now = datetime.now(UTC).isoformat()
    existing = RuntimeRecord(
        mode="web",
        status="ready",
        pid=54321,
        host="0.0.0.0",
        port=8765,
        hostname="another-docker-container",
        started_at=now,
        updated_at=now,
        instance_id="docker-web",
    )
    write_runtime_record(cfg, existing)
    monkeypatch.setattr(
        start_cli,
        "migrate",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            AssertionError("refusal must happen before migration")
        ),
    )
    with pytest.raises(SystemExit) as exc:
        cli_main.main(["start", "--no-browser"])
    assert exc.value.code == 1
    err = capsys.readouterr().err
    assert "another host/container" in err
    assert "another-docker-container" in err
    assert read_runtime_record(cfg) == existing
    assert not list((cfg.backups_dir / "pre-migration").glob("*.db"))
    assert runtime_record_path(cfg).is_file()
    probe = WebProcessLock.acquire(cfg)
    assert probe is not None
    probe.release()


def _close_sockets(sockets: list[socket.socket]) -> None:
    for sock in sockets:
        sock.close()


def test_bind_loopback_falls_back_when_default_port_is_occupied_on_ipv4_or_ipv6(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    v4 = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    v4.bind(("127.0.0.1", 0))
    v4.listen(1)
    busy4 = v4.getsockname()[1]
    try:
        monkeypatch.setattr(start_cli, "DEFAULT_START_PORT", busy4)
        chosen, sockets, fell_back = start_cli.bind_loopback_sockets()
        try:
            assert fell_back is True
            assert chosen != busy4
            assert sockets
        finally:
            _close_sockets(sockets)
    finally:
        v4.close()

    v6 = socket.socket(socket.AF_INET6, socket.SOCK_STREAM)
    try:
        if hasattr(socket, "IPV6_V6ONLY"):
            v6.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        v6.bind(("::1", 0))
        v6.listen(1)
    except OSError:
        v6.close()
        pytest.skip("IPv6 loopback is not available")
    busy6 = v6.getsockname()[1]
    try:
        monkeypatch.setattr(start_cli, "DEFAULT_START_PORT", busy6)
        chosen, sockets, fell_back = start_cli.bind_loopback_sockets()
        try:
            assert fell_back is True
            assert chosen != busy6
            assert sockets
        finally:
            _close_sockets(sockets)
    finally:
        v6.close()


def test_start_prints_clear_fallback_notice_and_explicit_busy_port_fails_cleanly(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    cfg = _cfg(tmp_path)
    monkeypatch.setenv("CHAVANNI_DATA_DIR", str(cfg.data_dir))
    monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(cfg.config_dir))
    busy = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    busy.bind(("127.0.0.1", 0))
    busy.listen(1)
    busy_port = busy.getsockname()[1]
    captured_ports: list[int] = []

    class FakeServer:
        def __init__(self, uv_config: Any, *, on_ready: Any) -> None:
            self._uv_config = uv_config
            self._on_ready = on_ready
            captured_ports.append(int(uv_config.port))

        async def serve(self, *, sockets: list[socket.socket] | None = None) -> None:
            self._on_ready()

    monkeypatch.setattr(start_cli, "_StartUvicornServer", FakeServer)
    monkeypatch.setattr(start_cli, "DEFAULT_START_PORT", busy_port)
    try:
        rc = start_cli.run_start_command(cfg, no_browser=True)
        assert rc == 0
        assert captured_ports
        chosen = captured_ports[0]
        assert chosen != busy_port
        out = capsys.readouterr().out
        assert (
            f"Port {busy_port} is already in use; starting Chavanni on "
            f"http://{LOCAL_START_HOST}:{chosen}"
        ) in out
        assert f"Chavanni ready at http://{LOCAL_START_HOST}:{chosen}" in out

        monkeypatch.setattr(
            start_cli,
            "_StartUvicornServer",
            lambda *_args, **_kwargs: (_ for _ in ()).throw(
                AssertionError("busy explicit port must not construct a server")
            ),
        )
        with pytest.raises(SystemExit) as exc:
            cli_main.main(
                [
                    "start",
                    "--no-browser",
                    "--port",
                    str(busy_port),
                ]
            )
        assert exc.value.code == 1
        err = capsys.readouterr().err
        assert f"Port {busy_port} is already in use." in err
        assert read_runtime_record(cfg) is None
        lock = WebProcessLock.acquire(cfg)
        assert lock is not None
        lock.release()
    finally:
        busy.close()


def test_start_log_file_is_private_and_redacts_start_signin_codes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _cfg(tmp_path)
    log_file = tmp_path / "logs" / "chavanni-start.log"
    token = "chvs_" + "Zx9AbCdEfGhIjKlMnOpQrStUvWxY0123456789_-"

    class LoggingServer:
        def __init__(self, uv_config: Any, *, on_ready: Any) -> None:
            self._uv_config = uv_config
            self._on_ready = on_ready

        async def serve(self, *, sockets: list[socket.socket] | None = None) -> None:
            import logging.config

            logging.config.dictConfig(self._uv_config.log_config)
            try:
                self._on_ready()
                logging.getLogger("uvicorn.access").warning(
                    'GET /api/auth/start-signin?code=%s %s', token, "200"
                )
                logging.getLogger("chavanni.web").error("issued start code %s", token)
                for name in ("uvicorn", "uvicorn.error", "uvicorn.access", ""):
                    for handler in logging.getLogger(name).handlers:
                        handler.flush()
            finally:
                for name in ("uvicorn", "uvicorn.error", "uvicorn.access", "chavanni.scheduler", ""):
                    logger = logging.getLogger(name)
                    for handler in list(logger.handlers):
                        handler.flush()
                        handler.close()
                        logger.removeHandler(handler)

    monkeypatch.setattr(start_cli, "_StartUvicornServer", LoggingServer)
    monkeypatch.setattr(start_cli, "bind_loopback_sockets", lambda preferred=None: (9998, [], False))

    rc = start_cli.run_start_command(cfg, no_browser=True, log_file=log_file)
    assert rc == 0
    assert log_file.is_file()
    assert _mode(log_file) == 0o600
    text = log_file.read_text(encoding="utf-8")
    assert text.count("chvs_***") >= 2
    assert token not in text
    assert "Zx9AbCdEfGhIjKlMnOpQrStUvWxY0123456789_-" not in text


def test_combined_web_and_scheduler_lifecycle_catches_up_once_and_waits_for_inflight_job(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _cfg(tmp_path)
    conn = connect_rw(cfg.db_path)
    try:
        for spec in SCHEDULED_JOBS:
            update_job_schedule(
                conn, spec.job_name, enabled=spec.job_name == "backup", cron=spec.default_cron
            )
    finally:
        conn.close()

    with pytest.raises(ValueError, match="startup_sync and run_scheduler"):
        create_app(cfg, startup_sync=True, run_scheduler=True)

    from chavanni.core import scheduler as scheduler_mod

    startup_calls: list[str] = []

    def forbidden_startup(*_args: Any, **_kwargs: Any) -> list[str]:
        startup_calls.append("called")
        raise AssertionError("run_scheduler=True must not also run startup_sync")

    monkeypatch.setattr(scheduler_mod, "start_startup_sync", forbidden_startup)
    started = threading.Event()
    release = threading.Event()
    finished = threading.Event()
    calls: list[str] = []

    def fake_run_job(_cfg: Config, job_name: str) -> SimpleNamespace:
        calls.append(job_name)
        started.set()
        assert release.wait(10.0)
        finished.set()
        return SimpleNamespace(status="ok")

    monkeypatch.setattr(scheduler_mod, "run_job", fake_run_job)
    app = create_app(
        cfg,
        run_scheduler=True,
        scheduler_poll_seconds=60.0,
        job_shutdown_timeout=5.0,
    )
    cm = TestClient(app)
    cm.__enter__()
    exit_thread: threading.Thread | None = None
    exited = False
    exit_errors: list[BaseException] = []
    exit_done = threading.Event()
    try:
        assert started.wait(5.0), "scheduler catch-up did not start the due job"
        assert calls == ["backup"]
        assert startup_calls == []

        def shutdown() -> None:
            try:
                cm.__exit__(None, None, None)
            except BaseException as exc:  # noqa: BLE001
                exit_errors.append(exc)
            finally:
                exit_done.set()

        exit_thread = threading.Thread(target=shutdown, name="test-app-shutdown")
        exit_thread.start()
        time.sleep(0.3)
        assert not exit_done.is_set(), "app shut down before the in-flight job finished"
        # The web lock is still held while the in-flight job is waited for.
        contender = WebProcessLock.acquire(cfg)
        if contender is not None:
            contender.release()
            raise AssertionError("web.lock was released before the in-flight job finished")
        assert not finished.is_set()

        release.set()
        assert exit_done.wait(8.0), "app did not finish shutting down"
        assert not exit_errors, exit_errors
        assert finished.is_set()
        assert calls == ["backup"]
        assert len(startup_calls) == 0
        exited = True
        assert read_runtime_record(cfg) is None
        lock = WebProcessLock.acquire(cfg)
        assert lock is not None
        lock.release()
    finally:
        release.set()
        if not exited:
            if exit_thread is None:
                try:
                    cm.__exit__(None, None, None)
                except BaseException:  # noqa: BLE001
                    pass
            elif not exit_done.wait(5.0):
                pass


# --- Schema-1 ledger archive backward compatibility --------------------------------------------


def _rewrite_manifest_schema_version(archive: bytes, value: str) -> bytes:
    with zipfile.ZipFile(io.BytesIO(archive)) as zin:
        files = {name: zin.read(name) for name in zin.namelist()}
    rows = list(csv.reader(io.StringIO(files["manifest.csv"].decode("utf-8"))))
    idx = rows[0].index("schema_version")
    rows[1][idx] = value
    buf = io.StringIO()
    csv.writer(buf).writerows(rows)
    files["manifest.csv"] = buf.getvalue().encode("utf-8")
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zout:
        for info in zin.infolist():
            zout.writestr(info.filename, files[info.filename])
    return out.getvalue()


def test_schema_one_ledger_archive_parses_and_imports_while_newer_schema_is_rejected(
    tmp_path: Path,
) -> None:
    src = _cfg(tmp_path, "src")
    conn = connect_rw(src.db_path)
    try:
        seed_demo_data(conn)
        archive = export_ledger_archive(conn)
    finally:
        conn.close()

    schema1 = _rewrite_manifest_schema_version(archive, "1")
    parsed = parse_ledger_export(schema1)
    assert parsed.schema_version == "1"
    assert parsed.tables["ledger_events"]

    dst = _cfg(tmp_path, "dst")
    conn = connect_rw(dst.db_path)
    try:
        preview = preview_import(conn, schema1, "legacy-v1.zip")
        assert preview.export_archive is not None
        assert preview.export_archive.schema_version == "1"
        result = commit_import(conn, dst, preview, schema1)
        assert result.already_imported is False
        assert result.inserted_events == len(parsed.tables["ledger_events"])
        assert (
            conn.execute("SELECT count(*) FROM ledger_events").fetchone()[0]
            == len(parsed.tables["ledger_events"])
        )
    finally:
        conn.close()

    newer = _rewrite_manifest_schema_version(archive, "999")
    with pytest.raises(IngestionError, match="newer"):
        parse_ledger_export(newer)


# --- Review regression tests -------------------------------------------------------------------


def test_start_recovers_from_corrupt_or_empty_runtime_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _cfg(tmp_path)
    rt_path = runtime_record_path(cfg)
    rt_path.write_text("{truncated", encoding="utf-8")
    assert read_runtime_record(cfg) is None

    seen_records: list[RuntimeRecord | None] = []

    class FakeServer:
        def __init__(self, _uv_config: Any, *, on_ready: Any) -> None:
            self._on_ready = on_ready

        async def serve(self, *, sockets: list[socket.socket] | None = None) -> None:
            self._on_ready()
            seen_records.append(read_runtime_record(cfg))

    monkeypatch.setattr(start_cli, "_StartUvicornServer", FakeServer)
    monkeypatch.setattr(start_cli, "bind_loopback_sockets", lambda preferred=None: (9997, [], False))

    rc = start_cli.run_start_command(cfg, no_browser=True)
    assert rc == 0
    assert len(seen_records) == 1
    assert seen_records[0] is not None
    assert seen_records[0].status == "ready"
    assert seen_records[0].port == 9997
    assert read_runtime_record(cfg) is None

    # Empty (0-byte) leftover file also recovers cleanly.
    rt_path.write_bytes(b"")
    rc2 = start_cli.run_start_command(cfg, no_browser=True)
    assert rc2 == 0
    assert len(seen_records) == 2


def test_heartbeat_respects_owner_replacement_and_sweeps_stale_handoffs(
    tmp_path: Path,
) -> None:
    cfg = _cfg(tmp_path)
    now = datetime.now(UTC).isoformat()
    owner_a = RuntimeRecord(
        mode="start",
        status="ready",
        pid=os.getpid(),
        host=LOCAL_START_HOST,
        port=8765,
        hostname=socket.gethostname(),
        started_at=now,
        updated_at=now,
        instance_id="owner-a",
    )
    owner_b = replace(owner_a, instance_id="owner-b", port=8766)
    write_runtime_record(cfg, owner_a, exclusive=True)

    # Create a stale (>90s) and a fresh handoff file.
    stale_handoff = cfg.locks_dir / "signin-stale001.html"
    fresh_handoff = cfg.locks_dir / "signin-fresh002.html"
    stale_handoff.write_text("stale", encoding="utf-8")
    fresh_handoff.write_text("fresh", encoding="utf-8")
    old_ts = time.time() - 120.0
    os.utime(stale_handoff, (old_ts, old_ts))

    tick_done = threading.Event()
    ownership_lost = threading.Event()

    def _on_tick() -> None:
        web_auth.sweep_handoff_files(cfg.locks_dir, max_age_seconds=90.0)
        tick_done.set()

    hb = RuntimeHeartbeat(
        cfg,
        owner_a,
        interval_seconds=0.1,
        on_tick=_on_tick,
        on_ownership_lost=ownership_lost.set,
    )
    hb.start()
    try:
        assert tick_done.wait(3.0), "heartbeat tick did not fire"
        assert not stale_handoff.exists()
        assert fresh_handoff.exists()

        # Replace the runtime record with a new owner; owner_a must refuse to overwrite it.
        write_runtime_record(cfg, owner_b, exclusive=False)
        assert write_runtime_record_if_owner(cfg, owner_a) is False
        assert read_runtime_record(cfg) == owner_b

        # Wait for the next heartbeat tick; owner_a's heartbeat must stop itself and signal loss.
        assert ownership_lost.wait(3.0), "on_ownership_lost hook did not fire"
        deadline = time.monotonic() + 3.0
        while hb._thread is not None and hb._thread.is_alive() and time.monotonic() < deadline:
            time.sleep(0.05)
        assert hb._thread is None or not hb._thread.is_alive()
        assert read_runtime_record(cfg) == owner_b
    finally:
        hb.stop()


def test_remove_stale_runtime_record_refuses_to_unlink_replaced_file(
    tmp_path: Path,
) -> None:
    cfg = _cfg(tmp_path)
    now = datetime.now(UTC).isoformat()
    stale = RuntimeRecord(
        mode="start",
        status="ready",
        pid=1111,
        host=LOCAL_START_HOST,
        port=8765,
        hostname="old-host",
        started_at=now,
        updated_at=now,
        instance_id="stale-owner",
    )
    fresh = replace(stale, hostname="new-host", instance_id="fresh-owner")
    write_runtime_record(cfg, stale, exclusive=True)
    snap_stat = os.lstat(runtime_record_path(cfg))

    # Another host replaces the runtime record before we unlink the stale one.
    write_runtime_record(cfg, fresh, exclusive=False)
    assert remove_stale_runtime_record(cfg, snap_stat, stale.instance_id) is False
    assert read_runtime_record(cfg) == fresh

    # With a matching snapshot and instance_id, removal succeeds.
    fresh_stat = os.lstat(runtime_record_path(cfg))
    assert remove_stale_runtime_record(cfg, fresh_stat, fresh.instance_id) is True
    assert read_runtime_record(cfg) is None


def test_complete_authentication_refuses_concurrently_deleted_passkey_even_on_rowid_reuse(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import base64

    cfg = _cfg(tmp_path)
    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            cur = conn.execute(
                "INSERT INTO webauthn_credentials "
                "(credential_id, public_key, label, created_at, rp_id) VALUES (?, ?, ?, ?, ?)",
                (b"race-cred", b"race-pk", "Race Key", "2026-01-01T00:00:00+00:00", "localhost"),
            )
            reused_id = int(cur.lastrowid)
    finally:
        conn.close()

    def _verify_and_concurrently_delete_and_reuse_rowid(**_kwargs: Any) -> SimpleNamespace:
        # Simulate revoking the passkey and another passkey reusing the exact same SQLite rowid.
        c2 = connect_rw(cfg.db_path)
        try:
            with write_tx(c2):
                c2.execute("DELETE FROM webauthn_credentials WHERE id = ?", (reused_id,))
                c2.execute(
                    "INSERT INTO webauthn_credentials "
                    "(id, credential_id, public_key, label, created_at, rp_id) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        reused_id,
                        b"new-cred",
                        b"new-pk",
                        "Replacement Key",
                        "2026-01-02T00:00:00+00:00",
                        "localhost",
                    ),
                )
        finally:
            c2.close()
        return SimpleNamespace(new_sign_count=7)

    monkeypatch.setattr(
        web_auth,
        "verify_authentication_response",
        _verify_and_concurrently_delete_and_reuse_rowid,
    )

    app = create_app(cfg, launch_mode="web")
    client = TestClient(app, base_url="https://localhost")
    opts = client.post("/api/auth/login/options", headers={"Origin": "https://localhost"})
    assert opts.status_code == 200
    raw_id = base64.urlsafe_b64encode(b"race-cred").rstrip(b"=").decode("ascii")
    res = client.post(
        "/api/auth/login/verify",
        json={
            "challenge_id": opts.json()["challenge_id"],
            "credential": {"id": raw_id, "rawId": raw_id},
        },
        headers={"Origin": "https://localhost"},
    )
    assert res.status_code == 401
    assert "set-cookie" not in {k.lower() for k in res.headers}
    assert _session_count(cfg) == 0

    conn = connect_rw(cfg.db_path)
    try:
        row = conn.execute(
            "SELECT credential_id, sign_count, last_used_at FROM webauthn_credentials WHERE id = ?",
            (reused_id,),
        ).fetchone()
        assert bytes(row["credential_id"]) == b"new-cred"
        assert row["sign_count"] == 0
        assert row["last_used_at"] is None
    finally:
        conn.close()


def test_log_file_preserves_parent_dir_permissions_while_securing_file(
    tmp_path: Path,
) -> None:
    from chavanni.core.log_redaction import uvicorn_log_config

    parent = tmp_path / "shared-logs"
    parent.mkdir(mode=0o755)
    os.chmod(parent, 0o755)
    assert _mode(parent) == 0o755

    log_file = parent / "chavanni.log"
    uvicorn_log_config(log_file=log_file)
    assert log_file.is_file()
    assert _mode(log_file) == 0o600
    assert _mode(parent) == 0o755


def test_delete_passkey_refuses_sole_credential_for_server_rp_even_when_localhost_exists(
    tmp_path: Path,
) -> None:
    cfg = _cfg(tmp_path)
    port = 9240
    app, start_cfg = _start_app(cfg, port=port, instance_id="rp-delete-instance")
    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            cur = conn.execute(
                "INSERT INTO webauthn_credentials "
                "(credential_id, public_key, label, created_at, rp_id) VALUES (?, ?, ?, ?, ?)",
                (b"localhost-cred", b"pk-lh", "Localhost", "2026-01-01T00:00:00+00:00", "localhost"),
            )
            localhost_id = int(cur.lastrowid)
            cur = conn.execute(
                "INSERT INTO webauthn_credentials "
                "(credential_id, public_key, label, created_at, rp_id) VALUES (?, ?, ?, ?, ?)",
                (
                    b"example-cred",
                    b"pk-ex",
                    "Example Server",
                    "2026-01-01T00:00:00+00:00",
                    "chavanni.example.com",
                ),
            )
            example_id = int(cur.lastrowid)
        session = create_session(conn, scope="full")
    finally:
        conn.close()

    client = TestClient(app, base_url=f"http://{LOCAL_START_HOST}:{port}")
    client.cookies.set(session_cookie_name(start_cfg), session.session_id)
    origin_headers = {"Origin": f"http://{LOCAL_START_HOST}:{port}"}

    res = client.delete(f"/api/settings/passkeys/{example_id}", headers=origin_headers)
    assert res.status_code == 400
    assert "only passkey for this server address" in res.json()["detail"]

    res_lh = client.delete(f"/api/settings/passkeys/{localhost_id}", headers=origin_headers)
    assert res_lh.status_code == 400
    assert "only passkey for this server address" in res_lh.json()["detail"]

    # A legacy rp_id IS NULL credential must NOT allow deleting the sole chavanni.example.com key.
    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            conn.execute(
                "INSERT INTO webauthn_credentials "
                "(credential_id, public_key, label, created_at, rp_id) VALUES (?, ?, ?, ?, ?)",
                (b"legacy-null-cred", b"pk-null", "Legacy Null", "2026-01-01T00:00:00+00:00", None),
            )
    finally:
        conn.close()

    res_with_null = client.delete(f"/api/settings/passkeys/{example_id}", headers=origin_headers)
    assert res_with_null.status_code == 400
    assert "only passkey for this server address" in res_with_null.json()["detail"]


def test_browser_launch_failure_prints_stderr_recovery_guidance(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    cfg = _cfg(tmp_path)
    monkeypatch.setattr(start_cli, "open_in_browser", lambda _path: False)

    url = f"http://{LOCAL_START_HOST}:8765"
    start_cli._mint_and_open_browser(cfg, instance_id="launch-fail-instance", url=url)
    err = capsys.readouterr().err
    assert "Warning: could not open your browser automatically." in err
    assert url in err
    assert "chavanni start" in err


def test_sign_in_file_is_outside_hidden_folders_when_snap_browsers_may_open_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A snap browser can't read ~/.local, so the file goes to the home folder and is cleaned up."""
    home = tmp_path / "home"
    snaps = tmp_path / "snap-apps"
    home.mkdir()
    snaps.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setattr(web_auth, "SNAP_APPS_DIR", snaps)
    cfg = _cfg(tmp_path)
    opened: list[Path] = []
    monkeypatch.setattr(start_cli, "open_in_browser", lambda path: opened.append(path) or True)
    for _ in range(2):
        start_cli._mint_and_open_browser(
            cfg, instance_id="snap-instance", url=f"http://{LOCAL_START_HOST}:9124"
        )
    used, unused = opened
    assert used.parent == unused.parent == home
    assert not used.name.startswith(".")
    assert _mode(used) == 0o600

    code = re.search(r'name="code" value="([^"]+)"', used.read_text(encoding="utf-8"))
    assert code is not None
    app, _ = _start_app(cfg, port=9124, instance_id="snap-instance")
    status, _headers, payload = _asgi_call(
        app,
        "POST",
        "/api/auth/start-signin",
        headers=[
            ("host", f"{LOCAL_START_HOST}:9124"),
            ("origin", "null"),
            ("content-type", "application/x-www-form-urlencoded"),
        ],
        body=urllib.parse.urlencode({"code": code.group(1)}).encode(),
        host_port=9124,
    )
    assert status == 200, payload
    assert not used.exists()
    web_auth.sweep_handoff_files(cfg.locks_dir, remove_all=True)  # Another Chavanni shuts down.
    assert unused.exists()

    own_file = home / "Chavanni-sign-in-notes.html"
    own_file.write_text("mine", encoding="utf-8")
    old_ts = time.time() - 120.0
    for path in (unused, own_file):
        os.utime(path, (old_ts, old_ts))
    web_auth.sweep_handoff_files(cfg.locks_dir)
    assert list(home.iterdir()) == [own_file]


def test_opening_a_new_version_while_the_old_one_runs_says_to_quit_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _cfg(tmp_path)
    conn = sqlite3.connect(str(cfg.db_path))
    conn.execute("PRAGMA user_version = 2")
    conn.close()
    now = datetime.now(UTC).isoformat()
    write_runtime_record(
        cfg,
        RuntimeRecord(
            mode="start",
            status="ready",
            pid=os.getpid(),
            host=LOCAL_START_HOST,
            port=9242,
            hostname=socket.gethostname(),
            started_at=now,
            updated_at=now,
            instance_id="old-version",
        ),
    )
    lock = WebProcessLock.acquire(cfg)
    assert lock is not None
    monkeypatch.setattr(start_cli, "verify_running_start_instance", lambda *_a, **_k: True)
    monkeypatch.setattr(start_cli, "has_gui_session", lambda: True)
    monkeypatch.setattr(start_cli, "open_in_browser", lambda _path: True)
    try:
        for reopen_only in (True, False):
            with pytest.raises(start_cli.StartError, match="older version .* still running.*Quit"):
                start_cli.run_start_command(cfg, reopen_only=reopen_only)
    finally:
        lock.release()


def test_start_reopen_waits_briefly_for_runtime_record_after_lock_acquired(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    cfg = _cfg(tmp_path)
    lock = WebProcessLock.acquire(cfg)
    assert lock is not None
    now = datetime.now(UTC).isoformat()
    record = RuntimeRecord(
        mode="start",
        status="ready",
        pid=os.getpid(),
        host=LOCAL_START_HOST,
        port=9241,
        hostname=socket.gethostname(),
        started_at=now,
        updated_at=now,
        instance_id="delayed-start-instance",
    )

    def _delayed_write() -> None:
        time.sleep(0.15)
        write_runtime_record(cfg, record, exclusive=True)

    writer = threading.Thread(target=_delayed_write, daemon=True)
    monkeypatch.setattr(start_cli, "verify_running_start_instance", lambda rec, cfg=None: rec == record)
    try:
        writer.start()
        rc = start_cli.run_start_command(cfg, no_browser=True)
        assert rc == 0
        out = capsys.readouterr().out
        assert f"Chavanni is already running at http://{LOCAL_START_HOST}:9241" in out
    finally:
        writer.join(timeout=2.0)
        lock.release()
