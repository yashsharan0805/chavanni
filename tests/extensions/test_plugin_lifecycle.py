"""Lifecycle, alert/proposal routing, 3-failure auto-pause, Data Health, restore, export & CLI tests (#213)."""

from __future__ import annotations

import io
import json
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from chavanni.core.alert_rules import evaluate_alert_rules
from chavanni.core.analytics.data_health import build_data_health
from chavanni.core.config import Config
from chavanni.core.db.connect import connect_rw, write_tx
from chavanni.core.db.migrate import migrate
from chavanni.core.db.restore import finalize_staged_database
from chavanni.core.extensions import plugins as plugins_mod
from chavanni.core.extensions.plugins import (
    PluginError,
    install_user_plugin_zip,
    preview_plugin_on_sample,
    run_all_enabled_plugins,
    set_plugins_global_enabled,
    toggle_plugin,
    uninstall_user_plugin,
)
from chavanni.core.ingest.pipeline import preview_import
from chavanni.core.ledger.engine import load_ledger
from chavanni.core.ledger_export import (
    commit_ledger_export,
    export_ledger_archive,
    parse_ledger_export,
)
from chavanni.core.review_queue import enqueue_change_set
from chavanni.web.app import create_app
from chavanni.web.auth import create_session, session_cookie_name


def _wat_to_wasm(wat: str) -> bytes:
    code = "import sys, wasmtime; sys.stdout.buffer.write(wasmtime.wat2wasm(sys.stdin.read()))"
    proc = subprocess.run(
        [sys.executable, "-I", "-B", "-c", code],
        input=wat.encode("utf-8"),
        capture_output=True,
        check=True,
        timeout=15,
    )
    return proc.stdout


def _make_plugin_zip(manifest_toml: str, wasm_bytes: bytes) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.toml", manifest_toml)
        zf.writestr("plugin.wasm", wasm_bytes)
    return buf.getvalue()


def _make_static_output_wasm(json_text: str) -> bytes:
    escaped = "".join(f"\\{b:02x}" for b in json_text.encode("utf-8"))
    length = len(json_text.encode("utf-8"))
    wat = f"""
    (module
      (import "wasi_snapshot_preview1" "fd_write"
        (func $fd_write (param i32 i32 i32 i32) (result i32)))
      (memory (export "memory") 1)
      (data (i32.const 100) "{escaped}")
      (func (export "_start")
        (i32.store (i32.const 0) (i32.const 100))
        (i32.store (i32.const 4) (i32.const {length}))
        (drop (call $fd_write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 8)))
      )
    )
    """
    return _wat_to_wasm(wat)


