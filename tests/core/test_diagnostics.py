"""Unit tests for diagnostics redaction, ring buffer, tail truncation, and metadata hygiene."""

from __future__ import annotations

import logging
import threading
from pathlib import Path

from chavanni.core.config import Config
from chavanni.core.db.connect import connect_rw, write_tx
from chavanni.core.db.migrate import migrate
from chavanni.core.diagnostics import (
    LOG_FILE_TAIL_BYTES,
    build_diagnostics_payload,
    build_diagnostics_text,
    collect_environment_metadata,
    get_diagnostics_ring_handler,
    read_diagnostic_logs,
    scrub_diagnostic_line,
)


def _make_cfg(tmp_path: Path) -> Config:
    cfg = Config.load_paths(data_dir=tmp_path / "data", config_dir=tmp_path / "config")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    return cfg


def test_scrub_diagnostic_line_redacts_all_sensitive_patterns() -> None:
    known_pan = "ABCDE1234F"
    known_pran = "110099887766"
    samples = [
        f"Raw PAN {known_pan} and spaced ABCDE 1234 F and encoded ABCDE%31234F",
        f"Known PRAN {known_pran} and context PRAN: 110011223344",
        "MCP token chv_secretToken12345 and start code chvs_abcdef1234567890",
        "Authorization: Bearer super_secret_jwt_token",
        "Cookie: __Host-chavanni_session=sess123456; other=1",
        "Set-Cookie: chavanni_session=sess654321; HttpOnly",
        "Query ?passphrase=my%20secret%20pass&api_key=k_12345&access_token=tok_999",
        'JSON {"password": "top-secret-password", "recovery_key": "ABCD-EFGH-2345-6723-JKLM-NPQR-ST"}',
        "Standalone recovery key ABCD-EFGH-2345-6723-JKLM-NPQR-ST in text",
        r"Home paths /Users/alice/chavanni /home/bob/data C:\Users\carol\AppData",  # privacy-scan: allow
        "Control chars \x1b[31mred\x00null\r\ninjected",
    ]
    scrubbed = [
        scrub_diagnostic_line(line, known_pans=(known_pan,), known_prans=(known_pran,))
        for line in samples
    ]
    joined = "\n".join(scrubbed)

    for forbidden in (
        "ABCDE1234F",
        "ABCDE 1234 F",
        "ABCDE%31234F",
        "110099887766",
        "110011223344",
        "chv_secretToken12345",
        "chvs_abcdef1234567890",
        "super_secret_jwt_token",
        "sess123456",
        "sess654321",
        "my%20secret%20pass",
        "k_12345",
        "tok_999",
        "top-secret-password",
        "ABCD-EFGH-2345-6723-JKLM-NPQR-ST",
        "/Users/alice",  # privacy-scan: allow
        "/home/bob",  # privacy-scan: allow
        r"C:\Users\carol",  # privacy-scan: allow
        "\x1b",
        "\x00",
    ):
        assert forbidden not in joined, f"Sensitive value leaked: {forbidden!r}\n{joined}"

    assert "******234F" in joined
    assert "chv_***" in joined
    assert "chvs_***" in joined
    assert "[redacted]" in joined
    assert "[redacted-recovery-key]" in joined


def test_ring_handler_scrubs_multiline_exceptions() -> None:
    handler = get_diagnostics_ring_handler()
    handler.clear()
    logger = logging.getLogger("chavanni.test.diag_exc")
    logger.setLevel(logging.INFO)
    logger.addHandler(handler)
    try:
        try:
            raise ValueError("Failed for PAN ABCDE1234F with chv_tok123456789")
        except ValueError:
            logger.exception("Unhandled error for passphrase=mysecretpass")
    finally:
        logger.removeHandler(handler)

    lines = handler.snapshot()
    combined = "\n".join(lines)
    assert len(lines) >= 2
    assert "ABCDE1234F" not in combined
    assert "chv_tok123456789" not in combined
    assert "mysecretpass" not in combined
    assert "******234F" in combined


