"""Offline monthly MF portfolio disclosure bulk sync (captn3m0/india-mutual-funds-info)."""

from __future__ import annotations

import calendar
import json
import re
import sqlite3
import tempfile
from collections import Counter, defaultdict
from collections.abc import Mapping
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import BinaryIO

import httpx
import zstandard as zstd

from chavanni.core.clock import today_ist
from chavanni.core.db.connect import write_tx
from chavanni.core.ledger.disclosure_rows import classify_listed_row
from chavanni.core.ledger.models import is_etf_instrument

PORTFOLIO_DB_RELEASE_API = (
    "https://api.github.com/repos/captn3m0/india-mutual-funds-info/releases/latest"
)
MAX_DECOMPRESSED_BYTES = 4 * 1024 * 1024 * 1024  # 4 GiB cap

_STOP_WORDS = frozenset(
    {
        "direct",
        "regular",
        "plan",
        "growth",
        "option",
        "idcw",
        "dividend",
        "payout",
        "reinvestment",
        "reinvest",
        "bonus",
        "normal",
        "retail",
        "institutional",
        "monthly",
        "quarterly",
        "annual",
        "weekly",
        "daily",
        "default",
        "fund",
        "scheme",
        "mutual",
        "erstwhile",
        "formerly",
    }
)

_COMPOUND_REPLACEMENTS: tuple[tuple[str, str], ...] = (
    ("fund of funds", "fof"),
    ("fund of fund", "fof"),
    ("flexi cap", "flexicap"),
    ("large cap", "largecap"),
    ("mid cap", "midcap"),
    ("small cap", "smallcap"),
    ("multi cap", "multicap"),
    ("blue chip", "bluechip"),
    ("tax saver", "taxsaver"),
    ("nifty 50", "nifty50"),
    ("nifty next 50", "niftynext50"),
    ("midcap 150", "midcap150"),
    ("smallcap 250", "smallcap250"),
    ("icici pru", "icici prudential"),
    ("absl", "aditya birla sun life"),
    ("ppfas", "parag parikh"),
    ("kotak mahindra", "kotak"),
    ("nippon india", "nippon"),
    ("mirae asset", "mirae"),
    ("franklin templeton", "franklin"),
)

_NON_EQUITY_HINTS = (
    "debt",
    "bond",
    "ncd",
    "debenture",
    "money market",
    "cash",
    "treps",
    "repo",
    "gilt",
    "g-sec",
    "gsec",
    "sdl",
    "commercial paper",
    "certificate of deposit",
    "treasury bill",
    "t-bill",
    "mutual fund",
    "reit",
    "invit",
    "net current",
    "reverse repo",
    "fixed deposit",
)


def _normalize_month(raw_val: object) -> str | None:
    s = str(raw_val or "").strip()
    if not s:
        return None
    m_dash = re.match(r"^(\d{4})-(\d{2})(?:-\d{2})?$", s)
    if m_dash:
        yr, mo = int(m_dash.group(1)), int(m_dash.group(2))
        if 1990 <= yr <= 2100 and 1 <= mo <= 12:
            return f"{yr:04d}-{mo:02d}"
        return None
    m6 = re.match(r"^(\d{4})(\d{2})(?:\d{2})?$", s)
    if m6:
        yr, mo = int(m6.group(1)), int(m6.group(2))
        if 1990 <= yr <= 2100 and 1 <= mo <= 12:
            return f"{yr:04d}-{mo:02d}"
    return None


# Notes a fund house prints with a scheme's name that are not part of the name:
# "(erstwhile X Fund)", "(An open ended ...)", also nested, or cut off before the ")".
_BRACKETED_NOTE_RE = re.compile(r"\([^()]*\)")
_UNCLOSED_NOTE_RE = re.compile(r"\([^)]*$")
# The same description written after the name with no brackets:
# "X Fund - An open ended equity scheme investing in ...".
_DESCRIPTION_TAIL_RE = re.compile(r"\ban\s+open[\s-]*ended\b.*$")


