"""Fetch prices and history for instruments that matter but have no stored prices (#29).

One function, `instruments_needing_prices()`, answers the question: feed-backed instruments with
ledger events, usable identifiers, no daily price row yet, and not already tried successfully today
in this process. Web actions (imports, manual add, event edits, undo) schedule a single background
worker when that set is non-empty; the CLI import command runs the same refresh in the foreground
after printing the committed line. Failures are recorded/logged and never change the import's exit
status.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import threading
import time
from collections.abc import Callable
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import httpx

from chavanni.core.clock import today_ist
from chavanni.core.config import Config
from chavanni.core.db.connect import connect_rw, write_tx
from chavanni.core.feeds.amfi import sync_amfi_nav
from chavanni.core.feeds.historical_equity import sync_historical_equity_prices
from chavanni.core.feeds.historical_mf import sync_historical_mf_navs
from chavanni.core.feeds.nps import sync_nps_nav
from chavanni.core.feeds.nse_bhavcopy import sync_nse_bhavcopy
from chavanni.core.ledger.scope import instruments_that_matter
from chavanni.core.settings import get_app_settings

log = logging.getLogger(__name__)

_state_lock = threading.Lock()
_running = False
_pending = False
_paused = False
_worker_thread: threading.Thread | None = None
_exec_lock = threading.Lock()
_ca_running = False
_ca_pending = False
_ca_thread: threading.Thread | None = None
_ca_pause_event = threading.Event()
_CA_LOCK_RETRY_DELAY_SECONDS = 1.0
_CA_MAX_LOCK_RETRIES = 10

# (database key) -> (IST date, instrument ids already asked successfully that day)
_attempted_lock = threading.Lock()
_attempted: dict[str, tuple[date, set[int]]] = {}


def _has_text(value: object) -> bool:
    return value is not None and str(value).strip() != ""


def _db_key(conn: sqlite3.Connection) -> str:
    try:
        row = conn.execute("PRAGMA database_list").fetchone()
        if row is not None:
            file = row["file"] if isinstance(row, sqlite3.Row) else row[2]
            if file:
                return str(Path(str(file)).resolve())
    except Exception:
        pass
    return f"memory:{id(conn)}"


def _attempted_today(conn: sqlite3.Connection, day: date) -> set[int]:
    key = _db_key(conn)
    with _attempted_lock:
        entry = _attempted.get(key)
        if entry is None or entry[0] != day:
            return set()
        return set(entry[1])


def _record_attempted(conn: sqlite3.Connection, instrument_ids: set[int] | list[int]) -> None:
    ids = {int(i) for i in instrument_ids}
    if not ids:
        return
    day = today_ist()
    key = _db_key(conn)
    with _attempted_lock:
        entry = _attempted.get(key)
        current = set(entry[1]) if entry is not None and entry[0] == day else set()
        current.update(ids)
        _attempted[key] = (day, current)


def instruments_needing_prices(conn: sqlite3.Connection) -> list[int]:
    """Feed-backed instruments with ledger events, identifiers and no price not tried today.

    An instrument asked for today without a network error is remembered in this process until the
    next IST day, even if no price exists (for example an unlisted share). One whose fetch failed
    with an error is not remembered, so the next action retries it.
    """
    day = today_ist()
    attempted = _attempted_today(conn, day)
    feed_on = get_app_settings(conn).get("nps_nav_feed_enabled", "false") == "true"
    nps_clause = (
        "OR (i.kind = 'nps' AND trim(coalesce(i.ticker, '')) != '')"
        if feed_on
        else ""
    )
    rows = conn.execute(
        f"""
        SELECT DISTINCT le.instrument_id
        FROM ledger_events le
        JOIN instruments i ON i.id = le.instrument_id
        WHERE (
            (i.kind = 'mutual_fund' AND (
                trim(coalesce(i.isin, '')) != '' OR trim(coalesce(i.amfi_code, '')) != ''
            ))
            OR (i.kind IN ('equity', 'sgb') AND (
                trim(coalesce(i.isin, '')) != '' OR trim(coalesce(i.ticker, '')) != ''
            ))
            OR (i.kind = 'etf' AND (
                trim(coalesce(i.isin, '')) != ''
                OR trim(coalesce(i.ticker, '')) != ''
                OR trim(coalesce(i.amfi_code, '')) != ''
            ))
            {nps_clause}
        )
          AND NOT EXISTS (
              SELECT 1 FROM prices p WHERE p.instrument_id = le.instrument_id
          )
        ORDER BY le.instrument_id
        """
    ).fetchall()
    return [int(r[0]) for r in rows if int(r[0]) not in attempted]


def _error_text(exc: Exception) -> str:
    message = str(exc)
    return f"{type(exc).__name__}: {message}" if message else type(exc).__name__


def _read_rows(conn: sqlite3.Connection, ids: list[int]) -> list[sqlite3.Row]:
    if not ids:
        return []
    return conn.execute(
        f"""
        SELECT id, kind, ticker, amfi_code, isin FROM instruments
        WHERE id IN ({','.join('?' for _ in ids)})
        """,
        tuple(ids),
    ).fetchall()


def refresh_instruments(
    conn: sqlite3.Connection,
    config: Config,
    instrument_ids: list[int] | set[int] | tuple[int, ...],
    *,
    http: httpx.Client | None = None,
) -> dict[str, Any]:
    """Fetch the latest price and available history for these instruments.

    Every feed is best-effort: a network failure is returned under `errors` and never raised, so
    this is safe to run after an import or in a background thread. Tests pass a mock `http` client.
    """
    if config.sample_mode:
        return {"instruments": [], "results": {}, "errors": {}}
    ids = sorted({int(i) for i in instrument_ids})
    empty: dict[str, Any] = {"instruments": [], "results": {}, "errors": {}}
    if not ids:
        return empty
    matter = instruments_that_matter(conn).priced
    ids = [i for i in ids if i in matter]
    if not ids:
        return empty
    rows = _read_rows(conn, ids)
    fund_candidates = sorted(
        int(r["id"])
        for r in rows
        if r["kind"] in ("mutual_fund", "etf")
        and (_has_text(r["amfi_code"]) or _has_text(r["isin"]))
    )
    eq_candidates = sorted(
        int(r["id"])
        for r in rows
        if r["kind"] in ("equity", "etf", "sgb")
        and (_has_text(r["isin"]) or _has_text(r["ticker"]))
    )
    feed_on = get_app_settings(conn).get("nps_nav_feed_enabled", "false") == "true"
    nps_candidates = sorted(
        int(r["id"])
        for r in rows
        if feed_on and r["kind"] == "nps" and _has_text(r["ticker"])
    )
    asked_ids = set(fund_candidates) | set(eq_candidates) | set(nps_candidates)
    results: dict[str, Any] = {}
    errors: dict[str, str] = {}
    errored_ids: set[int] = set()

    def _record_feed_run(job_name: str, started_at: str, ok: bool, value: Any, error: str | None) -> None:
        now = datetime.now(UTC).isoformat()
        try:
            with write_tx(conn):
                if ok:
                    summary = json.dumps(value if isinstance(value, dict) else {})
                    conn.execute(
                        "INSERT INTO job_runs (job_name, status, started_at, finished_at, summary) "
                        "VALUES (?, 'ok', ?, ?, ?)",
                        (job_name, started_at, now, summary),
                    )
                else:
                    conn.execute(
                        "INSERT INTO job_runs (job_name, status, started_at, finished_at, error, summary) "
                        "VALUES (?, 'failed', ?, ?, ?, '{}')",
                        (job_name, started_at, now, error or "Sync failed"),
                    )
        except Exception:
            log.warning("Could not record feed run for %s", job_name, exc_info=True)

    def _run(key: str, fn: Any) -> tuple[bool, Any]:
        try:
            value = fn()
            results[key] = value
            return True, value
        except Exception as exc:
            errors[key] = _error_text(exc)
            return False, None

    if fund_candidates:
        nav_started = datetime.now(UTC).isoformat()
        ok_nav, nav_val = _run("sync_nav", lambda: sync_amfi_nav(conn, http=http))
        _record_feed_run("sync-nav", nav_started, ok_nav, nav_val, errors.get("sync_nav"))
        if not ok_nav:
            errored_ids.update(fund_candidates)
        # AMFI may fill in an AMFI code from the ISIN; pass every fund candidate so a scheme
        # absent from today's NAVAll.txt still gets the offline casparser-isin lookup and history.
        ok_hist, hist_res = _run(
            "sync_historical_nav",
            lambda: sync_historical_mf_navs(conn, http=http, instrument_ids=fund_candidates),
        )
        if not ok_hist:
            errored_ids.update(fund_candidates)
        else:
            hist_errored = {
                int(i) for i in (hist_res or {}).get("errored_instruments", [])
            }
            if hist_errored:
                errors["sync_historical_nav"] = (
                    f"Network error fetching history for instruments {sorted(hist_errored)}"
                )
                errored_ids.update(hist_errored)

    if eq_candidates:
        bhav_started = datetime.now(UTC).isoformat()
        ok_bhav, bhav_val = _run(
            "sync_bhavcopy",
            lambda: sync_nse_bhavcopy(conn, http=http, gap_fill_days=0),
        )
        _record_feed_run("sync-bhavcopy", bhav_started, ok_bhav, bhav_val, errors.get("sync_bhavcopy"))
        if not ok_bhav:
            errored_ids.update(eq_candidates)
        # Bhavcopy matches by ISIN and can fill in the ticker; ask for history for those now having one.
        after_bhav = _read_rows(conn, eq_candidates)
        eq_hist_ids = sorted(
            int(r["id"])
            for r in after_bhav
            if r["kind"] in ("equity", "etf", "sgb") and _has_text(r["ticker"])
        )
        if eq_hist_ids:
            ok_hist, hist_res = _run(
                "sync_historical_equity",
                lambda: sync_historical_equity_prices(conn, http=http, instrument_ids=eq_hist_ids),
            )
            if not ok_hist:
                errored_ids.update(eq_hist_ids)
            else:
                hist_errored = {
                    int(i) for i in (hist_res or {}).get("errored_instruments", [])
                }
                if hist_errored:
                    errors["sync_historical_equity"] = (
                        f"Yahoo Finance gave no price history for {len(hist_errored)} of "
                        f"{len(eq_hist_ids)} shares it was asked about"
                    )
                    errored_ids.update(hist_errored)

    if nps_candidates:
        ok_nps, _ = _run("sync_nps_nav", lambda: sync_nps_nav(conn, http=http))
        if not ok_nps:
            errored_ids.update(nps_candidates)

    _record_attempted(conn, asked_ids - errored_ids)
    return {"instruments": ids, "results": results, "errors": errors}


def refresh_missing_prices(
    conn: sqlite3.Connection,
    config: Config,
    *,
    http: httpx.Client | None = None,
) -> dict[str, Any]:
    """Fetch prices/history for every instrument that has events but no stored price."""
    with _exec_lock:
        ids = instruments_needing_prices(conn)
        if not ids:
            return {"instruments": [], "results": {}, "errors": {}}
        return refresh_instruments(conn, config, ids, http=http)


def _has_work(config: Config) -> bool:
    conn: sqlite3.Connection | None = None
    try:
        config.ensure_dirs()
        conn = connect_rw(config.db_path)
        return bool(instruments_needing_prices(conn))
    except Exception:
        log.warning("Could not check for instruments needing prices", exc_info=True)
        return False
    finally:
        if conn is not None:
            conn.close()


def clear_attempted_cache() -> None:
    """Clear the per-day attempted instrument cache (used after an in-app restore)."""
    with _attempted_lock:
        _attempted.clear()


def is_running() -> bool:
    """Return True if a background immediate price or corporate-action refresh worker is active."""
    with _state_lock:
        price_active = _running or (_worker_thread is not None and _worker_thread.is_alive())
        ca_active = _ca_running or (_ca_thread is not None and _ca_thread.is_alive())
        return price_active or ca_active


def pause_and_wait(timeout: float = 5.0) -> bool:
    """Close admission to new background refreshes and wait for any active workers to exit."""
    global _paused, _pending, _ca_pending
    with _state_lock:
        _paused = True
        _pending = False
        _ca_pending = False
        _ca_pause_event.set()
        threads = [t for t in (_worker_thread, _ca_thread) if t is not None and t.is_alive()]
    if not threads:
        return True
    deadline = time.monotonic() + max(0.0, timeout)
    for thread in threads:
        remaining = max(0.0, deadline - time.monotonic())
        thread.join(timeout=remaining)
    return all(not t.is_alive() for t in threads)


def resume() -> None:
    """Re-open admission to background immediate price refreshes."""
    global _paused
    with _state_lock:
        _paused = False
        _ca_pause_event.clear()


def _worker_loop(config: Config) -> None:
    global _running, _pending, _worker_thread
    from chavanni.core.data_mode import read_active_mode

    while True:
        conn: sqlite3.Connection | None = None
        try:
            with _state_lock:
                if _paused:
                    _running = False
                    _pending = False
                    _worker_thread = None
                    return
            if config.sample_mode or read_active_mode(config) == "sample":
                # A switch to sample data stops network work; the next real action can ask again.
                result = {"instruments": [], "results": {}, "errors": {}}
            else:
                config.ensure_dirs()
                conn = connect_rw(config.db_path)
                result = refresh_missing_prices(conn, config)
            if result["errors"]:
                log.warning("Immediate price refresh had errors: %s", result["errors"])
        except Exception:
            # Never let a background price fetch affect the already-committed action or the process.
            log.warning("Immediate price refresh failed", exc_info=True)
        finally:
            if conn is not None:
                conn.close()
        with _state_lock:
            if not _pending or _paused:
                _running = False
                _pending = False
                _worker_thread = None
                return
            _pending = False


def schedule_price_refresh(config: Config) -> threading.Thread | None:
    """Start one background refresh if something is left to ask for; queue one more run if busy."""
    global _running, _pending, _worker_thread
    if config.sample_mode:
        return None
    with _state_lock:
        if _paused:
            return None
        if _running:
            if _has_work(config):
                _pending = True
            return _worker_thread
    if not _has_work(config):
        return None
    with _state_lock:
        if _paused:
            return None
        if _running:
            if _has_work(config):
                _pending = True
            return _worker_thread
        _running = True
        _pending = False
        thread = threading.Thread(
            target=_worker_loop,
            args=(config,),
            name="chavanni-price-refresh",
            daemon=True,
        )
        _worker_thread = thread
    thread.start()
    return thread


def import_has_ca_eligible_instruments(conn: sqlite3.Connection, import_file_id: int) -> bool:
    """Return True if the given import committed equity or ETF events or snapshots."""
    row = conn.execute(
        """
        SELECT 1
        FROM ledger_events le
        JOIN instruments i ON i.id = le.instrument_id
        WHERE le.import_file_id = ?
          AND i.kind IN ('equity', 'etf')
          AND le.event_type != 'REVERSAL'
        LIMIT 1
        """,
        (import_file_id,),
    ).fetchone()
    if row is not None:
        return True
    row = conn.execute(
        """
        SELECT 1
        FROM statement_snapshots ss
        JOIN instruments i ON i.id = ss.instrument_id
        WHERE ss.import_file_id = ?
          AND i.kind IN ('equity', 'etf')
        LIMIT 1
        """,
        (import_file_id,),
    ).fetchone()
    return row is not None


def _corporate_action_catchup_job(conn: sqlite3.Connection) -> str | None:
    """Choose the corporate-action catch-up job allowed by current settings and local feed data."""
    settings = get_app_settings(conn)
    if settings.get("sched_sync_corporate_actions_enabled", "true") == "true":
        return "sync-corporate-actions"
    if settings.get("builtin_ca_proposer_enabled", "true") == "true":
        has_feed = conn.execute("SELECT 1 FROM corporate_action_feed LIMIT 1").fetchone() is not None
        if has_feed:
            return "propose-corporate-actions"
    return None


def _ca_catchup_worker_loop(
    config: Config,
    runner: Callable[[Config, str], object] | None = None,
) -> None:
    global _ca_running, _ca_pending, _ca_thread
    from chavanni.core.data_mode import read_active_mode
    from chavanni.core.jobs import run_job

    exec_job = runner or run_job
    lock_retries = 0
    while True:
        conn: sqlite3.Connection | None = None
        job_name: str | None = None
        try:
            with _state_lock:
                if _paused:
                    _ca_running = False
                    _ca_pending = False
                    _ca_thread = None
                    return
            if config.sample_mode or read_active_mode(config) == "sample":
                job_name = None
            else:
                config.ensure_dirs()
                conn = connect_rw(config.db_path)
                job_name = _corporate_action_catchup_job(conn)
        except Exception:
            log.warning("Could not determine corporate-action catch-up job", exc_info=True)
        finally:
            if conn is not None:
                conn.close()

        retrying_lock = False
        if job_name is not None:
            try:
                exec_job(config, job_name)
                lock_retries = 0
            except RuntimeError as exc:
                if "already running" in str(exc).lower():
                    if lock_retries < _CA_MAX_LOCK_RETRIES:
                        lock_retries += 1
                        retrying_lock = True
                        log.info(
                            "Corporate-action catch-up hit busy lock (%s); retrying (%d/%d).",
                            job_name,
                            lock_retries,
                            _CA_MAX_LOCK_RETRIES,
                        )
                    else:
                        log.warning(
                            "Corporate-action catch-up (%s) gave up after %d lock retries: %s",
                            job_name,
                            _CA_MAX_LOCK_RETRIES,
                            exc,
                        )
                        lock_retries = 0
                else:
                    lock_retries = 0
                    log.warning("Corporate-action catch-up (%s) failed: %s", job_name, exc)
            except Exception:
                lock_retries = 0
                log.warning("Corporate-action catch-up (%s) failed", job_name, exc_info=True)

        if retrying_lock:
            if _ca_pause_event.wait(timeout=_CA_LOCK_RETRY_DELAY_SECONDS):
                with _state_lock:
                    _ca_running = False
                    _ca_pending = False
                    _ca_thread = None
                    return
            with _state_lock:
                if _paused:
                    _ca_running = False
                    _ca_pending = False
                    _ca_thread = None
                    return
                _ca_pending = False
            continue

        with _state_lock:
            if not _ca_pending or _paused:
                _ca_running = False
                _ca_pending = False
                _ca_thread = None
                return
            _ca_pending = False


def schedule_corporate_action_catchup(
    config: Config,
    conn: sqlite3.Connection,
    *,
    import_file_id: int | None = None,
    runner: Callable[[Config, str], object] | None = None,
) -> threading.Thread | None:
    """Schedule a non-blocking corporate-action catch-up after an equity/ETF import.

    Concurrent calls coalesce into a single follow-up pass using `_ca_pending` and existing
    `run_job` flock locking. Never blocks the HTTP commit response.
    """
    global _ca_running, _ca_pending, _ca_thread
    from chavanni.core.data_mode import read_active_mode

    if config.sample_mode or read_active_mode(config) == "sample":
        return None
    if import_file_id is not None and not import_has_ca_eligible_instruments(conn, import_file_id):
        return None
    if _corporate_action_catchup_job(conn) is None:
        return None
    with _state_lock:
        if _paused:
            return None
        if _ca_running:
            _ca_pending = True
            return _ca_thread
        _ca_running = True
        _ca_pending = False
        thread = threading.Thread(
            target=_ca_catchup_worker_loop,
            args=(config, runner),
            name="chavanni-ca-catchup",
            daemon=True,
        )
        _ca_thread = thread
    try:
        thread.start()
    except Exception:
        with _state_lock:
            _ca_running = False
            _ca_pending = False
            if _ca_thread is thread:
                _ca_thread = None
        raise
    return thread