def test_tail_log_file_discards_partial_first_line_at_seek_boundary(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    log_file = tmp_path / "server.log"

    # Write > LOG_FILE_TAIL_BYTES with a secret sitting right across the seek boundary
    # so if the partial first line were kept, the cut prefix would miss "Authorization: Bearer ".
    prefix_line = "Authorization: Bearer BOUNDARY_SECRET_TOKEN_XYZ987654321\n"
    filler_line = "INFO normal log line without secrets " + ("x" * 100) + "\n"
    tail_lines_count = (LOG_FILE_TAIL_BYTES // len(filler_line)) - 1
    # Place prefix_line so that (size - LOG_FILE_TAIL_BYTES) lands in the middle of prefix_line
    padding_before = "A" * 500 + "\n"
    content = padding_before + prefix_line + (filler_line * tail_lines_count)
    # Adjust so the cut is inside prefix_line (after "Authorization: Bearer ")
    log_file.write_text(content, encoding="utf-8")
    size = log_file.stat().st_size
    if size <= LOG_FILE_TAIL_BYTES:
        extra = (LOG_FILE_TAIL_BYTES - size) + 200
        content = ("B" * extra) + "\n" + prefix_line + (filler_line * tail_lines_count)
        log_file.write_text(content, encoding="utf-8")

    lines, _total, _truncated, source, _label = read_diagnostic_logs(
        cfg, log_file=log_file, max_lines=500
    )
    assert source == "file"
    joined = "\n".join(lines)
    assert "BOUNDARY_SECRET_TOKEN_XYZ987654321" not in joined


def test_diagnostics_text_scrubs_job_errors_and_omits_sensitive_metadata(tmp_path: Path) -> None:
    cfg = _make_cfg(tmp_path)
    conn = connect_rw(cfg.db_path)
    try:
        with write_tx(conn):
            conn.execute(
                "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('ABCDE1234F', 'Primary', 1, '2026-01-01T00:00:00Z')"
            )
            conn.execute(
                """
                INSERT INTO job_runs (job_name, status, started_at, finished_at, summary, error)
                VALUES (
                    'sync-nav',
                    'failed',
                    '2026-01-01T00:00:00Z',
                    '2026-01-01T00:01:00Z',
                    '{"secret_summary_field": "SHOULD_NEVER_APPEAR"}',
                    'Error for PAN ABCDE1234F with chv_jobsecret999'
                )
                """
            )
    finally:
        conn.close()

    meta = collect_environment_metadata(cfg, launch_mode="start", data_mode="real")
    assert set(meta.keys()) == {
        "generated_at",
        "app_version",
        "schema_version",
        "db_schema_version",
        "python_version",
        "os",
        "os_release",
        "arch",
        "launch_mode",
        "data_mode",
        "in_docker",
    }

    payload = build_diagnostics_payload(cfg, launch_mode="start", data_mode="real")
    assert payload["launch_mode"] == "start"
    assert payload["log_source"] == "memory"

    report = build_diagnostics_text(cfg, launch_mode="start", data_mode="real")
    assert "SHOULD_NEVER_APPEAR" not in report
    assert "ABCDE1234F" not in report
    assert "chv_jobsecret999" not in report
    assert "******234F" in report
    assert "chv_***" in report
    assert str(cfg.data_dir) not in report


def test_scrub_diagnostic_line_handles_python_dicts_quoted_values_and_glued_chvs() -> None:
    samples = [
        "Dict {'passphrase': 'my secret phrase', 'password': 'abc 123'}",
        'Assignments passphrase="my quoted secret" password=\'single quoted\'',
        "Quoted bearer {'Authorization': 'Bearer secret_jwt_1'} and {\"authorization\": \"Bearer secret_jwt_2\"}",
        "Glued start code code_chvs_abcdef1234567890 in URL",
    ]
    joined = "\n".join(scrub_diagnostic_line(line) for line in samples)
    for forbidden in (
        "my secret phrase",
        "abc 123",
        "my quoted secret",
        "single quoted",
        "secret_jwt_1",
        "secret_jwt_2",
        "chvs_abcdef1234567890",
    ):
        assert forbidden not in joined, f"Sensitive value leaked: {forbidden!r}\n{joined}"
    assert "chvs_***" in joined


def test_redact_prans_known_prans_is_thread_safe_and_does_not_mutate_global() -> None:
    from chavanni.core.log_redaction import _KNOWN_PRANS, redact_prans, register_known_pran

    global_pran = "110022334455"
    local_pran = "220033445566"
    register_known_pran(global_pran)

    errors: list[BaseException] = []

    def _worker(i: int) -> None:
        try:
            for _ in range(100):
                if i % 2 == 0:
                    out = redact_prans(f"value {local_pran}", known_prans=(local_pran,))
                    assert local_pran not in out
                    assert "******5566" in out
                else:
                    out = redact_prans(f"value {global_pran}")
                    assert global_pran not in out
                    assert "******4455" in out
        except BaseException as exc:
            errors.append(exc)

    threads = [threading.Thread(target=_worker, args=(i,)) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=5.0)

    assert not errors
    assert global_pran in _KNOWN_PRANS
    assert local_pran not in _KNOWN_PRANS