def _scheme_words(name: str, amc: str | None = None) -> list[str]:
    """A scheme name as cleaned words in the order written, filler words kept."""
    txt = f"{amc or ''} {name}".lower()
    while True:
        without = _BRACKETED_NOTE_RE.sub(" ", txt)
        if without == txt:
            break
        txt = without
    txt = _UNCLOSED_NOTE_RE.sub(" ", txt)
    txt = _DESCRIPTION_TAIL_RE.sub(" ", txt)
    txt = txt.replace("&", " and ")
    txt = re.sub(r"[^a-z0-9]+", " ", txt)
    txt = " ".join(txt.split())
    for src, dst in _COMPOUND_REPLACEMENTS:
        txt = re.sub(rf"\b{re.escape(src)}\b", dst, txt)
    return txt.split()


def _normalize_scheme_name(name: str, amc: str | None = None) -> tuple[str, list[str]]:
    """Return (canonical_joined_name, significant_tokens) for deterministic MF name matching."""
    tokens: list[str] = []
    seen: set[str] = set()
    for tok in _scheme_words(name, amc):
        if tok in _STOP_WORDS:
            continue
        if tok not in seen:
            seen.add(tok)
            tokens.append(tok)
    return " ".join(tokens), tokens


def _candidate_scheme_ids(
    held_rows: list[sqlite3.Row],
    ext_schemes: list[sqlite3.Row],
    *,
    isin_map: dict[str, str],
    amfi_map: dict[str, str],
) -> dict[int, list[str]]:
    """External `portfolio.db` scheme_id values that may be each held DB MF instrument.

    The feed starts a new entry whenever a fund's name is printed differently ("X Bluechip
    Fund", then "X Large Cap Fund (erstwhile Bluechip Fund)", then "X Large Cap Fund"), so one
    fund is often several entries that each cover a run of months. Every entry with the matched
    cleaned name is a candidate, and `_newest_entry` takes the one that still gets disclosures.

    The cleaned name drops words that can also tell two funds apart ("Regular" is a plan in
    "X Savings Fund - Regular Plan" and part of the name in "X Regular Savings Fund"). When some
    candidates' full names open the held name word for word, only those are kept.
    """
    ext_index: list[tuple[str, str, set[str], set[str], bool, bool]] = []
    exact_norm_lookup: dict[str, list[str]] = defaultdict(list)
    ext_words: dict[str, list[str]] = {}

    for sr in ext_schemes:
        sid = str(sr["scheme_id"] or "").strip()
        sname = str(sr["name"] or "").strip()
        samc = str(sr["amc"] or "").strip()
        if not sid or not sname:
            continue
        norm_str, toks = _normalize_scheme_name(sname)
        _, amc_toks = _normalize_scheme_name(samc)
        tok_set = set(toks)
        amc_set = set(amc_toks)
        is_fof = "fof" in tok_set
        is_idx = "index" in tok_set or "nifty" in norm_str or "sensex" in norm_str
        ext_index.append((sid, norm_str, tok_set, amc_set, is_fof, is_idx))
        ext_words[sid] = _scheme_words(sname)
        if norm_str:
            exact_norm_lookup[norm_str].append(sid)

    def same_fund_entries(norm_str: str, held_name: str) -> list[str]:
        entries = exact_norm_lookup[norm_str]
        held_words = _scheme_words(held_name)
        opening = [sid for sid in entries if held_words[: len(ext_words[sid])] == ext_words[sid]]
        return opening or list(entries)

    matched: dict[int, list[str]] = {}
    for hr in held_rows:
        inst_id = int(hr["id"])
        isin = str(hr["isin"] or "").strip().upper()
        amfi = str(hr["amfi_code"] or "").strip()
        name = str(hr["name"] or "").strip()
        amc = str(hr["amc"] or "").strip()

        if isin and isin in isin_map:
            matched[inst_id] = [isin_map[isin]]
            continue
        if amfi and amfi in amfi_map:
            matched[inst_id] = [amfi_map[amfi]]
            continue

        norm_held, held_toks = _normalize_scheme_name(name)
        if not norm_held:
            continue
        if norm_held in exact_norm_lookup:
            matched[inst_id] = same_fund_entries(norm_held, name)
            continue

        held_set = set(held_toks)
        _, held_amc_toks = _normalize_scheme_name(amc)
        held_amc_set = set(held_amc_toks)
        held_is_fof = "fof" in held_set
        held_is_idx = "index" in held_set or "nifty" in norm_held or "sensex" in norm_held

        best_norm: str | None = None
        best_score = 0.0
        for _sid, ext_norm, ext_set, ext_amc_set, ext_fof, ext_idx in ext_index:
            if not ext_set:
                continue
            if held_is_fof != ext_fof or held_is_idx != ext_idx:
                continue
            inter = len(held_set & ext_set)
            if inter == 0:
                continue
            union = len(held_set | ext_set)
            jaccard = inter / union
            contain = inter / min(len(held_set), len(ext_set))
            score = 0.65 * jaccard + 0.35 * contain
            if held_amc_set and ext_amc_set and (held_amc_set & ext_amc_set):
                score += 0.05
            elif ext_amc_set and (held_set & ext_amc_set):
                score += 0.03
            if score > best_score:
                best_score = score
                best_norm = ext_norm

        if best_norm is not None and best_score >= 0.72:
            matched[inst_id] = same_fund_entries(best_norm, name)

    return matched