def test_unverified_alerts_inbox_only_and_proposals_pending(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Unverified plugin alerts stay Inbox-only (0 webhook deliveries) and proposals enter pending queue."""
    monkeypatch.setenv("CHAVANNI_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(tmp_path / "config"))
    cfg = Config.load()
    cfg.ensure_dirs()
    migrate(cfg.db_path)

    manifest = """
schema_version = 1
id = "unverified_router"
name = "Unverified router"
version = "1.0.0"
description = "Emits card, alert, and corporate-action proposal"
views = ["overview"]
outputs = ["cards", "alerts", "proposals"]
"""
    payload = json.dumps(
        {
            "schema_version": 1,
            "cards": [{"key": "c1", "title": "Custom card", "metrics": [{"label": "M", "value": "1"}]}],
            "alerts": [
                {
                    "dedup_key": "test-alert",
                    "severity": "warning",
                    "title": "Plugin alert",
                    "body": "Body text",
                    "link_path": "/overview",
                }
            ],
            "proposals": [
                {
                    "title": "Sample 2:1 split",
                    "retry_key": "split-1",
                    "operations": [
                        {
                            "op": "corporate_action",
                            "action_kind": "SPLIT",
                            "isin": "INE002A01018",
                            "ex_date": "2026-06-01",
                            "ratio_num": "2",
                            "ratio_den": "1",
                        }
                    ],
                    "evidence": [{"source": "plugin_notice", "quote": "2:1 stock split"}],
                }
            ],
            "logs": ["ran ok"],
        }
    )
    wasm = _make_static_output_wasm(payload)
    zip_bytes = _make_plugin_zip(manifest, wasm)

    conn = connect_rw(cfg.db_path)
    try:
        # Enable webhook so we can verify unverified plugin alerts do NOT enqueue deliveries!
        with write_tx(conn):
            conn.execute(
                """
                UPDATE alert_webhook_config
                SET enabled = 1, preset = 'ntfy', min_severity = 'info', config_revision = 2
                WHERE id = 1
                """
            )
        install_user_plugin_zip(conn, zip_bytes)
        plugin_dict, outcome = toggle_plugin(conn, cfg, "unverified_router", enabled=True)
        assert plugin_dict["enabled"] is True
        assert outcome is not None and outcome.ok is True
        assert outcome.cards_count == 1
        assert outcome.alerts_count == 1
        assert outcome.proposals_count == 1

        alert_row = conn.execute("SELECT * FROM alerts WHERE source = 'plugin:unverified_router@1.0.0'").fetchone()
        assert alert_row is not None
        assert alert_row["dedup_key"] == "plugin:unverified_router:test-alert"

        # Unverified plugin must NEVER enqueue webhook deliveries.
        deliveries = conn.execute("SELECT count(*) FROM alert_deliveries").fetchone()[0]
        assert deliveries == 0

        # Proposal enters pending review queue (never auto-applied).
        review_row = conn.execute(
            "SELECT * FROM review_items WHERE producer = 'plugin:unverified_router@1.0.0'"
        ).fetchone()
        assert review_row is not None
        assert review_row["state"] == "pending"

        # Nor through the built-in alert about that proposal, which repeats the plugin's text.
        evaluate_alert_rules(conn, cfg)
        reviews = "SELECT id FROM alerts WHERE rule_id = 'corporate_action_review' ORDER BY id"
        [about_plugin] = conn.execute(reviews).fetchall()
        assert conn.execute("SELECT count(*) FROM alert_deliveries").fetchone()[0] == 0
        # The same alert about anyone else's proposal still reaches the webhook.
        split = {"action_kind": "SPLIT", "isin": "INE009A01021", "ex_date": "2026-06-01", "ratio_num": "5"}
        enqueue_change_set(conn, operations=[split], producer="mcp_token:1", producer_label="Agent")
        evaluate_alert_rules(conn, cfg)
        sent = conn.execute("SELECT alert_id FROM alert_deliveries").fetchall()
        assert len(sent) == 1 and sent[0]["alert_id"] != about_plugin["id"]
    finally:
        conn.close()


def _install(conn, plugin_id: str, output: dict) -> None:
    manifest = f"""
schema_version = 1
id = "{plugin_id}"
name = "{plugin_id}"
version = "1.0.0"
description = "Prints a fixed output"
views = ["overview"]
outputs = ["cards", "proposals"]
"""
    full = {"schema_version": 1, "cards": [], "alerts": [], "proposals": [], "logs": [], **output}
    install_user_plugin_zip(conn, _make_plugin_zip(manifest, _make_static_output_wasm(json.dumps(full))))


def _split_proposal(quote: str, **op: object) -> dict:
    split = {"action_kind": "SPLIT", "isin": "INE002A01018", "ex_date": "2026-06-01", "ratio_num": "2", **op}
    evidence = [{"source": "notice", "quote": quote}]
    return {"proposals": [{"title": "Split", "retry_key": "k", "operations": [split], "evidence": evidence}]}


@pytest.mark.parametrize(
    ("before", "output"),
    [
        (_split_proposal("price 100"), _split_proposal("price 101")),
        (None, {"cards": [{"key": "c", "title": "\ud800"}]}),
        (None, {"cards": [{"key": "c", "title": "T", "badge": {"label": "L", "tone": []}}]}),
        (None, _split_proposal("x", isin=None, instrument_id=2**70)),
    ],
    ids=["retry_key used again", "invalid Unicode", "list as a tone", "id over 64 bits"],
)
def test_refused_output_is_a_counted_failure_and_others_still_run(
    tmp_path: Path, before: dict | None, output: dict
) -> None:
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "config")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    conn = connect_rw(cfg.db_path)
    try:
        if before is not None:
            _install(conn, "a_refused", before)
            assert toggle_plugin(conn, cfg, "a_refused", enabled=True)[1].ok
            uninstall_user_plugin(conn, "a_refused")
        _install(conn, "a_refused", output)
        _install(conn, "b_fine", {"cards": [{"key": "c", "title": "Fine"}]})
        _, first = toggle_plugin(conn, cfg, "a_refused", enabled=True)
        assert first is not None and not first.ok and first.error
        toggle_plugin(conn, cfg, "b_fine", enabled=True)

        assert run_all_enabled_plugins(cfg) == {"ran": 2, "ok": 1, "failed": 1, "paused": []}
        assert run_all_enabled_plugins(cfg)["paused"] == ["a_refused"]
        assert run_all_enabled_plugins(cfg) == {"ran": 1, "ok": 1, "failed": 0, "paused": []}
    finally:
        conn.close()


def test_a_crash_in_one_plugin_run_does_not_stop_the_others(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "config")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    conn = connect_rw(cfg.db_path)
    try:
        for plugin_id in ("a_crash", "b_fine"):
            _install(conn, plugin_id, {})
            toggle_plugin(conn, cfg, plugin_id, enabled=True)
        run = plugins_mod._execute_plugin_locked

        def crash(conn, config, plugin_id, **kw):
            if plugin_id == "a_crash":
                raise RuntimeError("bug")
            return run(conn, config, plugin_id, **kw)

        monkeypatch.setattr(plugins_mod, "_execute_plugin_locked", crash)
        assert run_all_enabled_plugins(cfg) == {"ran": 2, "ok": 1, "failed": 1, "paused": []}
    finally:
        conn.close()


def test_preview_explains_output_that_is_not_valid_unicode(tmp_path: Path) -> None:
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "config")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    conn = connect_rw(cfg.db_path)
    try:
        _install(conn, "bad_text", {"cards": [{"key": "c", "title": "\ud800"}]})
        with pytest.raises(PluginError, match="Unicode"):
            preview_plugin_on_sample(conn, "bad_text")
    finally:
        conn.close()


def test_three_failure_auto_pause_data_health_empty_ledger_and_kill_switch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """3 consecutive failures auto-pause plugin, surface in Data Health even on empty ledger, and kill switch hides cards."""
    monkeypatch.setenv("CHAVANNI_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(tmp_path / "config"))
    cfg = Config.load()
    cfg.ensure_dirs()
    migrate(cfg.db_path)

    manifest = """
schema_version = 1
id = "always_fails"
name = "Always fails"
version = "1.0.0"
description = "Exits with error"
views = ["overview"]
outputs = ["cards"]
"""
    failing_wat = """
    (module
      (import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))
      (memory (export "memory") 1)
      (func (export "_start")
        (call $exit (i32.const 1))
      )
    )
    """
    zip_bytes = _make_plugin_zip(manifest, _wat_to_wasm(failing_wat))

    conn = connect_rw(cfg.db_path)
    try:
        install_user_plugin_zip(conn, zip_bytes)
        # Failure 1 (via enable)
        _, out1 = toggle_plugin(conn, cfg, "always_fails", enabled=True)
        assert out1 is not None and not out1.ok and not out1.paused

        # Redundant enable must NOT reset consecutive_failures (counts as failure 2).
        p2, out2 = toggle_plugin(conn, cfg, "always_fails", enabled=True)
        assert p2["consecutive_failures"] == 2
        assert out2 is not None and not out2.paused

        # Failure 3 (via scheduled run_all_enabled_plugins) -> auto-pauses!
        summary = run_all_enabled_plugins(cfg)
        assert "always_fails" in summary["paused"]

        row = conn.execute("SELECT * FROM plugin_state WHERE plugin_id = 'always_fails'").fetchone()
        assert row["paused_at"] is not None
        assert row["consecutive_failures"] == 3

        # Data Health surfaces plugin_paused EVEN ON AN EMPTY LEDGER!
        ledger = load_ledger(conn)
        health = build_data_health(ledger, conn, cfg)
        assert health["empty"] is True
        codes = [it["code"] for it in health["items"]]
        assert "plugin_paused" in codes

        # Global kill switch hides plugin_paused and Overview cards.
        set_plugins_global_enabled(conn, False)
        health_off = build_data_health(ledger, conn, cfg)
        assert "plugin_paused" not in [it["code"] for it in health_off["items"]]
    finally:
        conn.close()


def test_overview_hides_cards_when_pan_filtered_or_globally_disabled(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CHAVANNI_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(tmp_path / "config"))
    cfg = Config.load()
    cfg.ensure_dirs()
    migrate(cfg.db_path)

    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            conn.execute(
                "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('ABCDE1234F', 'Primary', 1, '2025-01-01T00:00:00+00:00')"
            )
        sess = create_session(conn, scope="full")
    finally:
        conn.close()

    app = create_app(cfg)
    with TestClient(
        app,
        base_url="https://localhost",
        cookies={session_cookie_name(cfg): sess.session_id},
        headers={"Origin": "https://localhost"},
    ) as client:
        # Invalid draft settings on preview must return HTTP 400 (not 500).
        r_bad_prev = client.post(
            "/api/extensions/plugins/asset_drift/preview",
            json={
                "settings": {
                    "target_equity_pct": "50",
                    "target_debt_pct": "30",
                    "target_gold_pct": "10",
                }
            },
        )
        assert r_bad_prev.status_code == 400, r_bad_prev.text

        dm_before = client.get("/api/data-mode").json()
        assert dm_before["plugins_version"]

        r_tog = client.post("/api/extensions/plugins/asset_drift/toggle", json={"enabled": True})
        assert r_tog.status_code == 200

        dm_after = client.get("/api/data-mode").json()
        assert dm_after["plugins_version"] != dm_before["plugins_version"]

        ov = client.get("/api/overview").json()
        assert len(ov["plugin_cards"]) == 1
        assert ov["plugin_cards"][0]["plugin_id"] == "asset_drift"

        # Filtered by PAN -> plugin cards hidden.
        meta = client.get("/api/meta").json()
        pan_id = meta["pans"][0]["pan_id"]
        ov_pan = client.get(f"/api/overview?pan_id={pan_id}").json()
        assert ov_pan["plugin_cards"] == []

        # Global kill switch off -> plugin cards immediately hidden (cache stamp invalidated).
        r_off = client.post("/api/extensions/plugins/global", json={"enabled": False})
        assert r_off.status_code == 200
        ov_off = client.get("/api/overview").json()
        assert ov_off["plugin_cards"] == []


def test_restore_atomic_auto_pause_and_archive_import_guard(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """finalize_staged_database auto-pauses enabled user plugins and clears cards; archive import preserves local kill switch."""
    monkeypatch.setenv("CHAVANNI_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("CHAVANNI_CONFIG_DIR", str(tmp_path / "config"))
    cfg = Config.load()
    cfg.ensure_dirs()
    migrate(cfg.db_path)

    manifest = """
