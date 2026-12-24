"""CDSL Easi DPC9 tilde-delimited and UDiFF Transaction-cum-Holding CSV parser."""

from __future__ import annotations

import csv
import io
import re
from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from chavanni.core.clock import today_ist
from chavanni.core.ingest.accounts import (
    PAN_RE,
    account_key,
    normalize_demat_account,
)
from chavanni.core.ingest.models import (
    ParsedAccount,
    ParsedEvent,
    ParsedInstrument,
    ParsedSnapshot,
    ParsedStatement,
    compute_dedup_key,
)
from chavanni.core.ingest.parsers.interface import Detection, Parser
from chavanni.core.ledger.disclosure_rows import isin_security_kind
from chavanni.core.ledger.quality import is_bonus_credit, normalize_demat_id
from chavanni.core.ledger.settlement import classify_narration

PARSER_VERSION = "cdsl-dpc9-v2"
ISO_UDIFF_PARSER_VERSION = "cdsl-udiff-iso-v1"

ISIN_RE = re.compile(r"^IN[A-Z0-9]{10}$")
BOID_RE = re.compile(r"^\d{16}$")
DEMAT_NUMBER_RE = re.compile(r"^(?:\d{16}|IN\d{14})$")
DPID_RE = re.compile(r"^\d{8}$")
DPC9_ID_RE = re.compile(r"^(?:[A-Za-z]{1,5}[-_]?)?\d[\w./-]*$")
PERIOD_RANGE_RE = re.compile(
    r"(\d{2}[-/]\d{2}[-/]\d{4}|\d{4}-\d{2}-\d{2})\s+to\s+(\d{2}[-/]\d{2}[-/]\d{4}|\d{4}-\d{2}-\d{2})",
    re.I,
)


def transfer_quality(ev_type: str, detail: dict[str, Any]) -> dict[str, bool]:
    """Flags for a depository credit (see core/ledger/quality.py).

    A credit says units arrived, not what they cost or when they were bought; any price column is
    not the holder's cost. A bonus credit really costs nothing and is dated by the allotment.
    """
    if ev_type != "TRANSFER_IN":
        return {}
    if not detail.get("narration_unclear") and is_bonus_credit(detail):
        return {"cost_known": True, "acquired_known": True}
    return {"cost_known": False, "acquired_known": False}

def _is_bo_token(value: str) -> bool:
    """A full demat number: 16 digits (CDSL), or IN and 14 digits (NSDL).

    Nothing looser: share names ("3M INDIA LIMITED"), addresses and phone numbers also have digits.
    """
    return bool(DEMAT_NUMBER_RE.match(normalize_demat_id(value)))


def _ends_open(text: str) -> bool:
    """Whether the last line has no line end, so its last field may have lost characters."""
    return not text.endswith(("\n", "\r"))


def _parse_cdsl_date(val: str) -> date | None:
    s = val.strip()
    if not s:
        return None
    if re.match(r"^\d{4}-", s) and not re.match(r"^\d{4}-\d{2}-\d{2}", s):
        return None  # cut off: "2026-10-3" may have been the 31st
    for fmt in ("%d%m%Y", "%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%d-%b-%Y"):
        try:
            return datetime.strptime(s[:11].strip(), fmt).date()
        except ValueError:
            continue
    try:
        return date.fromisoformat(s[:10])
    except ValueError:
        return None


def _dec(val: object) -> Decimal | None:
    s = str(val if val is not None else "").replace(",", "").strip()
    if not s:
        return None
    try:
        dec = Decimal(s)
    except InvalidOperation:
        return None
    return dec if dec.is_finite() else None


_BOND_NAME_RE = re.compile(
    r"\b(?:bond|bonds|debenture|debentures|ncd|ncds|tax\s*-?\s*free|g\s*-?\s*sec|treasury|sdl|t\s*-?\s*bill)\b",
    re.IGNORECASE,
)


def _infer_kind(isin: str, name: str) -> tuple[str, str | None]:
    from chavanni.core.ledger.fmv_2018 import listed_fmv_for_isin

    up = name.upper()
    if isin.startswith("IN0020") or "SGB" in up or "SOVEREIGN GOLD" in up:
        return "sgb", "NSE"
    if "ETF" in up or "BEES" in up:
        return "etf", "NSE"
    if isin.startswith("INF"):
        return "mutual_fund", "AMFI"
    # The ISIN says what the security is; a name with a bond word in it doesn't make a share a bond.
    if isin_security_kind(isin) in ("share", "trust") or listed_fmv_for_isin(isin) is not None:
        return "equity", "NSE"
    if _BOND_NAME_RE.search(name or ""):
        return "custom", None
    return "equity", "NSE"


def _ensure_instrument(
    instruments: dict[str, ParsedInstrument], isin: str, name: str
) -> None:
    if isin in instruments:
        return
    kind, exch = _infer_kind(isin, name)
    instruments[isin] = ParsedInstrument(
        instrument_key=isin,
        kind=kind,
        isin=isin,
        amfi_code=None,
        ticker=None,
        exchange=exch,
        name=name or isin,
    )


def _is_class_text(text: str) -> bool:
    """Whether text carries a depository class word (market, off-market, bonus, ...)."""
    value = text.strip()
    if not value:
        return False
    return classify_narration({"narration": value}) != "unknown" or is_bonus_credit(
        {"narration": value}
    )


def _remark_from(candidates: list[str], name: str) -> tuple[str, bool]:
    """Pick the remark from texts other than the name.

    A class wording decides it when the layout is not clear; if other free text remains and no
    class wording is there, the row is flagged unclear so the group asks instead of settling.
    """
    extras: list[str] = []
    for cand in candidates:
        text = cand.strip()
        if not text or text == name:
            continue
        if DPC9_ID_RE.match(text):
            continue
        if ISIN_RE.match(text.upper()) or PAN_RE.match(text.upper()):
            continue
        if BOID_RE.match(text) or DPID_RE.match(text):
            continue
        extras.append(text)
    extras = list(dict.fromkeys(extras))
    if not extras:
        return "", False
    classed = [t for t in extras if _is_class_text(t)]
    if classed:
        return " ".join(classed), False
    return " ".join(extras), True


def _dpc9_detail(
    drcr: str, name: str, narration: str, *, unclear: bool = False
) -> tuple[str, dict[str, Any]]:
    desc = narration or f"CDSL DPC9 {drcr} {name}"
    detail: dict[str, Any] = {"cdsl_depository_txn": True}
    if narration:
        detail["description"] = narration
        detail["narration"] = narration
    if unclear:
        detail["narration_unclear"] = True
    return desc, detail