def _newest_entry(candidates: list[str], latest_month: Mapping[str, str]) -> str:
    """The candidate with the newest disclosure month; the first listed when they are level."""
    return max(candidates, key=lambda sid: latest_month.get(sid, ""))


def _match_held_to_scheme_id(
    held_rows: list[sqlite3.Row],
    ext_schemes: list[sqlite3.Row],
    *,
    isin_map: dict[str, str],
    amfi_map: dict[str, str],
    latest_month: Mapping[str, str] | None = None,
) -> dict[int, str]:
    """Match held DB MF instruments to external `portfolio.db` scheme_id values.

    `latest_month` is the newest readable disclosure month of each external entry. Without it
    the first entry listed for a fund is taken, which may be one that stopped years ago.
    """
    candidates = _candidate_scheme_ids(held_rows, ext_schemes, isin_map=isin_map, amfi_map=amfi_map)
    return {
        inst_id: _newest_entry(sids, latest_month or {}) for inst_id, sids in candidates.items()
    }


def _row_section(section: str | None, subsection: str | None) -> str:
    return " ".join(part.strip() for part in (section, subsection) if part and part.strip())


_HEDGED_SECTION_RE = re.compile(r"deriv|hedg|future|option", re.IGNORECASE)
# A name says it is a future or option with the plural, at its end, or before an expiry date.
# "Quadrant Future Tek Ltd" is a company.
_HEDGED_NAME_RE = re.compile(
    r"deriv|hedg|\b(?:futures|options)\b|\b(?:stock|index)\s+future\b|\b(?:future|option)\b(?=\W*$|.*\d)", re.IGNORECASE
)


def _is_hedged_row(section: str | None, subsection: str | None, name: str) -> int:
    in_section = _HEDGED_SECTION_RE.search(f"{section or ''} {subsection or ''}")
    return 1 if in_section or _HEDGED_NAME_RE.search(name) else 0


def _clean_isin(val: object) -> str:
    """The ISIN as published, or "" when the text holds no code at all ("N/A", "-", "Nil")."""
    s = str(val or "").strip().upper()
    return s if any(ch.isdigit() for ch in s) else ""


