"""Bulk historical MF NAV and 31-Jan-2018 FMV sync (mfapi.in + captn3m0/historical-mf-data + casparser-isin)."""

from __future__ import annotations

import io
import sqlite3
import tempfile
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path

import httpx
import zstandard as zstd
from casparser_isin import MFISINDb

from chavanni.core.clock import today_ist
from chavanni.core.db.connect import write_tx
from chavanni.core.feeds.lookups import per_holding_lookups_enabled
from chavanni.core.ledger.isin_history import isin_map
from chavanni.core.ledger.scope import instruments_that_matter

HISTORICAL_MF_RELEASE_API = (
    "https://api.github.com/repos/captn3m0/historical-mf-data/releases/latest"
)
MFAPI_SCHEME_URL = "https://api.mfapi.in/mf/{scheme_code}"
MAX_DECOMPRESSED_BYTES = 4 * 1024 * 1024 * 1024  # 4 GiB cap
MAX_LOOKBACK_YEARS = 15


def seed_2018_fmvs_offline(
    conn: sqlite3.Connection,
    *,
    instrument_ids: set[int] | list[int] | tuple[int, ...] | None = None,
) -> int:
    """Seed 31-Jan-2018 grandfathering NAVs for held MFs from offline casparser-isin DB."""
    matter = instruments_that_matter(conn).priced
    allowed = {int(i) for i in instrument_ids} if instrument_ids is not None else None
    aliases: dict[int, list[str]] = defaultdict(list)
    for code, row in isin_map(conn).items():
        if row["kind"] == "mutual_fund":
            aliases[int(row["id"])].append(code)
    mf_rows = [
        r
        for r in conn.execute(
            "SELECT id, isin FROM instruments "
            "WHERE kind = 'mutual_fund' AND isin IS NOT NULL"
        )
        if int(r["id"]) in matter and (allowed is None or int(r["id"]) in allowed)
    ]
    if not mf_rows:
        return 0
    updated = 0
    with MFISINDb() as isin_db, write_tx(conn):
        for r in mf_rows:
            nav = None
            for code in dict.fromkeys([*(aliases.get(int(r["id"]), [])), str(r["isin"]).upper()]):
                nav = isin_db.nav_lookup(code)
                if nav is not None:
                    break
            if nav is not None and nav > Decimal("0"):
                conn.execute(
                    """
                    INSERT INTO nav_2018_01_31 (instrument_id, fmv, source)
                    VALUES (?, ?, 'casparser_isin')
                    ON CONFLICT(instrument_id, source) DO NOTHING
                    """,
                    (r["id"], str(nav)),
                )
                updated += 1
    return updated


def _extract_amfi_code(info: object) -> str | None:
    if isinstance(info, (list, tuple)):
        for item in info:
            code = _extract_amfi_code(item)
            if code:
                return code
        return None
    if isinstance(info, dict):
        val = info.get("amfi_code") or info.get("scheme_code")
        return str(val).strip() if val else None
    if isinstance(info, sqlite3.Row):
        keys = set(info.keys())
        for k in ("amfi_code", "scheme_code"):
            if k in keys and info[k]:
                return str(info[k]).strip()
        return None
    if info is not None:
        val = getattr(info, "amfi_code", None) or getattr(info, "scheme_code", None)
        return str(val).strip() if val else None
    return None


def _sync_from_mfapi(
    conn: sqlite3.Connection,
    client: httpx.Client,
    amfi_to_id: dict[str, int],
    cutoff_by_id: dict[int, str],
    existing_amfi_dates: set[tuple[int, str]],
) -> tuple[int, dict[str, int], list[int]]:
    upserted = 0
    remaining: dict[str, int] = {}
    errored_ids: list[int] = []

    for code, inst_id in amfi_to_id.items():
        scheme_cutoff = cutoff_by_id.get(inst_id, "")
        try:
            resp = client.get(MFAPI_SCHEME_URL.format(scheme_code=code))
            if resp.status_code != 200:
                remaining[code] = inst_id
                if resp.status_code == 429 or 500 <= resp.status_code < 600:
                    errored_ids.append(inst_id)
                continue
            raw_data = resp.json().get("data")
            if not isinstance(raw_data, list) or not raw_data:
                remaining[code] = inst_id
                continue
            batch: list[tuple[int, str, str]] = []
            for entry in raw_data:
                if not isinstance(entry, dict):
                    continue
                d_raw = str(entry.get("date") or "").strip()
                nav_raw = str(entry.get("nav") or "").strip()
                if not d_raw or not nav_raw:
                    continue
                try:
                    d_iso = datetime.strptime(d_raw, "%d-%m-%Y").date().isoformat()
                    nav_val = Decimal(nav_raw)
                except (ValueError, InvalidOperation):
                    continue
                if scheme_cutoff and d_iso < scheme_cutoff:
                    continue
                if not nav_val.is_finite() or nav_val <= Decimal("0"):
                    continue
                if (inst_id, d_iso) in existing_amfi_dates:
                    continue
                batch.append((inst_id, d_iso, str(nav_val)))
            if not batch:
                remaining[code] = inst_id
                continue
            with write_tx(conn):
                conn.executemany(
                    """
                    INSERT INTO prices (instrument_id, as_of, source, price, currency)
                    VALUES (?, ?, 'mfapi_historical', ?, 'INR')
                    ON CONFLICT(instrument_id, as_of, source) DO NOTHING
                    """,
                    batch,
                )
            upserted += len(batch)
        except Exception:
            remaining[code] = inst_id
            errored_ids.append(inst_id)

    return upserted, remaining, errored_ids


