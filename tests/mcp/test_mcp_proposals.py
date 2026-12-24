"""Tests for MCP proposal tools, permission gates, opaque receipts, 5 MiB HTTP, and restore auto-pause (issue #212)."""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from chavanni.core.config import Config
from chavanni.core.db.atomic_restore import restore_bundle_atomically
from chavanni.core.db.backup import write_checked_backup
from chavanni.core.db.connect import connect_rw, write_tx
from chavanni.core.db.migrate import migrate
from chavanni.core.db.restore import restore_database
from chavanni.core.review_queue import list_review_items
from chavanni.core.settings import (
    create_mcp_token,
    list_mcp_tokens,
    pause_mcp_token,
    resume_mcp_token,
    revoke_mcp_token,
)
from chavanni.mcp import server as mcp_server_mod
from chavanni.mcp.server import build_standalone_http_app, create_mcp_server
from chavanni.web.app import create_app
from chavanni.web.auth import create_session, session_cookie_name


def _setup_world(tmp_path: Path) -> Config:
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "config")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            conn.execute(
                "INSERT INTO pans (pan, label, is_primary, created_at, pan_id) VALUES (?, ?, 1, '2026-01-01T00:00:00+00:00', 'pan_a')",
                ("ABCDE1234F", "Person A"),
            )
            conn.execute(
                "INSERT INTO pans (pan, label, is_primary, created_at, pan_id) VALUES (?, ?, 0, '2026-01-01T00:00:00+00:00', 'pan_b')",
                ("FGHIJ5678K", "Person B"),
            )
    finally:
        conn.close()
    return cfg


def _mcp_rpc(client: httpx.Client | TestClient, token: str, tool: str, arguments: dict, *, url: str = "/mcp/") -> httpx.Response:
    body = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": tool, "arguments": arguments},
    }
    return client.post(
        url,
        json=body,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json, text/event-stream",
        },
    )


def _rpc_tool_payload(resp: httpx.Response) -> dict:
    data = resp.json()
    assert "result" in data, data
    res = data["result"]
    assert not res.get("isError"), res
    if "structuredContent" in res and isinstance(res["structuredContent"], dict):
        return res["structuredContent"]
    return json.loads(res["content"][0]["text"])


