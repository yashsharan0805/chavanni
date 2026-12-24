"""Issue #200: a large tradebook is previewed in time that grows with its rows, with the same result.

The checks count the work done rather than seconds, so a slow machine can't fail them.
"""

from __future__ import annotations

import random
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import patch

import pytest

from chavanni.core.ingest.models import IngestionError
from chavanni.core.ingest.parsers.csv_guard import read_csv_strict
from chavanni.core.ingest.pipeline import commit_import, preview_import
from chavanni.core.ledger import engine
from tests.support.statement_import_helpers import PAN, setup

HEADING = (
    "symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,price,"
    "trade_id,order_id,order_execution_time"
)


def _tradebook(rows: int, *, first: int = 0, quoted: bool = False) -> bytes:
    """Made-up trades of 20 shares, two buys and a smaller sale at a time."""
    lines = [HEADING]
    for i in range(first, first + rows):
        share = i // 3 % 20
        day = date(2021, 1, 1) + timedelta(days=i // 10)
        side, units = ("sell", 5) if i % 3 == 2 else ("buy", 10)
        cells = [
            f"SYM{share:02d}", f"INE{share:03d}A01011", str(day), "NSE", "EQ", "EQ", side, "false",
            f"{units}.000000", f"{100 + i % 50}.500000", str(10_000_000 + i), str(20_000_000 + i),
            f"{day}T10:00:00",
        ]
        lines.append(",".join(f'"{cell}"' if quoted else cell for cell in cells))
    return ("\n".join(lines) + "\n").encode()


def _pans(conn, raw: bytes) -> dict[str, str]:
    asked = preview_import(conn, raw, "tradebook.csv").unconfirmed_accounts
    return {account.account_key: PAN for account in asked}


def _preview(conn, raw: bytes):
    """The preview, with how many statements the database ran and how often lots were replayed."""
    statements: list[str] = []
    replays: list[int] = []
    pans = _pans(conn, raw)
    real_replay = engine._replay

    def counted(*args, **kwargs):
        replays.append(1)
        return real_replay(*args, **kwargs)

    conn.set_trace_callback(statements.append)
    try:
        with patch.object(engine, "_replay", counted):
            preview = preview_import(conn, raw, "tradebook.csv", pan_confirmations=pans)
    finally:
        conn.set_trace_callback(None)
    return preview, len(statements), len(replays)


def test_new_rows_do_not_each_cost_queries_or_replays(tmp_path: Path):
    _cfg, conn = setup(tmp_path)
    small, small_queries, small_replays = _preview(conn, _tradebook(300))
    large, large_queries, large_replays = _preview(conn, _tradebook(1500))
    assert [len(p.diff_events) for p in (small, large)] == [300, 1500]
    assert {d.status for d in large.diff_events} == {"new"}
    # The trial import checks and writes each row once; nothing else asks the database per row.
    assert large_queries - small_queries <= 2 * 1200 + 120
    # One replay serves every note of the preview.
    assert small_replays <= 2
    assert large_replays == small_replays
    conn.close()


def test_overlapping_file_finds_the_rows_already_held(tmp_path: Path):
    cfg, conn = setup(tmp_path)
    raw = _tradebook(90)
    pans = _pans(conn, raw)
    held = preview_import(conn, raw, "first.csv", pan_confirmations=pans)
    commit_import(conn, cfg, held, raw, pan_confirmations=pans)

    raw = _tradebook(90, first=45)
    preview, _queries, _replays = _preview(conn, raw)
    assert [d.status for d in preview.diff_events] == ["duplicate"] * 45 + ["new"] * 45
    commit_import(conn, cfg, preview, raw, pan_confirmations=pans)
    rows = conn.execute("SELECT COUNT(*), COUNT(DISTINCT dedup_key) FROM ledger_events").fetchone()
    assert tuple(rows) == (135, 135)
    conn.close()


def test_quoted_and_plain_files_preview_the_same(tmp_path: Path):
    _cfg, conn = setup(tmp_path)
    plain = _preview(conn, _tradebook(60))[0]
    quoted = _preview(conn, _tradebook(60, quoted=True))[0]
    assert plain.diff_events == quoted.diff_events
    conn.close()


def _read(text: str):
    """The rows with their line numbers, or the refusal's words."""
    try:
        return read_csv_strict(text, ",", "CSV")
    except IngestionError as exc:
        return str(exc)


def test_plain_lines_read_like_quoted_ones():
    """A line without a quotation mark takes a short way: it must give what the long way gives."""
    rng = random.Random(200)
    for _ in range(300):
        rows = [
            [rng.choice(["", "a", " b ", "1.5", "x y", "\t"]) for _ in range(rng.randint(1, 4))]
            for _ in range(rng.randint(1, 5))
        ]
        plain = "\n".join(",".join(row) for row in rows) + "\n"
        # One quoted cell makes the reader take the long way for that line.
        quoted = "\n".join(",".join([f'"{row[0]}"', *row[1:]]) for row in rows) + "\n"
        records = read_csv_strict(plain, ",", "CSV")
        long_way = read_csv_strict(quoted, ",", "CSV")
        assert [(r.line, r.cells) for r in records] == [(r.line, r.cells) for r in long_way]


@pytest.mark.parametrize(
    "damaged",
    ['"SYM00,1,2\n', '"SYM00"x,1,2\n'],
)
def test_damaged_quote_in_a_long_plain_file_is_still_refused(damaged: str):
    text = "symbol,quantity,price\n" + "SYM00,1,2\n" * 50 + damaged + "SYM00,1,2\n" * 50
    with pytest.raises(IngestionError, match="line 52"):
        read_csv_strict(text, ",", "CSV")


def test_loose_quote_in_a_long_plain_file_keeps_its_mark():
    """A quotation mark inside a plain cell is noted, so the column's own check can refuse it."""
    text = "symbol,quantity,price\n" + "SYM00,1,2\n" * 50 + 'SYM"00,1,2\n'
    records = read_csv_strict(text, ",", "CSV")
    assert [(r.line, r.unquoted_quotes) for r in records if r.unquoted_quotes] == [(52, (0,))]
