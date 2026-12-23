"""Identity, terms, and freshness rules for fixed deposits, backed by the cash ledger."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import uuid
from collections.abc import Iterable, Mapping
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation
from typing import TYPE_CHECKING, Any

from chavanni.core.ledger.cash import FIXED_DEPOSIT_KIND, is_summary_deposit
from chavanni.core.ledger.mutations import (
    _append_user_reversal,
    append_event_copy,
    parse_event_decimal,
)
from chavanni.core.ledger.user_actions import record_user_action

if TYPE_CHECKING:
    from chavanni.core.ledger.models import Ledger, LedgerEvent

# Allow one year plus a grace period between interest credits or balance snapshots.
FD_STALE_INTEREST_DAYS = 395

_ACTIVE_EVENT_EXISTS = """
    EXISTS (
        SELECT 1 FROM ledger_events le
        WHERE le.instrument_id = i.id
          AND le.account_id = ?
          AND le.event_type != 'REVERSAL'
          AND NOT EXISTS (
              SELECT 1 FROM ledger_events r
              WHERE r.event_type = 'REVERSAL' AND r.related_event_id = le.id
          )
    )
"""


def normalize_reference(text: str | None) -> str:
    value = "".join((text or "").split()).upper()
    if value and not re.fullmatch(r"(?=.{1,64}$)(?=.*[A-Z0-9])[A-Z0-9/.-]+", value):
        raise ValueError(
            "Enter an FD reference using up to 64 letters, digits, dots, slashes or hyphens."
        )
    return value


def masked_reference(value: str) -> str | None:
    if not value:
        return None
    if len(value) <= 4:
        return "••••"
    visible = min(4, len(value) - 3)
    return "••••" + value[-visible:]


def fixed_deposit_terms(
    reference: str | None, rate: str | None = None, maturity: str | None = None,
) -> dict[str, str]:
    result = {"reference": normalize_reference(reference)}
    rate_clean = (rate or "").strip()
    if rate_clean:
        if not re.fullmatch(r"[0-9]{1,3}(?:\.[0-9]{1,6})?", rate_clean):
            raise ValueError("Enter the annual interest rate as a percentage from 0 to 100.")
        amount = Decimal(rate_clean)
        if amount > 100:
            raise ValueError("Enter the annual interest rate as a percentage from 0 to 100.")
        result["rate_pct"] = format(amount.normalize(), "f")
    maturity_clean = (maturity or "").strip()
    if maturity_clean:
        try:
            parsed = date.fromisoformat(maturity_clean)
        except ValueError as exc:
            raise ValueError("Enter the maturity date in YYYY-MM-DD format.") from exc
        if parsed.isoformat() != maturity_clean:
            raise ValueError("Enter the maturity date in YYYY-MM-DD format.")
        result["maturity_date"] = maturity_clean
    return result


def validate_maturity_date(maturity: str | None, earliest_date: date | None) -> None:
    if not maturity or earliest_date is None:
        return
    parsed = date.fromisoformat(maturity)
    if parsed < earliest_date:
        raise ValueError(
            f"Maturity date ({maturity}) cannot be earlier than the deposit date ({earliest_date.isoformat()})."
        )


def earliest_deposit_date(
    conn: sqlite3.Connection, account_id: int, instrument_id: int,
) -> date | None:
    row = conn.execute(
        """
        SELECT MIN(le.trade_date) AS first_date
        FROM ledger_events le
        WHERE le.instrument_id = ? AND le.account_id = ? AND le.event_type != 'REVERSAL'
          AND NOT EXISTS (
              SELECT 1 FROM ledger_events r
              WHERE r.event_type = 'REVERSAL' AND r.related_event_id = le.id
          )
        """,
        (instrument_id, account_id),
    ).fetchone()
    if row is None or not row["first_date"]:
        return None
    return date.fromisoformat(str(row["first_date"]))


def summary_terms(row: Mapping[str, str], *, as_of: date) -> dict[str, str]:
    terms = fixed_deposit_terms(
        None, row.get("annual_rate_pct"), row.get("maturity_date")
    )
    terms.pop("reference")
    if opened := row.get("opening_date"):
        try:
            opening_date = date.fromisoformat(opened)
        except ValueError as exc:
            raise ValueError("Enter the opening date in YYYY-MM-DD format.") from exc
        if opening_date.isoformat() != opened or opening_date > as_of:
            raise ValueError("The opening date must be YYYY-MM-DD and on or before the as-of date.")
        if terms.get("maturity_date", opened) < opened:
            raise ValueError("The maturity date must be on or after the opening date.")
        terms["opening_date"] = opened
    for key in ("principal", "projected_maturity_value"):
        if value := row.get(key):
            parsed = parse_event_decimal(key, value)
            if parsed < 0:
                raise ValueError(f"{key} must be zero or greater.")
            terms[key] = format(parsed.normalize(), "f")
    return terms


def fd_event_basis(basis: str, detail: Mapping[str, Any]) -> str:
    if "fd_summary_terms" in detail:
        return f"{basis}:{json.dumps(detail['fd_summary_terms'], sort_keys=True)}"
    return basis


def deposit_terms(metadata: Mapping[str, Any] | str) -> dict[str, str]:
    if isinstance(metadata, str):
        metadata = json.loads(metadata)
    value = metadata.get("fixed_deposit")
    return value if isinstance(value, dict) else {}


def deposit_dedup_key(name: str, reference: str) -> str:
    if reference:
        return "FIXED_DEPOSIT:REF:" + hashlib.sha256(reference.encode()).hexdigest()
    return f"FIXED_DEPOSIT:{name.strip().upper()}"


def find_deposit(
    conn: sqlite3.Connection,
    account_id: int | None,
    name: str,
    reference: str,
    *,
    kind: str = FIXED_DEPOSIT_KIND,
    summary: bool | None = None,
) -> sqlite3.Row | None:
    if account_id is None:
        return None
    found = conn.execute(
        f"""
        SELECT i.* FROM instruments i
        WHERE i.kind = ? AND (
          (? != '' AND json_extract(i.metadata, '$.fixed_deposit.reference') = ?)
          OR (? = '' AND lower(i.name) = lower(?)
              AND COALESCE(json_extract(i.metadata, '$.fixed_deposit.reference'), '') = '')
        )
          AND {_ACTIVE_EVENT_EXISTS}
        ORDER BY i.id LIMIT 2
        """,
        (kind, reference, reference, reference, name, account_id),
    ).fetchall()
    if len(found) > 1:
        raise ValueError(
            "More than one deposit matches. Select the deposit or enter its unique FD reference."
        )
    if found:
        if summary is not None:
            ensure_deposit_tracking(found[0], summary=summary)
        return found[0]
    if kind == FIXED_DEPOSIT_KIND and summary is not None:
        # A missing receipt reference on either side can hide a match to the other mode.
        ambiguous = conn.execute(
            f"""
            SELECT 1 FROM instruments i
            WHERE i.kind = ? AND lower(i.name) = lower(?)
              AND (? = '' OR COALESCE(json_extract(i.metadata, '$.fixed_deposit.reference'), '') = '')
              AND (COALESCE(json_extract(i.metadata, '$.fixed_deposit.tracking'), '') = 'summary') != ?
               AND {_ACTIVE_EVENT_EXISTS}
            LIMIT 1
            """,
            (kind, name, reference, summary, account_id),
        ).fetchone()
        if ambiguous:
            raise ValueError(
                "An FD with this name is already tracked in a different mode. "
                "Use its original mode, or give the new deposit a distinct name."
            )
    return None


def find_ignored_deposit_id(
    conn: sqlite3.Connection,
    account_id: int | None,
    name: str,
    reference: str,
    ignored_ids: set[int],
    *,
    kind: str = FIXED_DEPOSIT_KIND,
) -> int | None:
    """Return the newest ignored bank instrument id matching this account and reference/name."""
    if account_id is None or not ignored_ids:
        return None
    marks = ",".join("?" for _ in ignored_ids)
    row = conn.execute(
        f"""
        SELECT i.id FROM instruments i
        WHERE i.kind = ? AND i.id IN ({marks}) AND (
          (? != '' AND json_extract(i.metadata, '$.fixed_deposit.reference') = ?)
          OR (? = '' AND lower(i.name) = lower(?)
              AND COALESCE(json_extract(i.metadata, '$.fixed_deposit.reference'), '') = '')
        )
          AND EXISTS (SELECT 1 FROM ledger_events le WHERE le.instrument_id = i.id AND le.account_id = ?)
        ORDER BY i.id DESC LIMIT 1
        """,
        (kind, *sorted(ignored_ids), reference, reference, reference, name, account_id),
    ).fetchone()
    return int(row["id"]) if row is not None else None


def new_deposit_basis() -> str:
    return f"FIXED_DEPOSIT:ID:{uuid.uuid4().hex}"


def deposit_identity(name: str, reference: str) -> tuple[str, str]:
    return ("reference", reference) if reference else ("name", name.strip().casefold())


def create_deposit(
    conn: sqlite3.Connection, name: str, terms: Mapping[str, str], *,
    dedup_basis: str | None = None, kind: str = FIXED_DEPOSIT_KIND,
) -> int:
    details = {**terms, "dedup_basis": dedup_basis or terms.get("dedup_basis") or new_deposit_basis()}
    return int(conn.execute(
        "INSERT INTO instruments (kind, name, metadata) VALUES (?, ?, ?)",
        (kind, name, json.dumps({"fixed_deposit": details})),
    ).lastrowid)


def set_deposit_terms(conn: sqlite3.Connection, instrument: sqlite3.Row, terms: Mapping[str, str]) -> None:
    metadata = json.loads(instrument["metadata"])
    previous = deposit_terms(metadata)
    metadata["fixed_deposit"] = {
        **({"tracking": "summary"} if previous.get("tracking") == "summary" else {}),
        **terms, "dedup_basis": previous.get("dedup_basis") or deposit_dedup_key(instrument["name"], ""),
    }
    conn.execute("UPDATE instruments SET metadata = ? WHERE id = ?", (json.dumps(metadata), instrument["id"]))


def ensure_deposit_tracking(instrument: sqlite3.Row, *, summary: bool) -> None:
    if (deposit_terms(instrument["metadata"]).get("tracking") == "summary") != summary:
        raise ValueError(
            "This FD is already tracked in a different mode. "
            "Use its original mode or a distinct account or deposit identity."
        )


def deposit_for_account(
    conn: sqlite3.Connection, account_id: int, instrument_id: int, *, kind: str = FIXED_DEPOSIT_KIND,
) -> sqlite3.Row:
    row = conn.execute(
        f"""
        SELECT i.* FROM instruments i JOIN accounts a ON a.id = ? AND a.status = 'active'
        WHERE i.id = ? AND i.kind = ?
          AND {_ACTIVE_EVENT_EXISTS}
        """,
        (account_id, instrument_id, kind, account_id),
    ).fetchone()
    if row is None:
        raise LookupError("Fixed deposit not found in this account.")
    return row


def fd_balance_estimate_reason(
    ledger: Any,
    instrument_id: int,
    *,
    pan: str | None = None,
    as_of: date | None = None,
) -> str | None:
    """Return a plain-English reason when an open FD balance looks stale or past maturity.

    Returns None when the deposit is not an open fixed deposit or its recorded movements look current.
    """
    inst = ledger.instruments.get(instrument_id)
    if inst is None or inst.kind != FIXED_DEPOSIT_KIND:
        return None
    cut = as_of or ledger.as_of
    if is_summary_deposit(inst.kind, inst.metadata):
        return _snapshot_estimate_reason(ledger, instrument_id, pan=pan, cut=cut)
    terms = deposit_terms(inst.metadata)
    maturity_str = terms.get("maturity_date")
    if maturity_str:
        try:
            maturity_date = date.fromisoformat(maturity_str)
        except ValueError:
            maturity_date = None
        if maturity_date is not None and maturity_date < cut:
            return (
                f"Maturity date ({maturity_str}) has passed, but this deposit still shows an open "
                "balance. Record final interest and withdrawal, or update the maturity date."
            )

    rate_str = terms.get("rate_pct")
    if rate_str:
        try:
            if Decimal(rate_str) == 0:
                return None
        except InvalidOperation:
            pass

    # Replay per account in cash-ledger order so a renewed deposit (after a full withdrawal to 0)
    # only checks interest freshness for the current deposit cycle.
    phase = {"CONTRIBUTION": 1, "INTEREST": 2, "WITHDRAWAL": 3}
    by_account: dict[int, list[Any]] = {}
    for ev in ledger.events:
        if ev.instrument_id != instrument_id or ev.trade_date > cut:
            continue
        acc = ledger.accounts.get(ev.account_id)
        if acc is None or acc.status == "superseded" or acc.superseded_by is not None:
            continue
        if pan and acc.owner_pan != pan:
            continue
        by_account.setdefault(ev.account_id, []).append(ev)

    contrib_dates: list[date] = []
    interest_dates: list[date] = []
    for evs in by_account.values():
        evs.sort(key=lambda e: (e.trade_date, phase.get(e.event_type, 5), e.id))
        bal = Decimal("0")
        cycle_contribs: list[date] = []
        cycle_interests: list[date] = []
        for ev in evs:
            if ev.event_type == "CONTRIBUTION":
                bal += ev.amount
                cycle_contribs.append(ev.trade_date)
            elif ev.event_type == "INTEREST":
                bal += ev.amount
                cycle_interests.append(ev.trade_date)
            elif ev.event_type == "WITHDRAWAL":
                bal = max(Decimal("0"), bal - ev.amount)
                if bal <= 0:
                    cycle_contribs.clear()
                    cycle_interests.clear()
        if bal > 0:
            contrib_dates.extend(cycle_contribs)
            interest_dates.extend(cycle_interests)

    if not contrib_dates:
        return None
    if interest_dates:
        last_credit = max(interest_dates)
        if (cut - last_credit).days >= FD_STALE_INTEREST_DAYS:
            return (
                f"No interest has been recorded since {last_credit.isoformat()}, so the balance "
                "may be understated. Record credited interest."
            )
    else:
        first_contrib = min(contrib_dates)
        if (cut - first_contrib).days >= FD_STALE_INTEREST_DAYS:
            return (
                "No interest has been recorded for this fixed deposit in over a year, so the "
                "balance may be understated. Record credited interest."
            )
    return None


def move_deposit_events(
    conn: sqlite3.Connection, account_id: int, source_id: int, target_id: int,
    event_ids: Iterable[int],
) -> None:
    """Reverse and copy the assigned movements, retaining their origins and import files."""
    now = datetime.now(UTC).isoformat()
    selected = conn.execute(
        """
        SELECT le.* FROM ledger_events le
        WHERE le.account_id = ? AND le.instrument_id = ? AND le.event_type != 'REVERSAL'
          AND le.id IN (SELECT value FROM json_each(?))
          AND NOT EXISTS (SELECT 1 FROM ledger_events r
                          WHERE r.event_type = 'REVERSAL' AND r.related_event_id = le.id)
        ORDER BY le.id
        """,
        (account_id, source_id, json.dumps(list(event_ids))),
    ).fetchall()
    for row in selected:
        _append_user_reversal(conn, row, now=now, reason="Reassigned to another fixed deposit")
        append_event_copy(
            conn, {**dict(row), "instrument_id": target_id}, related_event_id=row["related_event_id"],
            detail={**json.loads(row["detail"]), "fd_assignment": True},
        )


def assign_deposit_events(
    conn: sqlite3.Connection, account_id: int, source_id: int, target_id: int,
    event_ids: Iterable[int],
) -> None:
    selected = list(event_ids)
    origins = [
        row["origin"] for row in conn.execute(
            "SELECT le.origin FROM ledger_events le WHERE le.id IN (SELECT value FROM json_each(?)) "
            "AND le.origin IS NOT NULL AND le.event_type != 'REVERSAL' "
            "AND NOT EXISTS (SELECT 1 FROM ledger_events r WHERE r.event_type = 'REVERSAL' "
            "AND r.related_event_id = le.id) ORDER BY le.id", (json.dumps(selected),),
        )
    ]
    move_deposit_events(conn, account_id, source_id, target_id, selected)
    record_user_action(conn, "fd_assign", source_id, {"args": {
        "account_id": account_id, "target_id": target_id, "origins": origins,
    }})


def saved_deposit_assignments(conn: sqlite3.Connection, file_sha: str) -> dict[tuple[int, int], sqlite3.Row]:
    """Keep assignments when the exact same saved CSV is read again."""
    assignments: dict[tuple[int, int], sqlite3.Row] = {}
    for row in conn.execute(
        """
        SELECT le.account_id, le.origin, le.detail, i.*
        FROM import_files f JOIN ledger_events le ON le.import_file_id = f.id
        JOIN instruments i ON i.id = le.instrument_id
        WHERE f.sha256 = ? AND i.kind = ? AND le.event_type != 'REVERSAL'
          AND json_extract(le.detail, '$.fd_assignment') = 1
        ORDER BY le.id
        """,
        (file_sha, FIXED_DEPOSIT_KIND),
    ):
        index = json.loads(row["detail"]).get("_row_index")
        if not isinstance(index, int):
            origin = str(row["origin"] or "")
            tail = origin.partition(":")[2]
            if not origin.startswith("c") or not tail.isdigit():
                continue
            index = int(tail)
        assignments[(int(row["account_id"]), index)] = row
    return assignments


def _snapshot_estimate_reason(
    ledger: Ledger, instrument_id: int, *, pan: str | None, cut: date,
) -> str | None:
    latest: dict[int, LedgerEvent] = {}
    for event in ledger.events:
        if event.instrument_id != instrument_id or event.event_type != "VALUATION" or event.trade_date > cut:
            continue
        account = ledger.accounts.get(event.account_id)
        if account is None or account.status == "superseded" or account.superseded_by is not None:
            continue
        if pan and account.owner_pan != pan:
            continue
        current = latest.get(event.account_id)
        if current is None or (event.trade_date, event.id) > (current.trade_date, current.id):
            latest[event.account_id] = event

    stale_dates = []
    for snapshot in latest.values():
        if snapshot.amount <= 0:
            continue
        maturity = snapshot.detail.get("fd_summary_terms", {}).get("maturity_date")
        if maturity and maturity < cut.isoformat():
            return (
                f"Maturity date ({maturity}) has passed and the last statement shows an open balance. "
                "Upload a new bank balance."
            )
        if (cut - snapshot.trade_date).days >= FD_STALE_INTEREST_DAYS:
            stale_dates.append(snapshot.trade_date)
    if stale_dates:
        return f"The bank balance dated {min(stale_dates).isoformat()} may be out of date. Upload a new bank balance."
    return None