def test_mcp_permission_gates_opaque_receipts_and_out_of_scope_pan(tmp_path: Path) -> None:
    cfg = _setup_world(tmp_path)
    conn = connect_rw(cfg.db_path)
    try:
        _, _, ro_tok = create_mcp_token(conn, "RO", preset="read_only")
        _, _, sub_tok = create_mcp_token(conn, "Sub", preset="submit_only", allowed_pan_ids=["pan_a"])
        ai_id, _, ai_tok = create_mcp_token(conn, "AI", preset="ai_agent")
    finally:
        conn.close()

    app = build_standalone_http_app(cfg, create_mcp_server(cfg))
    with TestClient(app) as client:
        # Read-only token can call list_pans and get_statement_schema, but NOT submit_statement or propose_corporate_action
        r_pans = _mcp_rpc(client, ro_tok, "list_pans", {})
        assert r_pans.status_code == 200
        assert not r_pans.json()["result"].get("isError")

        r_schema = _mcp_rpc(client, ro_tok, "get_statement_schema", {})
        assert r_schema.status_code == 200
        assert _rpc_tool_payload(r_schema)["title"] == "Chavanni statement-v1"

        stmt = {
            "format": "statement-v1",
            "events": [
                {
                    "account": "ZRD-B",
                    "pan": "FGHIJ5678K",  # outside pan_a scope!
                    "kind": "equity",
                    "isin": "INE002A01018",
                    "name": "Reliance",
                    "event_type": "BUY",
                    "trade_date": "2024-06-15",
                    "quantity": "5",
                    "price": "100.00",
                    "amount": "500.00",
                }
            ],
        }
        r_ro_sub = _mcp_rpc(client, ro_tok, "submit_statement", {"statement": stmt})
        assert r_ro_sub.json()["result"]["isError"] is True

        # Submit-only token can call get_statement_schema and submit_statement, but NOT list_pans or propose_corporate_action
        assert not _mcp_rpc(client, sub_tok, "get_statement_schema", {}).json()["result"].get("isError")
        assert _mcp_rpc(client, sub_tok, "list_pans", {}).json()["result"]["isError"] is True
        assert _mcp_rpc(
            client,
            sub_tok,
            "propose_corporate_action",
            {"operations": [{"action_kind": "SPLIT", "isin": "INE002A01018", "ex_date": "2024-06-15", "ratio_num": "2", "ratio_den": "1"}]},
        ).json()["result"]["isError"] is True

        # Out-of-scope PAN is silently queued for owner with neutral opaque receipt!
        r_sub = _mcp_rpc(client, sub_tok, "submit_statement", {"statement": stmt, "retry_key": "k1"})
        receipt = _rpc_tool_payload(r_sub)
        assert set(receipt.keys()) == {"submission_id", "state", "deduplicated"}
        assert receipt["state"] == "queued"
        assert receipt["deduplicated"] is False

        conn_check = connect_rw(cfg.db_path)
        try:
            items = list_review_items(conn_check, state="pending")["items"]
            assert len(items) == 1
            assert items[0]["out_of_scope_pan"] is True
        finally:
            conn_check.close()

        # AI agent can propose corporate actions and gets opaque receipt
        r_prop = _mcp_rpc(
            client,
            ai_tok,
            "propose_corporate_action",
            {"operations": [{"action_kind": "SPLIT", "isin": "INE002A01018", "ex_date": "2024-06-15", "ratio_num": "2", "ratio_den": "1"}]},
        )
        prop_receipt = _rpc_tool_payload(r_prop)
        assert set(prop_receipt.keys()) == {"submission_id", "state", "deduplicated"}
        assert prop_receipt["state"] == "queued"

        # Pausing the token returns 403 over HTTP
        conn_p = connect_rw(cfg.db_path)
        try:
            assert pause_mcp_token(conn_p, ai_id) is True
        finally:
            conn_p.close()

        r_paused = _mcp_rpc(client, ai_tok, "list_pans", {})
        assert r_paused.status_code == 403
        assert "paused" in r_paused.json()["error"].lower()

        conn_r = connect_rw(cfg.db_path)
        try:
            assert resume_mcp_token(conn_r, ai_id) is True
        finally:
            conn_r.close()
        assert _mcp_rpc(client, ai_tok, "list_pans", {}).status_code == 200


def test_read_tools_never_touch_connect_rw_and_stdio_read_only_flag(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = _setup_world(tmp_path)
    mcp = create_mcp_server(cfg, read_only=True)

    # Read tools must NEVER call connect_rw!
    def _forbid_rw(*_args, **_kwargs):
        raise AssertionError("Read tool called connect_rw!")

    monkeypatch.setattr(mcp_server_mod, "connect_rw", _forbid_rw)
    res = asyncio.run(mcp.call_tool("list_pans", {}))
    assert res is not None

    # --read-only stdio server refuses submit_statement and propose_corporate_action
    with pytest.raises(Exception, match="submit"):
        asyncio.run(
            mcp.call_tool(
                "submit_statement",
                {"statement": {"format": "statement-v1", "events": []}},
            )
        )


def test_5mib_statement_over_mounted_and_standalone_http_including_chunked(tmp_path: Path) -> None:
    cfg = _setup_world(tmp_path)
    conn = connect_rw(cfg.db_path)
    try:
        _, _, ai_tok = create_mcp_token(conn, "BigSubmitter", preset="ai_agent")
    finally:
        conn.close()

    # ~4.6 MiB statement (> 4 MiB JSON_REQUEST_LIMIT, < 5 MiB MAX_REVIEW_PAYLOAD_BYTES)
    events = [
        {
            "account": "ZRD-1",
            "pan": "ABCDE1234F",
            "kind": "equity",
            "isin": "INE002A01018",
            "name": "Reliance Industries Ltd",
            "event_type": "BUY",
            "trade_date": "2024-06-15",
            "quantity": "1",
            "price": "100.00",
            "amount": "100.00",
        }
        for _ in range(20000)
    ]
    payload_bytes = json.dumps(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "submit_statement",
                "arguments": {
                    "statement": {"format": "statement-v1", "events": events},
                    "retry_key": "big-1",
                },
            },
        }
    ).encode("utf-8")
    assert 4 * 1024 * 1024 < len(payload_bytes) < 5 * 1024 * 1024

    # 1) Standalone HTTP (chunked iterator -> no Content-Length)
    standalone = build_standalone_http_app(cfg, create_mcp_server(cfg))
    with TestClient(standalone) as client:
        def _chunks():
            step = 256 * 1024
            for i in range(0, len(payload_bytes), step):
                yield payload_bytes[i : i + step]

        resp = client.post(
            "/mcp/",
            content=_chunks(),
            headers={
                "Authorization": f"Bearer {ai_tok}",
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream",
            },
        )
        assert resp.status_code == 200
        assert _rpc_tool_payload(resp)["state"] == "queued"

    # 2) Mounted /mcp in full FastAPI web app
    web_app = create_app(cfg)
    with TestClient(web_app) as client:
        resp2 = client.post(
            "/mcp/",
            content=payload_bytes,
            headers={
                "Authorization": f"Bearer {ai_tok}",
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream",
            },
        )
        assert resp2.status_code == 200
        assert _rpc_tool_payload(resp2)["deduplicated"] is True