def _parse_dpc9_hybrid_fields(
    parts: list[str], current_name: str | None
) -> tuple[str, str, str, date, Decimal, Decimal, str, str, bool] | None:
    """Parse a multi-column DPC9 04 row that carries the ISIN in the row.

    The name is the text column after the ISIN; every other free-text column is a remark (chosen
    by position, never by length). Remarks after the numeric columns are preferred when present.
    """
    if len(parts) < 9:
        return None
    isin_idx = next((i for i, p in enumerate(parts) if ISIN_RE.match(p.upper())), None)
    if isin_idx is None:
        return None
    isin = parts[isin_idx].upper()

    primary_drcr = ""
    fallback_drcr = ""
    t_date: date | None = None
    nums: list[tuple[int, Decimal]] = []
    text_fields: list[tuple[int, str]] = []

    for i, raw in enumerate(parts):
        if i == 0 or i == isin_idx:
            continue
        tok = raw.strip()
        if not tok:
            continue
        up = tok.upper()
        if up in ("CR", "DR", "CREDIT", "DEBIT", "BUY", "SELL"):
            if not primary_drcr:
                primary_drcr = up
            continue
        if up in ("C", "D", "IN", "OUT"):
            if not fallback_drcr:
                fallback_drcr = up
            continue
        parsed_d = _parse_cdsl_date(tok)
        if parsed_d is not None and not tok.isdigit():
            if t_date is None:
                t_date = parsed_d
            continue
        if len(tok) == 8 and tok.isdigit() and parsed_d is not None and 1990 <= parsed_d.year <= 2100:
            if t_date is None:
                t_date = parsed_d
            continue
        if BOID_RE.match(tok) or PAN_RE.match(up) or DPID_RE.match(tok):
            continue
        dec_val = _dec(tok)
        if dec_val is not None:
            nums.append((i, abs(dec_val)))
            continue
        text_fields.append((i, tok))

    drcr = primary_drcr or fallback_drcr
    if not drcr or not nums or t_date is None:
        return None
    # Skip leading numeric settlement/sequence integer when multiple numbers appear after ISIN/DRCR
    # unless the first number itself has a decimal point or there are <= 2 numbers.
    first_num_idx = nums[0][0]
    if len(nums) >= 3 and "." not in parts[first_num_idx]:
        nums = nums[1:]
    qty = nums[0][1]
    # A row that ends in its quantity was cut off: the number may have lost digits.
    if qty <= Decimal("0") or nums[0][0] == len(parts) - 1:
        return None
    price = nums[1][1] if len(nums) >= 2 else Decimal("0")

    # The name column is the first free-text field after the ISIN (position, not length).
    after_isin = [(i, t) for i, t in text_fields if i > isin_idx]
    name = current_name or isin
    name_idx: int | None = None
    if after_isin:
        name_idx, name = after_isin[0]
    name_ts = [(i, t) for i, t in text_fields if i != name_idx]
    # Keep non-ID values only; IDs before the ISIN are transaction/settlement numbers.
    remark_pool = [t for i, t in name_ts if i > isin_idx or not DPC9_ID_RE.match(t)]
    classed = [t for t in remark_pool if _is_class_text(t)]
    if classed:
        narration = " ".join(dict.fromkeys(classed))
        unclear = False
    else:
        narration = " ".join(dict.fromkeys(remark_pool))
        unclear = bool(remark_pool)
    ev_type = "TRANSFER_IN" if drcr in ("CR", "IN", "C", "BUY", "CREDIT") else "TRANSFER_OUT"
    return isin, name, ev_type, t_date, qty, price, drcr, narration, unclear


def _parse_dpc9_positional_fields(
    parts: list[str], isin: str | None, name: str | None
) -> tuple[str, str, str, date, Decimal, Decimal, str, str, bool] | None:
    """Parse the documented DPC9 line 04: date, particulars, C/D, qty, balance, ids..."""
    if not isin or len(parts) < 6:
        return None
    t_date = _parse_cdsl_date(parts[1])
    if t_date is None or not (1990 <= t_date.year <= 2100):
        return None
    narration = parts[2].strip()
    drcr = parts[3].strip().upper()
    qty = _dec(parts[4])
    balance = _dec(parts[5])
    if qty is None or qty <= Decimal("0") or balance is None:
        return None
    if drcr not in ("CR", "DR", "CREDIT", "DEBIT", "C", "D", "IN", "OUT", "BUY", "SELL"):
        return None
    ev_type = "TRANSFER_IN" if drcr in ("CR", "IN", "C", "BUY", "CREDIT") else "TRANSFER_OUT"
    return isin, name or isin, ev_type, t_date, abs(qty), Decimal("0"), drcr, narration, False