def _clean_industry(val: object) -> str | None:
    s = str(val or "").strip()
    if not s or s.lower() in ("none", "null", "na", "n/a", "-", "others", "other"):
        return None
    return s


def _backfill_direct_equity_sectors(
    conn: sqlite3.Connection,
    ext: sqlite3.Connection,
    *,
    industry_col: str,
    section_col: str | None,
    subsection_col: str | None,
) -> int:
    missing = conn.execute(
        """
        SELECT id, isin FROM instruments
        WHERE kind = 'equity' AND isin IS NOT NULL AND (sector IS NULL OR trim(sector) = '')
        """
    ).fetchall()
    if not missing:
        return 0
    isin_to_ids: dict[str, list[int]] = defaultdict(list)
    for r in missing:
        isin_to_ids[str(r["isin"]).upper()].append(int(r["id"]))

    isins = list(isin_to_ids.keys())
    ph = ",".join("?" for _ in isins)
    sec_expr = section_col or "''"
    sub_expr = subsection_col or "''"
    rows = ext.execute(
        f"""
        SELECT UPPER(isin) AS isin, {industry_col} AS ind, {sec_expr} AS sec, {sub_expr} AS sub, name
        FROM holdings
        WHERE UPPER(isin) IN ({ph}) AND {industry_col} IS NOT NULL AND trim({industry_col}) != ''
        """,
        isins,
    ).fetchall()

    counts_by_isin: dict[str, Counter[str]] = defaultdict(Counter)
    for r in rows:
        ind = _clean_industry(r["ind"])
        if ind is None:
            continue
        row_name = str(r["name"] or "")
        row_section = _row_section(r["sec"], r["sub"])
        is_hedged = _is_hedged_row(r["sec"], r["sub"], row_name)
        if not is_hedged and classify_listed_row(
            str(r["isin"] or ""), row_name, row_section, industry=ind
        ) == "share":
            counts_by_isin[str(r["isin"])][ind] += 1

    updated = 0
    with write_tx(conn):
        for isin, counter in counts_by_isin.items():
            best_sector = counter.most_common(1)[0][0]
            for iid in isin_to_ids.get(isin, []):
                conn.execute(
                    "UPDATE instruments SET sector = ? WHERE id = ? AND (sector IS NULL OR trim(sector) = '')",
                    (best_sector, iid),
                )
                updated += 1
    return updated


class _CappedWriter:
    """Binary writer wrapper that aborts decompression if output exceeds max_bytes."""

    def __init__(self, out: BinaryIO, max_bytes: int) -> None:
        self._out = out
        self._max_bytes = max_bytes
        self._written = 0

    def write(self, data: bytes | bytearray | memoryview) -> int:
        self._written += len(data)
        if self._written > self._max_bytes:
            cap_mib = self._max_bytes // (1024 * 1024)
            raise ValueError(f"Decompressed portfolio.db exceeds safety cap ({cap_mib} MiB).")
        return self._out.write(data)

    def flush(self) -> None:
        self._out.flush()


def _is_lookthrough_fund(row: sqlite3.Row) -> bool:
    """Held mutual funds and equity ETFs whose monthly portfolio can be opened up."""
    kind = str(row["kind"] or "").strip().lower()
    if kind in ("mutual_fund", "etf"):
        return True
    if kind == "equity":
        return is_etf_instrument(
            kind="equity",
            name=row["name"],
            ticker=row["ticker"],
            category=row["category"],
            sub_category=row["sub_category"],
            isin=row["isin"],
        )
    return False


