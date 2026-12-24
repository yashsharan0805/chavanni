"""One parser interface: detect with a reason and confidence, parse, and shared account matching."""

from __future__ import annotations

from pathlib import Path

import pytest

from chavanni.core.ingest import parsers as parser_registry
from chavanni.core.ingest.models import IngestionError, ParsedStatement
from chavanni.core.ingest.parsers import interface as parser_interface
from chavanni.core.ingest.pipeline import preview_import

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"


@pytest.mark.parametrize(
    ("filename", "expected"),
    [
        ("cdsl_dpc9_multicolumn.dpc9", "cdsl_dpc9"),
        ("cdsl_udiff_sot_soh.csv", "cdsl_csv"),
        ("cdsl_udiff_iso_sot.csv", "cdsl_csv"),
        ("cdsl_udiff_iso_soh.csv", "cdsl_csv"),
        ("chavanni_universal.csv", "chavanni_csv"),
        ("zerodha_tradebook_sample.csv", "zerodha"),
        ("zerodha_tradebook_overlapping.csv", "zerodha"),
    ],
)
def test_every_fixture_detects_the_same_parser_with_a_reason_and_confidence(
    filename: str, expected: str
) -> None:
    detection = parser_registry.detect((FIXTURES / filename).read_bytes(), filename, None)
    assert detection.parser == expected
    assert detection.reason
    assert 0.0 < detection.confidence <= 1.0


def test_odd_files_keep_their_parser_choice_and_errors() -> None:
    detect = parser_registry.detect
    assert detect(b"%PDF-1.4", "statement.pdf", None).parser == "cas_pdf"
    assert detect(b"%PDF-1.4", "actually-a-csv.csv", None).parser == "cas_pdf"
    assert detect(b"PK\x03\x04", "book.xlsx", None).parser == "zerodha"
    assert detect(b"01~123", "book.csv", None).parser == "cdsl_dpc9"
    assert detect(b"not a pdf", "book.xls", None).parser == "zerodha"
    assert detect(b"a,b\n1,2\n", "book.csv", None).parser == "chavanni_csv"
    assert detect(b"a,b\n1,2\n", "book.txt", None).parser == "chavanni_csv"
    assert detect(b"%PDF-1.4", "x.dat", "cas_cams").parser == "cas_pdf"
    assert detect(b"%PDF-1.4", "x.dat", "cas_mfcentral").parser == "cas_pdf"
    assert detect(b"x", "x.csv", "cdsl_csv").parser == "cdsl_csv"
    with pytest.raises(IngestionError, match=r"Unsupported source_kind 'nope'\."):
        detect(b"x", "x.csv", "nope")
    with pytest.raises(IngestionError, match="Unrecognized file format for 'x.dat'"):
        detect(b"x", "x.dat", None)


def test_empty_size_and_exported_csv_messages_are_unchanged(tmp_path, monkeypatch) -> None:
    from chavanni.core.config import Config
    from chavanni.core.db.connect import connect_rw
    from chavanni.core.db.migrate import migrate
    from chavanni.core.ingest.pipeline import preview as preview_module

    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "cfg")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    conn = connect_rw(cfg.db_path)
    try:
        with pytest.raises(IngestionError, match="Uploaded file is empty."):
            preview_import(conn, b"", "empty.csv")
        with pytest.raises(IngestionError, match="This file is a copy for spreadsheets"):
            preview_import(conn, b"format_version,trade_date\n1,2026-01-01\n", "ledger.csv")
        with pytest.raises(IngestionError, match="Legacy .xls format is not supported directly"):
            preview_import(conn, b"not a zip", "book.xls")
        monkeypatch.setattr(preview_module, "MAX_UPLOAD_BYTES", 4)
        with pytest.raises(IngestionError, match="File exceeds 0 MB upload cap."):
            preview_import(conn, b"12345", "big.csv")
    finally:
        conn.close()


def test_a_tiny_new_parser_only_needs_detect_and_parse_and_one_registration(
    monkeypatch,
) -> None:
    def detect(data: bytes, filename: str, source_kind: str | None = None):
        if source_kind is not None:
            return (
                parser_interface.Detection("tiny", f"source_kind is '{source_kind}'", 1.0)
                if source_kind == "tiny"
                else None
            )
        if data.startswith(b"TINY!"):
            return parser_interface.Detection("tiny", "file starts with TINY!", 0.99)
        return None

    def parse(data, filename=None, password=None, source_kind=None) -> ParsedStatement:
        return ParsedStatement(
            source_kind="tiny",
            parser_version="tiny-v1",
            accounts=[],
            instruments={},
            events=[],
            snapshots=[],
            warnings=[f"parsed {filename or ''}".strip()],
        )

    tiny = parser_interface.Parser("tiny", detect, parse)
    # One registration line, in the one parser list.
    parser_interface.PARSERS.append(tiny)
    try:
        from chavanni.core.ingest.pipeline.preview import detect_and_parse

        parsed = detect_and_parse(b"TINY!payload", "made-up.bin")
        assert parsed.source_kind == "tiny"
        assert parsed.parser_version == "tiny-v1"
        assert parsed.warnings == ["parsed made-up.bin"]
        assert detect_and_parse(b"anything", "x.bin", source_kind="tiny").source_kind == "tiny"
        assert parser_registry.detect(b"TINY!payload", "made-up.bin", None).reason == (
            "file starts with TINY!"
        )
    finally:
        parser_interface.PARSERS.remove(tiny)
    assert all(p.name != "tiny" for p in parser_registry.PARSERS)