def parse_cdsl_dpc9(data: bytes) -> ParsedStatement:
    """Parse CDSL Easi DPC9 line-typed (~-separated) statement text."""
    text = data.decode("utf-8-sig", errors="replace")
    cur_bo_id = normalize_demat_account("CDSL-DEMAT")
    cur_stmt_date = today_ist()
    cur_isin: str | None = None
    cur_name: str | None = None
    cur_share_bad = False
    pan_by_bo: dict[str, str] = {}
    stmt_date_by_bo: dict[str, date] = {}
    cov_start_by_bo: dict[str, date] = {}
    bo_order: list[str] = []

    def _register_bo(boid: str) -> None:
        if boid not in bo_order:
            bo_order.append(boid)

    instruments: dict[str, ParsedInstrument] = {}
    raw_snapshots: list[tuple[str, str, date, Decimal, Decimal | None]] = []
    raw_events: list[tuple[str, str, str, date, Decimal, Decimal, str, dict[str, Any]]] = []
    warnings: list[str] = []

    lines = text.splitlines()
    for line_no, raw_line in enumerate(lines, start=1):
        line = raw_line.strip()
        value_open = line_no == len(lines) and _ends_open(text)
        if not line:
            continue
        parts = [p.strip() for p in line.split("~")]
        rec = parts[0]

        if rec == "01" and len(parts) >= 2:
            cur_isin = None
            cur_name = None
            cur_share_bad = False
            row_pan: str | None = None
            row_date: date | None = None
            if len(parts) <= 5 and len(parts) >= 3:
                if parts[1] and _is_bo_token(parts[1]):
                    cur_bo_id = normalize_demat_account(parts[1])
                if parts[2]:
                    cand_pan = parts[2].upper()
                    if PAN_RE.match(cand_pan):
                        row_pan = cand_pan
                if len(parts) >= 4 and parts[3]:
                    row_date = _parse_cdsl_date(parts[3])
            else:
                for p in parts[1:]:
                    up = p.upper()
                    if BOID_RE.match(p) or _is_bo_token(p):
                        cur_bo_id = normalize_demat_account(p)
                    elif PAN_RE.match(up):
                        row_pan = up
                    else:
                        d = _parse_cdsl_date(p)
                        if d and 1990 <= d.year <= 2100:
                            row_date = d
            _register_bo(cur_bo_id)
            if row_pan:
                pan_by_bo[cur_bo_id] = row_pan
            if row_date:
                cur_stmt_date = row_date
                stmt_date_by_bo[cur_bo_id] = row_date
        elif rec in ("02", "03"):
            for p in parts[1:]:
                up = p.upper()
                if BOID_RE.match(p) or _is_bo_token(p):
                    cur_bo_id = normalize_demat_account(p)
                elif PAN_RE.match(up):
                    pan_by_bo[cur_bo_id] = up
            if rec == "02":
                cur_isin = None
                cur_name = None
                cur_share_bad = False
                isin_idx = next(
                    (i for i, p in enumerate(parts) if ISIN_RE.match(p.upper())), None
                )
                if isin_idx is not None:
                    cur_isin = parts[isin_idx].upper()
                    next_name = (
                        parts[isin_idx + 1].strip()
                        if isin_idx + 1 < len(parts) and parts[isin_idx + 1].strip()
                        else ""
                    )
                    cur_name = next_name if next_name and not ISIN_RE.match(next_name.upper()) else cur_isin
                    _ensure_instrument(instruments, cur_isin, cur_name)
                elif not any(
                    BOID_RE.match(p) or PAN_RE.match(p.upper()) for p in parts[1:]
                ):
                    cur_share_bad = True
            _register_bo(cur_bo_id)
        elif rec == "04":
            if len(parts) < 4:
                warnings.append(f"Line {line_no}: skipped incomplete DPC9 04 transaction row.")
                continue
            if len(parts) <= 7 and ISIN_RE.match(parts[1].upper()):
                _register_bo(cur_bo_id)
                isin = parts[1].upper()
                name = parts[2] or isin
                units = _dec(parts[3])
                if units is None or len(parts) < 5:
                    warnings.append(f"Line {line_no}: skipped DPC9 holding row with invalid units.")
                    continue
                val = _dec(parts[4]) if parts[4] and not (value_open and len(parts) == 5) else None
                snap_d = (
                    (_parse_cdsl_date(parts[5]) if len(parts) >= 6 and parts[5] else None)
                    or cur_stmt_date
                )
                _ensure_instrument(instruments, isin, name)
                raw_snapshots.append((cur_bo_id, isin, snap_d, abs(units), abs(val) if val is not None else None))
            else:
                _register_bo(cur_bo_id)
                has_isin = any(ISIN_RE.match(p.upper()) for p in parts)
                parsed_txn = None
                if has_isin:
                    parsed_txn = _parse_dpc9_hybrid_fields(parts, cur_name)
                elif cur_isin and not cur_share_bad:
                    parsed_txn = _parse_dpc9_positional_fields(parts, cur_isin, cur_name)
                if parsed_txn is not None:
                    isin, name, ev_type, t_date, qty, price, drcr, narration, unclear = parsed_txn
                    _ensure_instrument(instruments, isin, name)
                    prev_cs = cov_start_by_bo.get(cur_bo_id)
                    if prev_cs is None or t_date < prev_cs:
                        cov_start_by_bo[cur_bo_id] = t_date
                    desc, detail = _dpc9_detail(drcr, name, narration, unclear=unclear)
                    raw_events.append(
                        (
                            cur_bo_id,
                            isin,
                            ev_type,
                            t_date,
                            qty,
                            price,
                            desc,
                            detail,
                        )
                    )
                elif has_isin:
                    warnings.append(f"Line {line_no}: skipped unparseable DPC9 04 transaction row.")
                elif cur_share_bad or cur_isin is None:
                    warnings.append(
                        f"Line {line_no}: skipped DPC9 04 transaction row: its share line (02) can't be read."
                    )
                else:
                    warnings.append(f"Line {line_no}: skipped unparseable DPC9 04 transaction row.")
        elif rec == "05" and len(parts) >= 6:
            _register_bo(cur_bo_id)
            if ISIN_RE.match(parts[1].upper()) and parts[3].upper() in (
                "CR",
                "DR",
                "IN",
                "OUT",
                "C",
                "D",
                "BUY",
                "SELL",
            ):
                isin = parts[1].upper()
                name = parts[2] or isin
                drcr = parts[3].upper()
                t_date = _parse_cdsl_date(parts[4])
                qty_dec = _dec(parts[5])
                if t_date is None or qty_dec is None or qty_dec == Decimal("0") or len(parts) < 7:
                    warnings.append(f"Line {line_no}: skipped malformed DPC9 05 transaction row.")
                    continue
                qty = abs(qty_dec)
                price = abs(_dec(parts[6]) or Decimal("0")) if len(parts) >= 7 and parts[6] else Decimal("0")
                ev_type = "TRANSFER_IN" if drcr in ("CR", "IN", "C", "BUY") else "TRANSFER_OUT"
                _ensure_instrument(instruments, isin, name)
                prev_cs = cov_start_by_bo.get(cur_bo_id)
                if prev_cs is None or t_date < prev_cs:
                    cov_start_by_bo[cur_bo_id] = t_date
                extra_texts = [
                    p.strip()
                    for p in parts[7:]
                    if p.strip() and _dec(p) is None
                ]
                narration, unclear = _remark_from(extra_texts, name)
                desc, detail = _dpc9_detail(drcr, name, narration, unclear=unclear)
                raw_events.append(
                    (
                        cur_bo_id,
                        isin,
                        ev_type,
                        t_date,
                        qty,
                        price,
                        desc,
                        detail,
                    )
                )
            else:
                has_isin = any(ISIN_RE.match(p.upper()) for p in parts)
                parsed_txn = (
                    _parse_dpc9_hybrid_fields(parts, cur_name) if has_isin else None
                )
                if parsed_txn is not None:
                    isin, name, ev_type, t_date, qty, price, drcr, narration, unclear = parsed_txn
                    _ensure_instrument(instruments, isin, name)
                    prev_cs = cov_start_by_bo.get(cur_bo_id)
                    if prev_cs is None or t_date < prev_cs:
                        cov_start_by_bo[cur_bo_id] = t_date
                    desc, detail = _dpc9_detail(drcr, name, narration, unclear=unclear)
                    raw_events.append(
                        (
                            cur_bo_id,
                            isin,
                            ev_type,
                            t_date,
                            qty,
                            price,
                            desc,
                            detail,
                        )
                    )
                elif has_isin:
                    warnings.append(f"Line {line_no}: skipped unparseable DPC9 05 transaction row.")
        elif rec == "07" and len(parts) >= 4:
            row_bo = cur_bo_id
            for p in parts[1:]:
                if BOID_RE.match(p) or _is_bo_token(p):
                    row_bo = normalize_demat_account(p)
                    break
            _register_bo(row_bo)
            isin_idx = next((i for i, p in enumerate(parts) if ISIN_RE.match(p.upper())), None)
            if isin_idx is not None:
                isin = parts[isin_idx].upper()
                nums: list[tuple[int, Decimal]] = []
                texts: list[str] = []
                snap_d = stmt_date_by_bo.get(row_bo, cur_stmt_date)
                for i, p in enumerate(parts):
                    if i == 0 or i == isin_idx or not p:
                        continue
                    if BOID_RE.match(p) or PAN_RE.match(p.upper()) or DPID_RE.match(p):
                        continue
                    d = _parse_cdsl_date(p)
                    if d and (not p.isdigit() or (len(p) == 8 and 1990 <= d.year <= 2100)):
                        snap_d = d
                        continue
                    dv = _dec(p)
                    if dv is not None:
                        nums.append((i, abs(dv)))
                    else:
                        texts.append(p)
                last = len(parts) - 1
                if not nums or nums[0][0] == last:
                    warnings.append(f"Line {line_no}: skipped incomplete DPC9 07 holding row.")
                else:
                    units = nums[0][1]
                    val = None
                    if len(nums) >= 2 and not (value_open and nums[1][0] == last):
                        val = nums[1][1]
                    name = max(texts, key=len) if texts else isin
                    _ensure_instrument(instruments, isin, name)
                    raw_snapshots.append((row_bo, isin, snap_d, units, val))

    if not bo_order:
        bo_order.append(cur_bo_id)

    seen_occ_by_acc: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    events: list[ParsedEvent] = []
    for bo_id, isin, ev_type, t_date, qty, price, desc, detail in raw_events:
        if qty <= Decimal("0"):
            continue
        detail = {**detail, **transfer_quality(ev_type, detail)}
        acc_key = account_key("demat", "CDSL", bo_id)
        amt = (qty * price).quantize(Decimal("0.01"))
        dkey = compute_dedup_key(
            event_type=ev_type,
            instrument_key=isin,
            trade_date=t_date,
            quantity=qty,
            amount=amt,
        )
        occ = seen_occ_by_acc[acc_key][dkey]
        seen_occ_by_acc[acc_key][dkey] += 1
        events.append(
            ParsedEvent(
                account_key=acc_key,
                instrument_key=isin,
                event_type=ev_type,
                trade_date=t_date,
                settle_date=None,
                quantity=qty,
                price=price,
                amount=amt,
                dedup_key=dkey,
                occurrence_index=occ,
                detail=detail,
                description=desc,
            )
        )

    snap_agg: dict[tuple[str, str, date], list[Decimal | None]] = {}
    for bo_id, isin, snap_d, units, val in raw_snapshots:
        key_s = (bo_id, isin, snap_d)
        if key_s not in snap_agg:
            snap_agg[key_s] = [units, val]
        else:
            slot = snap_agg[key_s]
            slot[0] = (slot[0] or Decimal("0")) + units
            slot[1] = ((slot[1] or Decimal("0")) + val) if val is not None else None
    snapshots = [
        ParsedSnapshot(
            account_key=account_key("demat", "CDSL", bo_id),
            instrument_key=isin,
            as_of=snap_d,
            reported_units=units,
            reported_value=val,
        )
        for (bo_id, isin, snap_d), (units, val) in sorted(
            snap_agg.items(), key=lambda item: (item[0][0], item[0][1], item[0][2])
        )
        if units is not None
    ]

    accounts = [
        ParsedAccount(
            account_key=account_key("demat", "CDSL", bo_id),
            kind="demat",
            institution="CDSL",
            external_id=bo_id,
            detected_pan=pan_by_bo.get(bo_id),
            coverage_start=cov_start_by_bo.get(bo_id),
            coverage_end=stmt_date_by_bo.get(bo_id, cur_stmt_date),
        )
        for bo_id in bo_order
    ]
    return ParsedStatement(
        source_kind="cdsl_dpc9",
        parser_version=PARSER_VERSION,
        accounts=accounts,
        instruments=instruments,
        events=events,
        snapshots=snapshots,
        warnings=warnings,
    )


