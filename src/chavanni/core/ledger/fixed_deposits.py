"""Identity and terms for fixed deposits, backed by the existing cash ledger."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import uuid
from collections.abc import Iterable, Mapping
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from chavanni.core.ledger.cash import FIXED_DEPOSIT_KIND
from chavanni.core.ledger.mutations import (
    _append_user_reversal,
    append_event_copy,
    parse_event_decimal,
)
from chavanni.core.ledger.user_actions import record_user_action


def normalize_reference(text: str | None) -> str:
    value = "".join((text or "").split()).upper()
    if value and not re.fullmatch(r"(?=.{1,64}$)(?=.*[A-Z0-9])[A-Z0-9/.-]+", value):
        raise ValueError("Enter an FD reference using up to 64 letters, digits, dots, slashes or hyphens.")
    return value


def masked_reference(value: str) -> str | None:
    if not value:
        return None
    visible = min(4, len(value) - 1)
    return "••••" + (value[-visible:] if visible else "")


def fixed_deposit_terms(
    reference: str | None, rate: str | None = None, maturity: str | None = None,
) -> dict[str, str]:
    result = {"reference": normalize_reference(reference)}
    if rate:
        if not re.fullmatch(r"[0-9]{1,3}(?:\.[0-9]{1,6})?", rate.strip()):
            raise ValueError("Enter the annual interest rate as a percentage from 0 to 100.")
        amount = Decimal(rate)
        if amount > 100:
            raise ValueError("Enter the annual interest rate as a percentage from 0 to 100.")
        result["rate_pct"] = format(amount.normalize(), "f")
    if maturity:
        try:
            parsed = date.fromisoformat(maturity)
        except ValueError as exc:
            raise ValueError("Enter the maturity date in YYYY-MM-DD format.") from exc
        if parsed.isoformat() != maturity:
            raise ValueError("Enter the maturity date in YYYY-MM-DD format.")
        result["maturity_date"] = maturity
    return result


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


def bank_event_basis(basis: str, detail: Mapping[str, Any]) -> str:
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
    conn: sqlite3.Connection, account_id: int | None, name: str, reference: str,
    *, kind: str = FIXED_DEPOSIT_KIND, summary: bool | None = None,
) -> sqlite3.Row | None:
    if account_id is None:
        return None
    found = conn.execute(
        """
        SELECT i.* FROM instruments i
        WHERE i.kind = ? AND (
          (? != '' AND json_extract(i.metadata, '$.fixed_deposit.reference') = ?)
          OR (? = '' AND lower(i.name) = lower(?)
              AND COALESCE(json_extract(i.metadata, '$.fixed_deposit.reference'), '') = '')
        )
          AND EXISTS (SELECT 1 FROM ledger_events le WHERE le.instrument_id = i.id
                      AND le.account_id = ?)
        ORDER BY i.id LIMIT 2
        """,
        (kind, reference, reference, reference, name, account_id),
    ).fetchall()
    if len(found) > 1:
        raise ValueError("More than one deposit matches. Select the deposit or enter its unique FD reference.")
    if found:
        if summary is not None:
            ensure_deposit_tracking(found[0], summary=summary)
        return found[0]
    if kind == FIXED_DEPOSIT_KIND and summary is not None:
        # A missing receipt reference on either side can hide a match to the other mode.
        ambiguous = conn.execute(
            """
            SELECT 1 FROM instruments i
            WHERE i.kind = ? AND lower(i.name) = lower(?)
              AND (? = '' OR COALESCE(json_extract(i.metadata, '$.fixed_deposit.reference'), '') = '')
              AND (COALESCE(json_extract(i.metadata, '$.fixed_deposit.tracking'), '') = 'summary') != ?
              AND EXISTS (SELECT 1 FROM ledger_events le WHERE le.instrument_id = i.id
                          AND le.account_id = ?)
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
        """
        SELECT i.* FROM instruments i JOIN accounts a ON a.id = ? AND a.status = 'active'
        WHERE i.id = ? AND i.kind = ?
          AND EXISTS (SELECT 1 FROM ledger_events le WHERE le.instrument_id = i.id
                      AND le.account_id = a.id)
        """,
        (account_id, instrument_id, kind),
    ).fetchone()
    if row is None:
        raise LookupError("Fixed deposit not found in this account.")
    return row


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