def held_lookthrough_rows(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    """Held mutual funds and equity ETFs whose monthly disclosures can be opened."""
    rows = conn.execute(
        """
        SELECT DISTINCT i.id, i.isin, i.amfi_code, i.name, i.amc, i.kind,
               i.ticker, i.category, i.sub_category
        FROM instruments i
        JOIN ledger_events le ON le.instrument_id = i.id
        WHERE i.kind IN ('mutual_fund', 'etf', 'equity')
        """
    ).fetchall()
    return [r for r in rows if _is_lookthrough_fund(r)]


def active_lookthrough_rows(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    """Held funds/ETFs with open units today (sold-out funds are not needed for coverage)."""
    rows = held_lookthrough_rows(conn)
    if not rows:
        return []
    from chavanni.core.ledger.engine import load_ledger, replay_lots

    ledger = load_ledger(conn)
    rep = replay_lots(ledger)
    active_ids = {lot.instrument_id for lot in rep.open_lots if lot.remaining_units > 0}
    return [r for r in rows if int(r["id"]) in active_ids]


def _iso_datetime(raw: object) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        value = datetime.fromisoformat(raw.strip())
    except ValueError:
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def last_mf_sync_finished(conn: sqlite3.Connection) -> datetime | None:
    """When the latest successful MF disclosure sync finished (own job or sync-all part)."""
    rows = conn.execute(
        """
        SELECT job_name, finished_at, summary FROM job_runs
        WHERE job_name IN ('sync-mf-portfolios', 'sync-all') AND status = 'ok'
          AND (
              job_name = 'sync-mf-portfolios'
              OR summary LIKE '%"sync_mf_portfolios"%'
          )
        ORDER BY id DESC
        LIMIT 50
        """
    ).fetchall()
    for row in rows:
        if row["job_name"] == "sync-mf-portfolios":
            finished = _iso_datetime(row["finished_at"])
            if finished is not None:
                return finished
            continue
        try:
            summary = json.loads(row["summary"] or "{}")
        except (TypeError, ValueError):
            continue
        part = summary.get("sync_mf_portfolios") if isinstance(summary, dict) else None
        if isinstance(part, dict) and "error" not in part:
            finished = _iso_datetime(row["finished_at"])
            if finished is not None:
                return finished
    return None


def _latest_active_event_created_at(
    conn: sqlite3.Connection, scheme_ids: list[int]
) -> datetime | None:
    placeholders = ",".join("?" for _ in scheme_ids)
    row = conn.execute(
        f"""
        SELECT MAX(created_at) AS latest FROM ledger_events
        WHERE event_type != 'REVERSAL' AND instrument_id IN ({placeholders})
        """,
        tuple(scheme_ids),
    ).fetchone()
    return _iso_datetime(row["latest"] if row is not None else None)


def mf_portfolios_need_sync(
    conn: sqlite3.Connection,
    *,
    today: date,
    max_age_days: int,
    now: datetime | None = None,
) -> bool:
    """Whether any currently held fund/ETF lacks a disclosure newer than the staleness limit."""
    active = active_lookthrough_rows(conn)
    held_ids = sorted({int(r["id"]) for r in active})
    if not held_ids:
        return False
    max_age = max(1, int(max_age_days))
    placeholders = ",".join("?" for _ in held_ids)
    current_month = today.strftime("%Y-%m")
    best_month: dict[int, str] = {}
    for r in conn.execute(
        f"SELECT scheme_id, month FROM mf_portfolio_holdings WHERE scheme_id IN ({placeholders})",
        tuple(held_ids),
    ):
        scheme_id = int(r["scheme_id"])
        month = _normalize_month(r["month"])
        if not month or month > current_month:
            continue
        if month > best_month.get(scheme_id, ""):
            best_month[scheme_id] = month
    needs_sync = False
    for scheme_id in held_ids:
        month = best_month.get(scheme_id)
        if month is None:
            needs_sync = True
            break
        year, month_num = (int(part) for part in month.split("-"))
        month_end = date(year, month_num, calendar.monthrange(year, month_num)[1])
        if (today - month_end).days > max_age:
            needs_sync = True
            break
    if not needs_sync:
        return False
    # Avoid re-downloading the archive on every sync-all for a fund the feed does not cover,
    # unless a holding was added/edited or the last successful sync is a day or more old.
    last_ok = last_mf_sync_finished(conn)
    if last_ok is not None:
        now_utc = now or datetime.now(UTC)
        if now_utc.tzinfo is None:
            now_utc = now_utc.replace(tzinfo=UTC)
        if now_utc - last_ok < timedelta(hours=24):
            latest_event = _latest_active_event_created_at(conn, held_ids)
            if latest_event is None or latest_event <= last_ok:
                return False
    return True


def sync_mf_portfolios(
    conn: sqlite3.Connection,
    http: httpx.Client | None = None,
    *,
    local_zst_path: Path | None = None,
    max_decompressed_bytes: int = MAX_DECOMPRESSED_BYTES,
) -> dict[str, int]:
    """Import latest-month underlying stock holdings for held MFs from portfolio.db.zst."""
    held = held_lookthrough_rows(conn)
    if not held:
        return {"held_schemes": 0, "matched_schemes": 0, "holdings_upserted": 0, "equity_sectors_backfilled": 0}

    dctx = zstd.ZstdDecompressor()
    upserted = 0
    matched_count = 0
    backfilled = 0

    with tempfile.NamedTemporaryFile(suffix=".db") as tmp_db:
        capped_out = _CappedWriter(tmp_db, max_decompressed_bytes)
        if local_zst_path is not None:
            with (
                local_zst_path.open("rb") as src,
                dctx.stream_writer(capped_out, closefd=False) as writer,
            ):
                while True:
                    chunk = src.read(1024 * 1024)
                    if not chunk:
                        break
                    writer.write(chunk)
        else:
            own_client = http is None
            client = http or httpx.Client(timeout=120.0, follow_redirects=True)
            try:
                rel = client.get(PORTFOLIO_DB_RELEASE_API)
                rel.raise_for_status()
                assets = rel.json().get("assets", [])
                dl_url = next(
                    (a["browser_download_url"] for a in assets if a["name"].endswith(".db.zst")),
                    None,
                )
                if not dl_url:
                    raise RuntimeError("No .db.zst asset in captn3m0/india-mutual-funds-info release.")
                with (
                    client.stream("GET", dl_url) as resp,
                    dctx.stream_writer(capped_out, closefd=False) as writer,
                ):
                    resp.raise_for_status()
                    for chunk in resp.iter_bytes(chunk_size=1024 * 1024):
                        if chunk:
                            writer.write(chunk)
            finally:
                if own_client:
                    client.close()
        tmp_db.flush()

        ext = sqlite3.connect(f"file:{tmp_db.name}?mode=ro", uri=True)
        ext.row_factory = sqlite3.Row
        try:
            tables = {
                r[0]
                for r in ext.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            }
            cols = (
                {r["name"] for r in ext.execute("PRAGMA table_info(holdings)").fetchall()}
                if "holdings" in tables
                else set()
            )
            captn_cols = {"scheme_id", "isin", "name", "pct_nav"}

            if "schemes" in tables and captn_cols <= cols and ("period" in cols or "as_on" in cols):
                scheme_cols = {r["name"] for r in ext.execute("PRAGMA table_info(schemes)").fetchall()}
                isin_map: dict[str, str] = {}
                amfi_map: dict[str, str] = {}

                if "scheme_isins" in tables:
                    si_cols = {r["name"] for r in ext.execute("PRAGMA table_info(scheme_isins)").fetchall()}
                    sid_col = "scheme_id" if "scheme_id" in si_cols else ("mf_id" if "mf_id" in si_cols else None)
                    if sid_col and "isin" in si_cols:
                        for sr in ext.execute(f"SELECT {sid_col} AS sid, isin FROM scheme_isins"):
                            if sr["isin"] and sr["sid"]:
                                isin_map[str(sr["isin"]).strip().upper()] = str(sr["sid"]).strip()
                if "scheme_amfi_codes" in tables:
                    sa_cols = {r["name"] for r in ext.execute("PRAGMA table_info(scheme_amfi_codes)").fetchall()}
                    sid_col = "scheme_id" if "scheme_id" in sa_cols else ("mf_id" if "mf_id" in sa_cols else None)
                    code_col = "amfi_code" if "amfi_code" in sa_cols else ("scheme_code" if "scheme_code" in sa_cols else None)
                    if sid_col and code_col:
                        for sr in ext.execute(f"SELECT {sid_col} AS sid, {code_col} AS code FROM scheme_amfi_codes"):
                            if sr["code"] and sr["sid"]:
                                amfi_map[str(sr["code"]).strip()] = str(sr["sid"]).strip()

                sel_cols = ["scheme_id", "name", "amc" if "amc" in scheme_cols else "'' AS amc"]
                if "isin" in scheme_cols:
                    sel_cols.append("isin")
                if "amfi_code" in scheme_cols:
                    sel_cols.append("amfi_code")
                ext_schemes = ext.execute(f"SELECT {', '.join(sel_cols)} FROM schemes").fetchall()
                for sr in ext_schemes:
                    sid = str(sr["scheme_id"] or "").strip()
                    if not sid:
                        continue
                    if "isin" in scheme_cols and sr["isin"]:
                        isin_map.setdefault(str(sr["isin"]).strip().upper(), sid)
                    if "amfi_code" in scheme_cols and sr["amfi_code"]:
                        amfi_map.setdefault(str(sr["amfi_code"]).strip(), sid)

                candidates = _candidate_scheme_ids(
                    held,
                    ext_schemes,
                    isin_map=isin_map,
                    amfi_map=amfi_map,
                )
                matched_count = len(candidates)

                period_col = "period" if "period" in cols else "as_on"
                as_on_expr = "as_on" if "as_on" in cols else "NULL AS as_on"
                sec_expr = "section" if "section" in cols else "'' AS section"
                sub_expr = "subsection" if "subsection" in cols else "'' AS subsection"
                ind_col = "industry_rating" if "industry_rating" in cols else ("industry" if "industry" in cols else None)
                ind_expr = ind_col if ind_col else "NULL AS industry_rating"

                if candidates:
                    ext_sids = sorted({sid for sids in candidates.values() for sid in sids})
                    ph = ",".join("?" for _ in ext_sids)
                    # Pick the newest valid month that is not after today (a damaged 2099-12 row
                    # never wins over a real month, and an unreadable month is ignored). A month
                    # with no weights has nothing to import, so it must not hide one that has. The
                    # cast only asks "is there a weight?": NULL, blank, "N/A" and 0 are left out.
                    period_pairs = ext.execute(
                        f"SELECT scheme_id, {period_col} AS p_val, {as_on_expr} FROM holdings "
                        f"WHERE scheme_id IN ({ph}) AND CAST(pct_nav AS REAL) != 0 "
                        f"GROUP BY scheme_id, {period_col}, "
                        f"{'as_on' if 'as_on' in cols else period_col}",
                        ext_sids,
                    ).fetchall()
                    current_month = today_ist().strftime("%Y-%m")
                    best_by_ext: dict[str, tuple[str, object]] = {}
                    for pr in period_pairs:
                        month_candidate = _normalize_month(pr["p_val"]) or _normalize_month(pr["as_on"])
                        if not month_candidate or month_candidate > current_month:
                            continue
                        sid = str(pr["scheme_id"])
                        prev = best_by_ext.get(sid)
                        if prev is None or month_candidate > prev[0]:
                            best_by_ext[sid] = (month_candidate, pr["p_val"])

                    # A fund the feed lists under several entries is read from the one whose
                    # disclosures are newest: the others stopped when its name changed.
                    latest_month = {sid: best[0] for sid, best in best_by_ext.items()}
                    ext_to_insts: dict[str, list[int]] = defaultdict(list)
                    for inst_id, sids in candidates.items():
                        ext_to_insts[_newest_entry(sids, latest_month)].append(inst_id)

                    with write_tx(conn):
                        for ext_sid in ext_to_insts:
                            if ext_sid not in best_by_ext:
                                continue
                            latest_p = best_by_ext[ext_sid][1]
                            hrows = ext.execute(
                                f"""
                                SELECT isin, name, pct_nav, {period_col} AS p_val, {as_on_expr},
                                       {sec_expr}, {sub_expr}, {ind_expr} AS ind
                                FROM holdings
                                WHERE scheme_id = ? AND {period_col} = ?
                                """,
                                (ext_sid, latest_p),
                            ).fetchall()
                            parsed_batch: list[tuple[str, str, str, Decimal, str, str | None, int]] = []
                            for r in hrows:
                                h_isin = _clean_isin(r["isin"])
                                month_str = _normalize_month(r["p_val"]) or _normalize_month(r["as_on"])
                                if not month_str or month_str > current_month:
                                    continue
                                raw_weight = r["pct_nav"]
                                if raw_weight is None or str(raw_weight).strip() == "":
                                    continue
                                try:
                                    w = Decimal(str(raw_weight))
                                except InvalidOperation:
                                    continue
                                if not w.is_finite() or w == Decimal("0"):
                                    continue
                                h_name = str(r["name"] or "").strip() or (h_isin or "Unnamed holding")
                                section_text = _row_section(r["section"], r["subsection"])
                                is_hedged = _is_hedged_row(r["section"], r["subsection"], h_name)
                                parsed_batch.append(
                                    (month_str, h_isin, h_name, w, section_text, _clean_industry(r["ind"]), is_hedged)
                                )

                            # Weights given as fractions of 1. Judged on the size of every row: a
                            # short future must not make a file in percent look like fractions.
                            gross = sum((abs(row[3]) for row in parsed_batch), Decimal("0"))
                            scale = Decimal("100") if gross <= Decimal("1.5") else Decimal("1")
                            months = sorted({row[0] for row in parsed_batch})
                            for inst_id in ext_to_insts[ext_sid]:
                                # Replace this fund/month/source as one delete+insert in the
                                # surrounding transaction, only when the new file gave at least one
                                # usable row. Every row is kept as published, so the stored weights
                                # add up to the disclosed total whatever the order of the rows.
                                for month_str in months:
                                    conn.execute(
                                        "DELETE FROM mf_portfolio_holdings "
                                        "WHERE scheme_id = ? AND month = ? AND source = 'india_mf_info'",
                                        (inst_id, month_str),
                                    )
                                for month_str, h_isin, h_name, w, section_text, sector_val, is_hedged in parsed_batch:
                                    conn.execute(
                                        """
                                        INSERT INTO mf_portfolio_holdings (
                                            scheme_id, month, holding_isin, holding_name, weight,
                                            asset_type, sector, is_hedged, source
                                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'india_mf_info')
                                        """,
                                        (
                                            inst_id,
                                            month_str,
                                            h_isin,
                                            h_name,
                                            str((w * scale).quantize(Decimal("0.0001"))),
                                            section_text,
                                            sector_val,
                                            is_hedged,
                                        ),
                                    )
                                    upserted += 1

                if ind_col:
                    backfilled = _backfill_direct_equity_sectors(
                        conn,
                        ext,
                        industry_col=ind_col,
                        section_col="section" if "section" in cols else None,
                        subsection_col="subsection" if "subsection" in cols else None,
                    )
            else:
                raise RuntimeError(
                    f"Unsupported portfolio.db schema: tables={sorted(tables)}, holdings_cols={sorted(cols)}"
                )
        finally:
            ext.close()

    return {
        "held_schemes": len(held),
        "matched_schemes": matched_count,
        "holdings_upserted": upserted,
        "equity_sectors_backfilled": backfilled,
    }