_QUANTITY_COLUMNS = (
    "quantity",
    "total holding quantity",
    "holding quantity",
    "current balance",
    "free quantity",
    "locked quantity",
    "pledged quantity",
    "earmarked quantity",
)


_ISO_UDIFF_DATE_RE = re.compile(
    r"^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$"
)


def _parse_iso_udiff_date(val: str) -> date | None:
    """Strictly parse ISO-8601 date or datetime from UDiFF ISO-tag CSVs."""
    s = val.strip()
    if not s:
        return None
    m = _ISO_UDIFF_DATE_RE.match(s)
    if not m:
        return None
    try:
        if m.group(2):
            return datetime.fromisoformat(s).date()
        return date.fromisoformat(m.group(1))
    except ValueError:
        return None


_ISO_EXCLUDED_ACCT_TYPES = frozenset({"PSB", "PLGB", "PLEEB", "ERMK", "PDV", "PDC", "PRC"})
_ISO_UNSUPPORTED_ACCT_TYPES = frozenset({"PB", "SFK"})
# Booking narration codes that represent actual ownership movements (used for LB/blank AcctTp
# and for deriving settlement-safe narrations).
_ISO_MARKET_BOOKING_CODES: dict[str, str] = {
    "ONCR": "ON-CR",
    "ONDR": "ON-DR",
    "EPDR": "EP-DR",
}
_ISO_OFF_MARKET_BOOKING_CODES: dict[str, str] = {
    "OFCR": "OF-CR",
    "OFDR": "OF-DR",
    "IDTCR": "Inter depository transfer CR",
    "IDTDR": "Inter depository transfer DR",
    "IDTXFR": "Inter depository transfer",
    "DST": "Off market destat",
    "DMTCB": "Off market demat credit",
    "DMTCC": "Off market demat credit",
    "DMTCL": "Off market demat credit (lock-in)",
    "IPO": "IPO allotment",
    "BON": "Bonus corporate action",
    "BONUS": "Bonus corporate action",
}
# Expected transfer direction for directional booking codes.
_ISO_CODE_EXPECTED_DIR: dict[str, str] = {
    "ONCR": "TRANSFER_IN",
    "OFCR": "TRANSFER_IN",
    "IDTCR": "TRANSFER_IN",
    "DST": "TRANSFER_IN",
    "DMTCB": "TRANSFER_IN",
    "DMTCC": "TRANSFER_IN",
    "DMTCL": "TRANSFER_IN",
    "IPO": "TRANSFER_IN",
    "BON": "TRANSFER_IN",
    "BONUS": "TRANSFER_IN",
    "ONDR": "TRANSFER_OUT",
    "EPDR": "TRANSFER_OUT",
    "OFDR": "TRANSFER_OUT",
    "IDTDR": "TRANSFER_OUT",
}
# Internal balance-reclassification / encumbrance codes that never represent ownership changes,
# even when posted against CB or LB.
_ISO_INTERNAL_BOOKING_CODES = frozenset({"LIR", "PLGS", "DRPSB", "PLGC", "PLGA", "ERMK"})
_ISO_SOT_CRITICAL_COLS = frozenset(
    {
        "src",
        "bnfclownrid",
        "isin",
        "execdt",
        "cdtdbtind",
        "possbookd",
        "accttp",
        "bookgnrrtncd",
        "sctiessttlmtxid",
        "cntrbnfclownrid",
        "txnid",
        "ordrref",
        "rmks",
        "rjctnrsncd",
        "stmtfrmdt",
        "stmttodt",
        "txndesc",
    }
)
_ISO_SOH_CRITICAL_COLS = frozenset(
    {
        "src",
        "bnfclownrid",
        "isin",
        "rcrdtp",
        "curbal",
        "stmtdt",
    }
)