def test_restore_pauses_every_token_and_sample_mode_refuses_token_writes(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    cfg = _setup_world(tmp_path)
    conn = connect_rw(cfg.db_path)
    try:
        ro_id, _, _ = create_mcp_token(conn, "RO", preset="read_only")
        sub_id, _, _ = create_mcp_token(conn, "Sub", preset="submit_only")
        ai_id, _, raw_ai = create_mcp_token(conn, "AI", preset="ai_agent")
        backup_db = tmp_path / "backup.db"
        write_checked_backup(conn, backup_db)
        # Revoked after the backup, so the backup still has it as active.
        assert revoke_mcp_token(conn, ro_id)
    finally:
        conn.close()

    # 1) Plain SQLite restore_database
    restore_database(cfg, backup_db)
    conn2 = connect_rw(cfg.db_path)
    try:
        by_id = {t["id"]: t for t in list_mcp_tokens(conn2)}
        assert by_id[ro_id]["paused_at"] is not None
        assert by_id[sub_id]["paused_at"] is not None
        assert by_id[ai_id]["paused_at"] is not None
    finally:
        conn2.close()

    # 2) Atomic bundle restore_bundle_atomically
    bundle_dir = tmp_path / "bundle"
    bundle_dir.mkdir()
    (bundle_dir / "chavanni.db").write_bytes(backup_db.read_bytes())
    (bundle_dir / "config.toml").write_text("", encoding="utf-8")
    (bundle_dir / "master.key").write_bytes(b"0" * 32)
    (bundle_dir / "installation.id").write_text("inst-1\n", encoding="utf-8")
    (bundle_dir / "imports").mkdir()
    restore_bundle_atomically(cfg, bundle_dir)
    conn3 = connect_rw(cfg.db_path)
    try:
        by_id2 = {t["id"]: t for t in list_mcp_tokens(conn3)}
        assert by_id2[ro_id]["paused_at"] is not None
        assert by_id2[sub_id]["paused_at"] is not None
        assert by_id2[ai_id]["paused_at"] is not None
    finally:
        conn3.close()

    # 3) Sample mode refuses MCP token mutations with 400
    web_app = create_app(cfg)
    conn4 = connect_rw(cfg.db_path)
    try:
        sid = create_session(conn4, scope="full")
    finally:
        conn4.close()

    with caplog.at_level(logging.DEBUG), TestClient(web_app) as client:
        client.cookies.set(session_cookie_name(cfg), sid.session_id)
        hdrs = {"Origin": "http://testserver"}
        sample_hdrs = {"Origin": "http://testserver", "X-Chavanni-Data-Mode": "sample"}
        assert client.post("/api/sample-data/enter", headers=hdrs).status_code == 200
        assert client.post("/api/settings/mcp-tokens", json={"label": "Nope"}, headers=sample_hdrs).status_code == 400
        assert client.post(f"/api/settings/mcp-tokens/{ro_id}/pause", headers=sample_hdrs).status_code == 400
        assert client.post(f"/api/settings/mcp-tokens/{ai_id}/resume", headers=sample_hdrs).status_code == 400
        assert client.delete(f"/api/settings/mcp-tokens/{ro_id}", headers=sample_hdrs).status_code == 400
        assert client.post("/api/sample-data/leave", headers=hdrs).status_code == 200

    # Zero log leakage of raw chv_ tokens
    assert raw_ai not in caplog.text


def test_review_preview_masks_pran_and_pan_in_account_keys_and_mcp_redacts_validation_errors(
    tmp_path: Path,
) -> None:
    cfg = _setup_world(tmp_path)
    conn = connect_rw(cfg.db_path)
    try:
        _, _, ai_tok = create_mcp_token(conn, "AI", preset="ai_agent")
        sid = create_session(conn, scope="full")
    finally:
        conn.close()

    # 1) MCP strict_call_tool must redact raw PANs in unknown argument names AND Pydantic errors!
    standalone = build_standalone_http_app(cfg, create_mcp_server(cfg))
    with TestClient(standalone) as client:
        r_unknown = _mcp_rpc(client, ai_tok, "list_pans", {"ABCDE1234F": "x"})
        assert "ABCDE1234F" not in r_unknown.text

        r_pydantic = _mcp_rpc(client, ai_tok, "list_events", {"limit": "ABCDE1234F"})
        assert "ABCDE1234F" not in r_pydantic.text

        # Submit an NPS statement with a raw 12-digit PRAN and no PAN (so owner confirms PAN in Inbox)
        r_nps = _mcp_rpc(
            client,
            ai_tok,
            "submit_statement",
            {
                "title": "NPS Tier I",
                "statement": {
                    "format": "statement-v1",
                    "events": [
                        {
                            "pran": "110099887766",
                            "kind": "nps",
                            "nps_tier": "I",
                            "scheme_code": "SM008001",
                            "pension_fund_manager": "HDFC",
                            "asset_class": "E",
                            "name": "HDFC NPS Scheme E Tier I",
                            "event_type": "BUY",
                            "trade_date": "2024-06-15",
                            "quantity": "100",
                            "price": "40.00",
                            "amount": "4000.00",
                        }
                    ],
                },
            },
        )
        assert _rpc_tool_payload(r_nps)["state"] == "queued"

    # 2) Web preview must never expose raw PRAN or PAN in account_key, and must round-trip approve!
    web_app = create_app(cfg)
    with TestClient(web_app) as client:
        client.cookies.set(session_cookie_name(cfg), sid.session_id)
        hdrs = {"Origin": "http://testserver"}
        items = client.get("/api/review-items?state=pending").json()["items"]
        item_id = items[0]["id"]

        prev_resp = client.post(
            f"/api/review-items/{item_id}/preview", json={}, headers=hdrs
        )
        assert prev_resp.status_code == 200
        assert "110099887766" not in prev_resp.text
        prev_json = prev_resp.json()
        acc_key = prev_json["statement_preview"]["unconfirmed_accounts"][0]["account_key"]
        assert acc_key.startswith("acc_")
        assert prev_json["statement_preview"]["diff_events"][0]["account_key"] == acc_key

        # Re-preview with PAN confirmation using the opaque acc_... key, then approve!
        prev2 = client.post(
            f"/api/review-items/{item_id}/preview",
            json={"owner_choices": {"pan_confirmations": {acc_key: "ABCDE1234F"}}},
            headers=hdrs,
        )
        assert prev2.status_code == 200
        assert "110099887766" not in prev2.text
        rev = prev2.json()["preview_revision"]

        appr = client.post(
            f"/api/review-items/{item_id}/approve",
            json={
                "preview_revision": rev,
                "owner_choices": {"pan_confirmations": {acc_key: "ABCDE1234F"}},
            },
            headers=hdrs,
        )
        assert appr.status_code == 200
        assert appr.json()["state"] == "applied"
        assert "110099887766" not in appr.text

        # Previewing the now-applied item returns 409
        prev_after = client.post(
            f"/api/review-items/{item_id}/preview", json={}, headers=hdrs
        )
        assert prev_after.status_code == 409