def sync_historical_mf_navs(
    conn: sqlite3.Connection,
    http: httpx.Client | None = None,
    *,
    local_zst_path: Path | None = None,
    lookback_years: int = 5,
    instrument_ids: set[int] | list[int] | tuple[int, ...] | None = None,
    max_decompressed_bytes: int = MAX_DECOMPRESSED_BYTES,
) -> dict[str, int]:
    """Import historical NAVs for held MF schemes via mfapi.in + funds.db.zst + offline 2018 FMVs.

    mfapi.in is asked about one scheme code at a time, so it learns what is held. With the
    `per_holding_lookups_enabled` setting off it is skipped and every scheme comes from the bulk
    captn3m0/historical-mf-data archive, which is the same download for everyone.
    """
    fmv_seeded = seed_2018_fmvs_offline(conn, instrument_ids=instrument_ids)

    matter = instruments_that_matter(conn).priced
    allowed = {int(i) for i in instrument_ids} if instrument_ids is not None else None
    held = [
        r
        for r in conn.execute(
            """
            SELECT i.id, i.isin, i.amfi_code, MIN(le.trade_date) AS first_trade
            FROM instruments i
            JOIN ledger_events le ON le.instrument_id = i.id
            WHERE i.kind IN ('mutual_fund', 'etf')
            GROUP BY i.id, i.isin, i.amfi_code
            """
        )
        if int(r["id"]) in matter and (allowed is None or int(r["id"]) in allowed)
    ]
    if not held:
        return {"fmv_2018_seeded": fmv_seeded, "held_schemes": 0, "prices_upserted": 0}

    amfi_to_id = {str(r["amfi_code"]): int(r["id"]) for r in held if r["amfi_code"]}
    isin_to_id: dict[str, int] = {}
    aliases = isin_map(conn)
    for r in held:
        for code, row in aliases.items():
            if int(row["id"]) == int(r["id"]):
                isin_to_id[code] = int(r["id"])

    today = today_ist()
    default_cutoff = today - timedelta(days=365 * lookback_years)
    max_cutoff = today - timedelta(days=365 * MAX_LOOKBACK_YEARS)
    cutoff_by_id: dict[int, str] = {}
    for r in held:
        iid = int(r["id"])
        cand = default_cutoff
        if r["first_trade"]:
            try:
                ft = date.fromisoformat(str(r["first_trade"])[:10]) - timedelta(days=7)
                if ft < cand:
                    cand = max(ft, max_cutoff)
            except ValueError:
                pass
        cutoff_by_id[iid] = cand.isoformat()

    missing_amfi = [
        (int(r["id"]), str(r["isin"]))
        for r in held
        if not r["amfi_code"] and r["isin"]
    ]
    if missing_amfi:
        resolved_updates: list[tuple[str, int]] = []
        try:
            with MFISINDb() as isin_db:
                for iid, isin_val in missing_amfi:
                    try:
                        info = isin_db.direct_isin_lookup(isin_val)
                    except Exception:
                        info = None
                    code = _extract_amfi_code(info)
                    if code:
                        amfi_to_id[code] = iid
                        resolved_updates.append((code, iid))
        except Exception:
            pass
        if resolved_updates:
            with write_tx(conn):
                for code, iid in resolved_updates:
                    conn.execute(
                        "UPDATE instruments SET amfi_code = COALESCE(amfi_code, ?) WHERE id = ?",
                        (code, iid),
                    )

    existing_amfi_dates = {
        (int(r["instrument_id"]), str(r["as_of"]))
        for r in conn.execute("SELECT instrument_id, as_of FROM prices WHERE source = 'amfi_nav'").fetchall()
    }

    prices_upserted = 0
    remaining_amfi = dict(amfi_to_id)
    errored_instruments: set[int] = set()
    covered_by_fallback: set[int] = set()

    own_client = http is None and local_zst_path is None
    client = http or (httpx.Client(timeout=60.0, follow_redirects=True) if local_zst_path is None else None)

    try:
        if (
            local_zst_path is None
            and client is not None
            and remaining_amfi
            and per_holding_lookups_enabled(conn)
        ):
            mfapi_count, remaining_amfi, mfapi_errored = _sync_from_mfapi(
                conn, client, remaining_amfi, cutoff_by_id, existing_amfi_dates
            )
            prices_upserted += mfapi_count
            errored_instruments.update(mfapi_errored)

        if local_zst_path is not None or (remaining_amfi and client is not None):
            if local_zst_path is not None:
                zst_bytes = local_zst_path.read_bytes()
            else:
                assert client is not None
                rel = client.get(HISTORICAL_MF_RELEASE_API)
                rel.raise_for_status()
                assets = rel.json().get("assets", [])
                dl_url = next(
                    (a["browser_download_url"] for a in assets if a["name"].endswith(".db.zst")),
                    None,
                )
                if not dl_url:
                    raise RuntimeError("No .db.zst asset found in captn3m0/historical-mf-data release.")
                resp = client.get(dl_url)
                resp.raise_for_status()
                zst_bytes = resp.content

            min_cutoff = min(cutoff_by_id.values()) if cutoff_by_id else default_cutoff.isoformat()
            dctx = zstd.ZstdDecompressor()
            with tempfile.NamedTemporaryFile(suffix=".db") as tmp_db:
                with dctx.stream_reader(io.BytesIO(zst_bytes)) as reader:
                    total = 0
                    while True:
                        chunk = reader.read(1024 * 1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > max_decompressed_bytes:
                            raise ValueError("Decompressed historical-mf-data exceeds safety cap.")
                        tmp_db.write(chunk)
                tmp_db.flush()

                ext = sqlite3.connect(f"file:{tmp_db.name}?mode=ro", uri=True)
                ext.row_factory = sqlite3.Row
                try:
                    tables = {
                        r[0]
                        for r in ext.execute(
                            "SELECT name FROM sqlite_master WHERE type='table'"
                        ).fetchall()
                    }
                    nav_table = "funds" if "funds" in tables else ("nav" if "nav" in tables else None)
                    if nav_table is None:
                        raise RuntimeError(
                            f"Unsupported historical-mf-data schema: tables={sorted(tables)}"
                        )
                    nav_cols = {
                        r["name"] for r in ext.execute(f"PRAGMA table_info({nav_table})").fetchall()
                    }
                    if not ({"scheme_code", "date", "nav"} <= nav_cols):
                        raise RuntimeError(
                            f"Unsupported {nav_table} columns: {sorted(nav_cols)}"
                        )
                    target_map = remaining_amfi if local_zst_path is None else amfi_to_id
                    if target_map:
                        codes = list(target_map.keys())
                        placeholders = ",".join("?" for _ in codes)
                        rows = ext.execute(
                            f"""
                            SELECT scheme_code, date, nav FROM {nav_table}
                            WHERE scheme_code IN ({placeholders}) AND date >= ?
                            """,
                            (*codes, min_cutoff),
                        ).fetchall()
                        with write_tx(conn):
                            for row in rows:
                                inst_id = target_map.get(str(row["scheme_code"]))
                                if inst_id is None:
                                    continue
                                raw_date = str(row["date"] or "").strip()
                                if not raw_date:
                                    continue
                                try:
                                    d_str = date.fromisoformat(raw_date[:10]).isoformat()
                                    nav_val = Decimal(str(row["nav"]))
                                except (ValueError, InvalidOperation):
                                    continue
                                if d_str < cutoff_by_id.get(inst_id, min_cutoff):
                                    continue
                                if not nav_val.is_finite() or nav_val <= Decimal("0"):
                                    continue
                                covered_by_fallback.add(inst_id)
                                if (inst_id, d_str) in existing_amfi_dates:
                                    continue
                                conn.execute(
                                    """
                                    INSERT INTO prices (instrument_id, as_of, source, price, currency)
                                    VALUES (?, ?, 'historical_mf_db', ?, 'INR')
                                    ON CONFLICT(instrument_id, as_of, source) DO NOTHING
                                    """,
                                    (inst_id, d_str, str(nav_val)),
                                )
                                prices_upserted += 1
                finally:
                    ext.close()
    finally:
        if own_client and client is not None:
            client.close()

    errored_instruments.difference_update(covered_by_fallback)
    return {
        "fmv_2018_seeded": fmv_seeded,
        "held_schemes": len(isin_to_id) or len(amfi_to_id),
        "prices_upserted": prices_upserted,
        "errored_instruments": sorted(errored_instruments),
    }