def _detect_csv_section(norm_cells: list[str]) -> str | None:
    cell_set = set(norm_cells)
    if "isin" not in cell_set:
        return None
    if {"bnfclownrid", "execdt", "cdtdbtind", "possbookd"}.issubset(cell_set):
        return "sot_iso"
    if {"bnfclownrid", "curbal", "stmtdt"}.issubset(cell_set):
        return "soh_iso"
    if (
        "debit/credit" in cell_set
        or "dr/cr" in cell_set
        or "txn date" in cell_set
        or "transaction date" in cell_set
    ):
        return "sot"
    if (
        "total holding quantity" in cell_set
        or "free quantity" in cell_set
        or "current balance" in cell_set
        or "holding quantity" in cell_set
    ):
        return "soh"
    return None


def _iso_sot_narration(
    bookg_cd: str, txn_desc: str, rmks: str, ev_type: str
) -> tuple[str, str, bool]:
    """Return `(display_desc, settlement_narration, unclear)` for a CDSL ISO-tag SOT row."""
    code = bookg_cd.strip().upper()
    desc_clean = txn_desc.strip()
    rmks_clean = rmks.strip()
    display = desc_clean or rmks_clean

    expected_dir = _ISO_CODE_EXPECTED_DIR.get(code)
    if expected_dir is not None and expected_dir != ev_type:
        return display or code, display or code, True

    if code in _ISO_MARKET_BOOKING_CODES:
        norm = _ISO_MARKET_BOOKING_CODES[code]
        if desc_clean:
            desc_cls = classify_narration({"narration": desc_clean})
            if desc_cls == "off_market" or is_bonus_credit({"narration": desc_clean}):
                return desc_clean, desc_clean, True
        narr = f"{norm}: {desc_clean}" if desc_clean else norm
        return display or norm, narr, False
    if code in _ISO_OFF_MARKET_BOOKING_CODES:
        norm = _ISO_OFF_MARKET_BOOKING_CODES[code]
        if desc_clean:
            desc_cls = classify_narration({"narration": desc_clean})
            if desc_cls == "market":
                return desc_clean, desc_clean, True
        narr = f"{norm}: {desc_clean}" if desc_clean else norm
        return display or norm, narr, False

    if desc_clean:
        cls = classify_narration({"narration": desc_clean})
        if cls != "unknown" or is_bonus_credit({"narration": desc_clean}):
            return desc_clean, desc_clean, False
        return desc_clean, desc_clean, True
    # Arbitrary remarks alone must never authorize automatic settlement or bonus zero-cost.
    if rmks_clean:
        return rmks_clean, "", True
    return "", "", True


