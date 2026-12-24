"""Price refresh fallbacks, cache reopening and retry behaviour."""

from __future__ import annotations

import io
import os
import sqlite3
import zipfile
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import httpx
import pytest
import zstandard as zstd

from chavanni.core import clock
from chavanni.core.clock import today_ist
from chavanni.core.config import Config
from chavanni.core.db.connect import connect_rw, write_tx
from chavanni.core.db.migrate import migrate
from chavanni.core.feeds import immediate
from chavanni.core.ledger.cache import LedgerCache


def _cfg(base: Path) -> Config:
    cfg = Config.load(data_dir=base / "data", config_dir=base / "cfg")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    return cfg


def _seed_instrument(
    conn,
    kind: str,
    *,
    isin: str | None,
    ticker: str | None = None,
    amfi_code: str | None = None,
    exchange: str = "NSE",
    name: str = "Test Instrument",
) -> tuple[int, int]:
    now = "2026-01-01T00:00:00+00:00"
    if conn.execute("SELECT 1 FROM pans WHERE pan = 'ABCDE1234F'").fetchone() is None:
        conn.execute(
            "INSERT INTO pans (pan, label, is_primary, created_at) VALUES ('ABCDE1234F', 'Me', 1, ?)",
            (now,),
        )
    acc_row = conn.execute(
        "SELECT id FROM accounts WHERE owner_pan = 'ABCDE1234F' LIMIT 1"
    ).fetchone()
    if acc_row is None:
        acc = int(
            conn.execute(
                "INSERT INTO accounts (kind, institution, external_id, owner_pan, created_at) "
                "VALUES ('demat', 'Broker', 'D1', 'ABCDE1234F', ?)",
                (now,),
            ).lastrowid
        )
    else:
        acc = int(acc_row[0])
    inst = int(
        conn.execute(
            "INSERT INTO instruments (kind, isin, ticker, amfi_code, exchange, name) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (kind, isin, ticker, amfi_code, exchange, name),
        ).lastrowid
    )
    conn.execute(
        "INSERT INTO ledger_events (event_type, account_id, instrument_id, trade_date, quantity, "
        "price, amount, fees, source_kind, dedup_key, occurrence_index, created_at) "
        "VALUES ('BUY', ?, ?, '2026-04-10', '10', '100', '1000', '0', 'manual', ?, 0, ?)",
        (acc, inst, f"k-{inst}", now),
    )
    return acc, inst


def _amfi_text(rows: list[tuple[str, str, str, str, date]]) -> str:
    lines = ["Open Ended Schemes(Equity Scheme - Flexi Cap Fund)", "Test Mutual Fund"]
    for code, isin, name, nav, day in rows:
        lines.append(f"{code};{isin};-;{name};{nav};{day.strftime('%d-%b-%Y')}")
    return "\n".join(lines)


def _historical_db_zst(rows: list[tuple[str, str, str]]) -> bytes:
    raw = sqlite3.connect(":memory:")
    raw.execute("CREATE TABLE nav (scheme_code TEXT, date TEXT, nav REAL)")
    raw.executemany("INSERT INTO nav VALUES (?, ?, ?)", rows)
    raw.commit()
    data = raw.serialize()
    raw.close()
    return zstd.ZstdCompressor().compress(bytes(data))


def _bhav_zip(today: date, rows: list[tuple[str, str, str]]) -> bytes:
    lines = ["TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,ClsPric,PrvsClsgPric"]
    for isin, symbol, price in rows:
        lines.append(
            f"{today.isoformat()},{today.isoformat()},CM,NSE,STK,1,{isin},{symbol},EQ,{price},99.00"
        )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("bhav.csv", "\n".join(lines) + "\n")
    return buf.getvalue()


def _label_db(base: Path, label: str) -> Config:
    cfg = _cfg(base)
    conn = connect_rw(cfg.db_path)
    with write_tx(conn):
        conn.execute(
            "INSERT INTO pans (pan, label, is_primary, created_at) "
            "VALUES ('ABCDE1234F', ?, 1, '2026-01-01')",
            (label,),
        )
    conn.close()
    return cfg


def _only_label(ledger) -> str:
    labels = [p.label for p in ledger.pans.values()]
    assert len(labels) == 1
    return labels[0]