schema_version = 1
id = "restored_demo"
name = "Restored demo"
version = "1.0.0"
description = "Demo"
views = ["overview"]
outputs = ["cards"]
"""
    wasm = _make_static_output_wasm(
        json.dumps({"schema_version": 1, "cards": [{"key": "c1", "title": "Hi"}], "alerts": [], "proposals": [], "logs": []})
    )
    conn = connect_rw(cfg.db_path)
    try:
        install_user_plugin_zip(conn, _make_plugin_zip(manifest, wasm))
        toggle_plugin(conn, cfg, "restored_demo", enabled=True)
        assert conn.execute("SELECT count(*) FROM plugin_cards").fetchone()[0] == 1
    finally:
        conn.close()

    # Run atomic restore sanitization directly on the DB.
    finalize_staged_database(cfg.db_path)

    conn = connect_rw(cfg.db_path)
    try:
        st = conn.execute("SELECT * FROM plugin_state WHERE plugin_id = 'restored_demo'").fetchone()
        assert st["paused_at"] is not None
        assert st["pause_reason"] == "restored_from_backup"
        assert conn.execute("SELECT count(*) FROM plugin_cards").fetchone()[0] == 0

        # Export archive from this DB (with plugins_enabled = true) and import into a fresh DB where plugins_enabled = false.
        archive_bytes = export_ledger_archive(conn)
    finally:
        conn.close()

    db2 = tmp_path / "imported.db"
    migrate(db2)
    conn2 = connect_rw(db2)
    try:
        set_plugins_global_enabled(conn2, False)
        parsed_archive = parse_ledger_export(archive_bytes)
        preview = preview_import(conn2, archive_bytes, "export.zip")
        commit_ledger_export(conn2, preview, parsed_archive)
        val = conn2.execute("SELECT value FROM app_settings WHERE key = 'plugins_enabled'").fetchone()["value"]
        assert val == "false", "Archive import must preserve local plugins_enabled kill switch"
        assert conn2.execute("SELECT count(*) FROM user_plugins").fetchone()[0] == 0
    finally:
        conn2.close()


def test_cli_ext_test_without_existing_db(tmp_path: Path) -> None:
    """`chavanni ext test <dir>` works with zero existing portfolio DB or config dir."""
    repo_root = Path(__file__).resolve().parents[2]
    env = {
        "PATH": "/usr/bin:/bin",
        "CHAVANNI_DATA_DIR": str(tmp_path / "nonexistent-data"),
        "CHAVANNI_CONFIG_DIR": str(tmp_path / "nonexistent-config"),
    }
    for rel in ("plugins/asset-drift", "plugins/goal-projection"):
        proc = subprocess.run(
            [sys.executable, "-m", "chavanni", "ext", "test", str(repo_root / rel), "--json"],
            env=env,
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )
        assert proc.returncode == 0, proc.stderr
        parsed = json.loads(proc.stdout)
        assert parsed["ok"] is True
        assert parsed["output"]["cards"]
    # Neither nonexistent dir should have been created!
    assert not (tmp_path / "nonexistent-data").exists()
    assert not (tmp_path / "nonexistent-config").exists()