def parse_cdsl_csv(data: bytes) -> ParsedStatement:
    """Parse CDSL Easi/Easiest UDiFF Transaction-cum-Holding CSV (SOT + SOH sections)."""
    text = data.decode("utf-8-sig", errors="replace")
    rows = list(csv.reader(io.StringIO(text)))
    open_row = len(rows) if _ends_open(text) else None
    open_number = open_row is not None and not text.endswith('"')

    cur_bo_id = normalize_demat_account("CDSL-DEMAT")
    pan_by_bo: dict[str, str] = {}
    holder_by_bo: dict[str, str] = {}
    cov_start_by_bo: dict[str, date] = {}
    cov_end_by_bo: dict[str, date] = {}
    bo_order: list[str] = []

    def _register_bo(boid: str) -> None:
        if boid not in bo_order:
            bo_order.append(boid)

    instruments: dict[str, ParsedInstrument] = {}
    raw_events: list[tuple[str, str, str, date, Decimal, str, dict[str, Any], str | None]] = []
    raw_snapshots: list[tuple[str, str, date | None, Decimal, Decimal | None]] = []
    # ISO SOH tracks (record_type, qty) per (bo, isin, stmt_date) so Summary ('S') and Breakup ('B')
    # rows never double-count.
    iso_soh_rows: dict[tuple[str, str, date], list[tuple[str, Decimal]]] = defaultdict(list)
    iso_soh_tainted_breakups: set[tuple[str, str, date]] = set()
    warnings: list[str] = []
    iso_mode_seen = False
    iso_skipped_internal = 0
    iso_skipped_rejected = 0

    section: str | None = None
    headers: list[str] = []

    for line_no, row in enumerate(rows, start=1):
        cells = [c.strip() for c in row]
        if not any(cells):
            if section not in ("sot_iso", "soh_iso"):
                section = None
                headers = []
            continue

        norm_cells = [c.lower() for c in cells]

        # Allow seamless transition between SOT and SOH tables even without a blank row
        new_sec = _detect_csv_section(norm_cells)
        if new_sec is not None:
            section = new_sec
            headers = norm_cells
            if new_sec in ("sot_iso", "soh_iso"):
                iso_mode_seen = True
            continue

        if section is None:
            first = norm_cells[0] if norm_cells else ""
            if first in ("bo id", "boid", "demat account") and len(cells) >= 2 and cells[1]:
                cur_bo_id = normalize_demat_account(cells[1])
                _register_bo(cur_bo_id)
                continue
            if first in ("client name", "holder name", "name") and len(cells) >= 2 and cells[1]:
                holder_by_bo[cur_bo_id] = cells[1].strip()
                continue
            if first == "pan" and len(cells) >= 2 and PAN_RE.match(cells[1].upper()):
                pan_by_bo[cur_bo_id] = cells[1].upper()
                continue
            if first in ("period", "statement period") and len(cells) >= 2 and cells[1]:
                m = PERIOD_RANGE_RE.search(cells[1])
                if m:
                    cs = _parse_cdsl_date(m.group(1))
                    ce = _parse_cdsl_date(m.group(2))
                    if cs:
                        cov_start_by_bo[cur_bo_id] = cs
                    if ce:
                        cov_end_by_bo[cur_bo_id] = ce
                continue
            if first in ("statement date", "as on date", "holding date", "as of") and len(cells) >= 2 and cells[1]:
                sd = _parse_cdsl_date(cells[1])
                if sd:
                    cov_end_by_bo[cur_bo_id] = sd
                continue

            for c in cells:
                if BOID_RE.match(c) or _is_bo_token(c):
                    cur_bo_id = normalize_demat_account(c)
                    _register_bo(cur_bo_id)
                elif PAN_RE.match(c.upper()):
                    pan_by_bo[cur_bo_id] = c.upper()
                elif "to" in c.lower():
                    m = PERIOD_RANGE_RE.search(c)
                    if m:
                        cs = _parse_cdsl_date(m.group(1))
                        ce = _parse_cdsl_date(m.group(2))
                        if cs and cur_bo_id not in cov_start_by_bo:
                            cov_start_by_bo[cur_bo_id] = cs
                        if ce and cur_bo_id not in cov_end_by_bo:
                            cov_end_by_bo[cur_bo_id] = ce
            continue

        if section in ("sot_iso", "soh_iso"):
            # Require exact record width against the detected header so truncated rows or unquoted
            # commas can never shift or drop AcctTp/BookgNrrtnCd/RjctnRsnCd/TxnDesc/StmtDt fields.
            if len(cells) != len(headers):
                warnings.append(f"Row {line_no}: skipped a malformed CDSL UDiFF row (column count mismatch).")
                continue
            if line_no == open_row:
                last_col = headers[len(headers) - 1]
                critical = _ISO_SOT_CRITICAL_COLS if section == "sot_iso" else _ISO_SOH_CRITICAL_COLS
                if last_col in critical and open_number:
                    warnings.append(f"Row {line_no}: skipped an incomplete last CDSL UDiFF row.")
                    continue
            row_map = {headers[i]: cells[i] for i in range(len(headers)) if headers[i]}
            src_val = str(row_map.get("src") or "").strip().upper()
            if src_val and src_val != "CDSL":
                warnings.append(
                    f"Row {line_no}: skipped unsupported depository source {src_val!r} in CDSL UDiFF file."
                )
                continue
            raw_bo = normalize_demat_id(str(row_map.get("bnfclownrid") or "").strip())
            if not BOID_RE.match(raw_bo):
                warnings.append(
                    f"Row {line_no}: skipped CDSL UDiFF row with missing or non-CDSL BO ID."
                )
                continue
            isin = str(row_map.get("isin") or "").strip().upper()
            if not ISIN_RE.match(isin):
                warnings.append(f"Row {line_no}: skipped CDSL UDiFF row with invalid ISIN.")
                continue
            row_bo = normalize_demat_account(raw_bo)

            if section == "sot_iso":
                rjct = str(row_map.get("rjctnrsncd") or "").strip().upper()
                if rjct and rjct != "DFT":
                    iso_skipped_rejected += 1
                    continue

                acct_tp = str(row_map.get("accttp") or "").strip().upper()
                bookg_cd = str(row_map.get("bookgnrrtncd") or "").strip().upper()
                if acct_tp in _ISO_EXCLUDED_ACCT_TYPES or bookg_cd in _ISO_INTERNAL_BOOKING_CODES:
                    iso_skipped_internal += 1
                    continue
                if acct_tp in _ISO_UNSUPPORTED_ACCT_TYPES:
                    warnings.append(
                        f"Row {line_no} ({isin}): skipped unsupported CDSL UDiFF balance type {acct_tp!r}."
                    )
                    continue
                if acct_tp == "LB":
                    if (
                        bookg_cd not in _ISO_MARKET_BOOKING_CODES
                        and bookg_cd not in _ISO_OFF_MARKET_BOOKING_CODES
                    ):
                        warnings.append(
                            f"Row {line_no} ({isin}): skipped lock-in balance row with unrecognized booking code {bookg_cd!r}."
                        )
                        continue
                elif acct_tp != "CB":
                    if (
                        bookg_cd not in _ISO_MARKET_BOOKING_CODES
                        and bookg_cd not in _ISO_OFF_MARKET_BOOKING_CODES
                    ):
                        warnings.append(
                            f"Row {line_no} ({isin}): skipped CDSL UDiFF row with unsupported balance type {acct_tp!r}."
                        )
                        continue

                t_date = _parse_iso_udiff_date(str(row_map.get("execdt") or ""))
                drcr = str(row_map.get("cdtdbtind") or "").strip().upper()
                qty = _dec(row_map.get("possbookd"))
                if t_date is None or qty is None or qty <= Decimal("0"):
                    warnings.append(f"Row {line_no} ({isin}): skipped malformed CDSL UDiFF SOT row.")
                    continue
                if drcr in ("C", "CR"):
                    ev_type = "TRANSFER_IN"
                elif drcr in ("D", "DR"):
                    ev_type = "TRANSFER_OUT"
                else:
                    warnings.append(
                        f"Row {line_no} ({isin}): skipped unsupported CDSL UDiFF direction marker {drcr!r}."
                    )
                    continue

                stmt_from = _parse_iso_udiff_date(str(row_map.get("stmtfrmdt") or ""))
                stmt_to = _parse_iso_udiff_date(str(row_map.get("stmttodt") or ""))
                if stmt_from and stmt_to and stmt_from > stmt_to:
                    warnings.append(
                        f"Row {line_no} ({isin}): ignored reversed statement period {stmt_from} to {stmt_to}."
                    )
                    stmt_from = None
                    stmt_to = None

                _register_bo(row_bo)
                _ensure_instrument(instruments, isin, isin)
                if stmt_from and (row_bo not in cov_start_by_bo or stmt_from < cov_start_by_bo[row_bo]):
                    cov_start_by_bo[row_bo] = stmt_from
                end_candidate = stmt_to or t_date
                if row_bo not in cov_end_by_bo or end_candidate > cov_end_by_bo[row_bo]:
                    cov_end_by_bo[row_bo] = end_candidate

                settle_id = str(row_map.get("sctiessttlmtxid") or "").strip()
                txn_id = str(row_map.get("txnid") or "").strip()
                ordr_ref = str(row_map.get("ordrref") or "").strip()
                counter_bo = str(row_map.get("cntrbnfclownrid") or "").strip()
                txn_desc = str(row_map.get("txndesc") or "").strip()
                rmks = str(row_map.get("rmks") or "").strip()

                display_desc, settle_narr, unclear = _iso_sot_narration(bookg_cd, txn_desc, rmks, ev_type)
                desc = display_desc or f"CDSL {drcr} {isin}"
                detail: dict[str, Any] = {
                    "cdsl_depository_txn": True,
                    "description": desc,
                }
                if settle_narr:
                    detail["narration"] = settle_narr
                if unclear:
                    detail["narration_unclear"] = True
                if acct_tp:
                    detail["acct_tp"] = acct_tp
                if bookg_cd:
                    detail["booking_narration_code"] = bookg_cd
                if settle_id:
                    detail["settlement_id"] = settle_id
                if txn_id:
                    detail["txn_id"] = txn_id
                if ordr_ref:
                    detail["order_ref"] = ordr_ref
                if counter_bo:
                    detail["counter_bo_id"] = counter_bo
                if txn_desc:
                    detail["txn_desc"] = txn_desc
                if rmks:
                    detail["remarks"] = rmks

                # Keep external_ref aligned with legacy CDSL CSV (settlement ID or None) so
                # re-importing the same transaction across legacy and ISO formats deduplicates.
                ext_ref = settle_id or None
                raw_events.append((row_bo, isin, ev_type, t_date, abs(qty), desc, detail, ext_ref))
                continue

            # section == "soh_iso"
            snap_d = _parse_iso_udiff_date(str(row_map.get("stmtdt") or ""))
            if snap_d is None:
                warnings.append(f"Row {line_no} ({isin}): skipped CDSL UDiFF SOH row with invalid StmtDt.")
                continue
            rcrd_tp = str(row_map.get("rcrdtp") or "").strip().upper()
            if rcrd_tp not in ("S", "B"):
                warnings.append(
                    f"Row {line_no} ({isin}): skipped CDSL UDiFF SOH row with unsupported RcrdTp {rcrd_tp!r}."
                )
                continue
            cur_bal = _dec(row_map.get("curbal"))
            if cur_bal is None or cur_bal < Decimal("0"):
                if rcrd_tp == "B":
                    iso_soh_tainted_breakups.add((row_bo, isin, snap_d))
                warnings.append(f"Row {line_no} ({isin}): skipped CDSL UDiFF SOH row with invalid CurBal.")
                continue
            iso_soh_rows[(row_bo, isin, snap_d)].append((rcrd_tp, cur_bal))
            continue

        row_map = {headers[i]: cells[i] for i in range(min(len(headers), len(cells))) if headers[i]}
        isin = str(row_map.get("isin") or "").strip().upper()
        if not ISIN_RE.match(isin):
            # Might be a sub-header banner between sections
            if line_no == open_row:
                warnings.append(f"Row {line_no}: skipped an incomplete last row.")
            continue

        # The columns read in full. If the file was cut off, the last cell may have lost digits.
        whole = set(headers[: len(cells) - 1])
        if len(cells) >= len(headers) and not (line_no == open_row and open_number):
            whole.update(headers)
        if not whole.issuperset(h for h in _QUANTITY_COLUMNS if h in headers):
            warnings.append(f"Row {line_no} ({isin}): skipped an incomplete row.")
            continue
        row_bo = normalize_demat_account(str(row_map.get("bo id") or row_map.get("boid") or cur_bo_id).strip() or cur_bo_id)
        _register_bo(row_bo)

        name = str(
            row_map.get("security description")
            or row_map.get("security name")
            or row_map.get("company name")
            or isin
        ).strip()
        _ensure_instrument(instruments, isin, name)

        if section == "sot":
            t_date_str = str(row_map.get("txn date") or row_map.get("transaction date") or "").strip()
            t_date = _parse_cdsl_date(t_date_str)
            drcr = str(row_map.get("debit/credit") or row_map.get("dr/cr") or "").strip().upper()
            qty = _dec(row_map.get("quantity"))
            if t_date is None or qty is None or qty == Decimal("0"):
                warnings.append(f"Row {line_no} ({isin}): skipped malformed CDSL SOT row.")
                continue
            if drcr in ("CR", "C", "CREDIT", "IN"):
                ev_type = "TRANSFER_IN"
            elif drcr in ("DR", "D", "DEBIT", "OUT"):
                ev_type = "TRANSFER_OUT"
            else:
                warnings.append(f"Row {line_no} ({isin}): skipped unsupported Debit/Credit marker {drcr!r}.")
                continue
            settle_id = str(row_map.get("settlement id") or "").strip()
            counter_bo = str(row_map.get("counter party bo id") or "").strip()
            desc = str(row_map.get("description") or f"CDSL {drcr} {name}").strip()
            detail: dict[str, Any] = {
                "cdsl_depository_txn": True,
                "description": desc,
            }
            # The statement's own words (not the placeholder used when there are none), so rows can be
            # told apart as market trades or off-market transfers (core/ledger/settlement.py).
            if str(row_map.get("description") or "").strip():
                detail["narration"] = desc
            if settle_id:
                detail["settlement_id"] = settle_id
            if counter_bo:
                detail["counter_bo_id"] = counter_bo
            raw_events.append((row_bo, isin, ev_type, t_date, abs(qty), desc, detail, settle_id or None))
            if row_bo not in cov_end_by_bo or t_date > cov_end_by_bo[row_bo]:
                cov_end_by_bo[row_bo] = t_date
        elif section == "soh":
            total_qty = _dec(
                row_map.get("total holding quantity")
                or row_map.get("holding quantity")
                or row_map.get("current balance")
            )
            if total_qty is None:
                parts_qty = [
                    _dec(row_map.get("free quantity")) or Decimal("0"),
                    _dec(row_map.get("locked quantity")) or Decimal("0"),
                    _dec(row_map.get("pledged quantity")) or Decimal("0"),
                    _dec(row_map.get("earmarked quantity")) or Decimal("0"),
                ]
                total_qty = sum(parts_qty, Decimal("0"))
            value_column = next(
                (h for h in ("market value (inr)", "market value", "value") if row_map.get(h)), None
            )
            mkt_val = (
                _dec(row_map[value_column]) if value_column in whole else None
            )
            raw_snapshots.append((row_bo, isin, None, abs(total_qty), abs(mkt_val) if mkt_val is not None else None))

    if iso_skipped_internal:
        warnings.append(
            f"Skipped {iso_skipped_internal} internal pledge, earmark, or pending sub-balance row(s) in CDSL UDiFF statement."
        )
    if iso_skipped_rejected:
        warnings.append(
            f"Skipped {iso_skipped_rejected} rejected transaction row(s) in CDSL UDiFF statement."
        )

    for (row_bo, isin, snap_d), entries in sorted(iso_soh_rows.items()):
        summary_vals = [q for rt, q in entries if rt == "S"]
        if summary_vals:
            unique_summaries = set(summary_vals)
            if len(unique_summaries) > 1:
                warnings.append(
                    f"Skipped {isin} on {snap_d.isoformat()}: conflicting CDSL UDiFF summary balances."
                )
                continue
            chosen_qty = summary_vals[0]
        else:
            if (row_bo, isin, snap_d) in iso_soh_tainted_breakups:
                warnings.append(
                    f"Skipped {isin} on {snap_d.isoformat()}: incomplete CDSL UDiFF breakup balances."
                )
                continue
            chosen_qty = sum((q for _, q in entries), Decimal("0"))
        _register_bo(row_bo)
        _ensure_instrument(instruments, isin, isin)
        if row_bo not in cov_end_by_bo or snap_d > cov_end_by_bo[row_bo]:
            cov_end_by_bo[row_bo] = snap_d
        raw_snapshots.append((row_bo, isin, snap_d, chosen_qty, None))

    if not bo_order and not iso_mode_seen:
        bo_order.append(cur_bo_id)

    seen_occ_by_acc: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    events: list[ParsedEvent] = []
    for row_bo, isin, ev_type, t_date, qty, desc, detail, ext_ref in raw_events:
        acc_key = account_key("demat", "CDSL", row_bo)
        detail = {**detail, **transfer_quality(ev_type, detail)}
        dkey = compute_dedup_key(
            event_type=ev_type,
            instrument_key=isin,
            trade_date=t_date,
            quantity=qty,
            amount=Decimal("0"),
            external_ref=ext_ref,
        )
        occ = seen_occ_by_acc[acc_key][dkey]
        seen_occ_by_acc[acc_key][dkey] += 1
        events.append(
            ParsedEvent(
                account_key=acc_key,
                instrument_key=isin,
                event_type=ev_type,
                trade_date=t_date,
                settle_date=None,
                quantity=qty,
                price=Decimal("0"),
                amount=Decimal("0"),
                dedup_key=dkey,
                occurrence_index=occ,
                detail=detail,
                description=desc,
            )
        )

    snap_agg2: dict[tuple[str, str, date], list[Decimal | None]] = {}
    for row_bo, isin, row_snap_d, qty, val in raw_snapshots:
        snap_d = row_snap_d or cov_end_by_bo.get(row_bo) or today_ist()
        key_s = (row_bo, isin, snap_d)
        if key_s not in snap_agg2:
            snap_agg2[key_s] = [qty, val]
        else:
            slot = snap_agg2[key_s]
            slot[0] = (slot[0] or Decimal("0")) + qty
            slot[1] = ((slot[1] or Decimal("0")) + val) if val is not None else None
    snapshots = [
        ParsedSnapshot(
            account_key=account_key("demat", "CDSL", row_bo),
            instrument_key=isin,
            as_of=snap_d,
            reported_units=qty,
            reported_value=val,
        )
        for (row_bo, isin, snap_d), (qty, val) in sorted(
            snap_agg2.items(), key=lambda item: (item[0][0], item[0][1], item[0][2])
        )
        if qty is not None
    ]

    if events:
        warnings.append(
            "CDSL depository statement transactions carry quantities without execution prices. "
            "Use Zerodha tradebook for exact stock cost basis; matching broker trades settle automatically."
        )

    accounts = [
        ParsedAccount(
            account_key=account_key("demat", "CDSL", row_bo),
            kind="demat",
            institution="CDSL",
            external_id=row_bo,
            detected_pan=pan_by_bo.get(row_bo),
            holder_names=(holder_by_bo[row_bo],) if holder_by_bo.get(row_bo) else (),
            holder_pans=(pan_by_bo[row_bo],) if pan_by_bo.get(row_bo) else (),
            coverage_start=cov_start_by_bo.get(row_bo),
            coverage_end=cov_end_by_bo.get(row_bo) or today_ist(),
        )
        for row_bo in bo_order
    ]
    return ParsedStatement(
        source_kind="cdsl_dpc9",
        parser_version=ISO_UDIFF_PARSER_VERSION if iso_mode_seen else PARSER_VERSION,
        accounts=accounts,
        instruments=instruments,
        events=events,
        snapshots=snapshots,
        warnings=warnings,
    )