@pytest.mark.parametrize("mfapi_failure", ["connect", 429, 503])
def test_mfapi_failure_clears_only_funds_covered_by_github_fallback(
    tmp_path: Path, mfapi_failure: str | int
) -> None:
    cfg = _cfg(tmp_path)
    conn = connect_rw(cfg.db_path)
    with write_tx(conn):
        _, covered = _seed_instrument(
            conn, "mutual_fund", isin="INFCOVER0001", amfi_code="111111", name="Covered Fund"
        )
        _, missing = _seed_instrument(
            conn, "mutual_fund", isin="INFMISS00002", amfi_code="222222", name="Missing Fund"
        )
    today = today_ist()
    amfi_text = _amfi_text([("999999", "INFOTHER0001", "Other Fund", "10.0000", today)])
    price_day = (today - timedelta(days=2)).isoformat()

    def make_handler(zst_bytes: bytes):
        def handler(request: httpx.Request) -> httpx.Response:
            url = str(request.url)
            if "portal.amfiindia.com" in url:
                return httpx.Response(200, text=amfi_text)
            if "api.mfapi.in" in url:
                if mfapi_failure == "connect":
                    raise httpx.ConnectError("offline", request=request)
                return httpx.Response(int(mfapi_failure))
            if "api.github.com" in url:
                return httpx.Response(
                    200,
                    json={
                        "assets": [
                            {
                                "name": "funds.db.zst",
                                "browser_download_url": "https://example.test/funds.db.zst",
                            }
                        ]
                    },
                )
            if url.endswith("funds.db.zst"):
                return httpx.Response(200, content=zst_bytes)
            return httpx.Response(404)

        return handler

    covered_zst = _historical_db_zst([("111111", price_day, "15.0")])
    with httpx.Client(transport=httpx.MockTransport(make_handler(covered_zst))) as http:
        res = immediate.refresh_missing_prices(conn, cfg, http=http)

    assert {
        r["source"] for r in conn.execute("SELECT source FROM prices WHERE instrument_id = ?", (covered,))
    } >= {"historical_mf_db"}
    hist_error = res["errors"].get("sync_historical_nav")
    assert hist_error is not None
    assert f"instruments [{missing}]" in hist_error
    assert f"instruments [{covered}]" not in hist_error
    # The covered fund is done; the uncovered one reports an error and stays eligible.
    assert immediate.instruments_needing_prices(conn) == [missing]

    # A later refresh with the uncovered scheme in the archive succeeds.
    both_zst = _historical_db_zst(
        [("111111", price_day, "15.0"), ("222222", price_day, "20.0")]
    )
    with httpx.Client(transport=httpx.MockTransport(make_handler(both_zst))) as http:
        res2 = immediate.refresh_missing_prices(conn, cfg, http=http)
    assert res2["errors"] == {}
    assert conn.execute(
        "SELECT count(*) FROM prices WHERE instrument_id = ? AND source = 'historical_mf_db'",
        (missing,),
    ).fetchone()[0] == 1
    assert immediate.instruments_needing_prices(conn) == []
    conn.close()


def test_isin_only_fund_missing_from_amfi_resolves_offline_and_fetches_history(
    tmp_path: Path,
) -> None:
    cfg = _cfg(tmp_path)
    conn = connect_rw(cfg.db_path)
    with write_tx(conn):
        _, inst = _seed_instrument(
            conn,
            "mutual_fund",
            isin="INF879O01027",
            amfi_code=None,
            name="PPFAS Flexi Cap Fund - Direct Plan - Growth",
        )
    today = today_ist()
    older = today - timedelta(days=1)
    amfi_text = _amfi_text([("999999", "INFOTHER0001", "Other Fund", "10.0000", today)])
    requested: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        requested.append(url)
        if "portal.amfiindia.com" in url:
            return httpx.Response(200, text=amfi_text)
        if "api.mfapi.in/mf/122639" in url:
            return httpx.Response(
                200,
                json={
                    "data": [
                        {"date": today.strftime("%d-%m-%Y"), "nav": "88.0"},
                        {"date": older.strftime("%d-%m-%Y"), "nav": "87.0"},
                    ]
                },
            )
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        res = immediate.refresh_missing_prices(conn, cfg, http=http)

    assert res["errors"] == {}
    assert (
        conn.execute("SELECT amfi_code FROM instruments WHERE id = ?", (inst,)).fetchone()["amfi_code"]
        == "122639"
    )
    sources = {
        r["source"] for r in conn.execute("SELECT source FROM prices WHERE instrument_id = ?", (inst,))
    }
    assert "mfapi_historical" in sources
    assert conn.execute(
        "SELECT count(*) FROM nav_2018_01_31 WHERE instrument_id = ?", (inst,)
    ).fetchone()[0] == 1
    assert any("api.mfapi.in/mf/122639" in u for u in requested)
    conn.close()