def _is_cdsl_csv_head(head: str) -> bool:
    for row in list(csv.reader(io.StringIO(head)))[:25]:
        norm = [c.strip().lower() for c in row if c.strip()]
        if _detect_csv_section(norm) in ("sot_iso", "soh_iso"):
            return True
    if "central depository services" in head or "bo id" in head or "boid" in head:
        if "isin" in head or "holding" in head or "debit/credit" in head or "dr/cr" in head:
            return True
    if "free quantity" in head or "total holding quantity" in head:
        return True
    if "isin" in head and ("debit/credit" in head or "dr/cr" in head) and (
        "txn date" in head or "transaction date" in head or "settlement id" in head
    ):
        return True
    return False


NAME_DPC9 = "cdsl_dpc9"
NAME_CSV = "cdsl_csv"


def detect_dpc9(data: bytes, filename: str, source_kind: str | None = None) -> Detection | None:
    if source_kind is not None:
        if source_kind == NAME_DPC9:
            return Detection(NAME_DPC9, f"source_kind is '{source_kind}'", 1.0)
        return None
    if filename.lower().endswith(".dpc9"):
        return Detection(NAME_DPC9, "filename ends with .dpc9", 0.8)
    if data.lstrip(b"\xef\xbb\xbf \t\r\n")[:3] == b"01~":
        return Detection(NAME_DPC9, "file starts with 01~", 0.8)
    return None


def parse_dpc9(
    data: bytes,
    filename: str | None = None,
    password: str | None = None,
    source_kind: str | None = None,
) -> ParsedStatement:
    return parse_cdsl_dpc9(data)


def detect_csv(data: bytes, filename: str, source_kind: str | None = None) -> Detection | None:
    if source_kind is not None:
        if source_kind == NAME_CSV:
            return Detection(NAME_CSV, f"source_kind is '{source_kind}'", 1.0)
        return None
    lower = filename.lower()
    if lower.endswith(".csv") or lower.endswith(".txt"):
        head = data[:32768].decode("utf-8-sig", errors="replace").lower()
        if _is_cdsl_csv_head(head):
            return Detection(NAME_CSV, "CDSL CSV header found", 0.6)
    return None


def parse_csv(
    data: bytes,
    filename: str | None = None,
    password: str | None = None,
    source_kind: str | None = None,
) -> ParsedStatement:
    return parse_cdsl_csv(data)


DPC9_PARSER = Parser(NAME_DPC9, detect_dpc9, parse_dpc9)
CSV_PARSER = Parser(NAME_CSV, detect_csv, parse_csv)