@pytest.mark.parametrize("status", [429, 500, 503])
def test_yahoo_429_and_5xx_leave_instrument_eligible_for_retry(
    tmp_path: Path, status: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Pin a weekday so the bhavcopy lookback always requests the date the mock answers.
    monkeypatch.setattr(clock, "now_utc", lambda: datetime(2026, 12, 18, 6, 0, tzinfo=UTC))
    cfg = _cfg(tmp_path)
    conn = connect_rw(cfg.db_path)
    with write_tx(conn):
        _, inst = _seed_instrument(
            conn, "equity", isin="INEYAHOO0001", ticker="RETRY", exchange="NSE"
        )
    today = today_ist()
    ymd = today.strftime("%Y%m%d")
    zipless = _bhav_zip(today, [("INEOTHER0001", "OTHER", "50.00")])
    yahoo_urls: list[str] = []

    def failing(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "nsearchives.nseindia.com" in url and ymd in url:
            return httpx.Response(200, content=zipless)
        if "finance.yahoo.com" in url:
            yahoo_urls.append(url)
            return httpx.Response(status)
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(failing)) as http:
        res = immediate.refresh_missing_prices(conn, cfg, http=http)

    assert "sync_historical_equity" in res["errors"]
    assert "Yahoo" in res["errors"]["sync_historical_equity"]
    assert len(yahoo_urls) == 2  # one attempt per exchange suffix, not an in-refresh retry loop
    assert immediate.instruments_needing_prices(conn) == [inst]

    retried_urls: list[str] = []

    def working(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "nsearchives.nseindia.com" in url and ymd in url:
            return httpx.Response(200, content=zipless)
        if "finance.yahoo.com" in url:
            retried_urls.append(url)
            if "RETRY.NS" in url:
                return httpx.Response(
                    200,
                    json={
                        "chart": {
                            "result": [
                                {
                                    "timestamp": [1767600000],
                                    "indicators": {"quote": [{"close": [101.5]}]},
                                }
                            ]
                        }
                    },
                )
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(working)) as http:
        res2 = immediate.refresh_missing_prices(conn, cfg, http=http)
    assert res2["errors"] == {}
    assert retried_urls
    assert conn.execute(
        "SELECT count(*) FROM prices WHERE instrument_id = ? AND source = 'yahoo_historical'",
        (inst,),
    ).fetchone()[0] == 1
    assert immediate.instruments_needing_prices(conn) == []
    conn.close()


def test_ledger_cache_reopens_when_database_file_is_replaced(tmp_path: Path) -> None:
    old_cfg = _label_db(tmp_path / "old", "Old Label")
    new_cfg = _label_db(tmp_path / "new", "New Label")
    cache = LedgerCache(old_cfg.db_path)
    try:
        before = cache.get()
        assert _only_label(before) == "Old Label"
        old_conn = cache._conn
        assert old_conn is not None

        os.replace(new_cfg.db_path, old_cfg.db_path)

        after = cache.get()
        assert after is not before
        assert _only_label(after) == "New Label"
        with pytest.raises(sqlite3.ProgrammingError):
            old_conn.execute("SELECT 1")
    finally:
        cache.close()


def test_ledger_cache_handles_missing_file_during_swap(tmp_path: Path) -> None:
    old_cfg = _label_db(tmp_path / "old", "Old Label")
    new_cfg = _label_db(tmp_path / "new", "New Label")
    cache = LedgerCache(old_cfg.db_path)
    try:
        before = cache.get()
        assert _only_label(before) == "Old Label"
        old_conn = cache._conn
        assert old_conn is not None
        old_path = old_cfg.db_path

        os.unlink(old_path)
        with pytest.raises(FileNotFoundError):
            cache.get()
        with pytest.raises(sqlite3.ProgrammingError):
            old_conn.execute("SELECT 1")
        assert not old_path.exists()

        os.replace(new_cfg.db_path, old_path)
        after = cache.get()
        assert after is not before
        assert _only_label(after) == "New Label"
    finally:
        cache.close()
