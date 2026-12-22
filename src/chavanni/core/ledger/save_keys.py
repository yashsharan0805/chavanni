"""Idempotency keys for manual saves (#167).

Each form makes one random key when it opens and sends it with every try until a save succeeds.
The key and a fingerprint of the request are stored in the `detail` of the event(s) the save made
(or in a corporate action's existing `detail`), with no new table. A retry with the same key and
content returns the same answer and writes nothing; the same key with different content is refused.
Because the key is kept on the original (even reversed/retired) row, repeating it after a delete or
undo does not bring the entry back. The key is bookkeeping only and is excluded from event content
identities, so it is never an identity for duplicates.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from collections.abc import Iterable
from typing import Any

SAVE_KEY_FIELD = "save_key"
SAVE_FINGERPRINT_FIELD = "save_fingerprint"
SAVE_META_FIELDS = (SAVE_KEY_FIELD, SAVE_FINGERPRINT_FIELD)
# Confirmations after a warning do not change what is saved, so a retry with or without them is
# the same entry (issue #167 review: "Record anyway" after a lost answer).
SAVE_CONFIRMATION_FIELDS = frozenset({"confirm_shortfall", "confirm_shared_folio"})
SAVE_CONFLICT_MESSAGE = (
    "This form was already used for a different entry; the first entry was saved and kept. "
    "Open the form again to add a new one."
)
SAVE_GONE_MESSAGE = (
    "That entry was already changed or deleted, so nothing was added again. "
    "Close this form and add it again if you still need it."
)


class SaveKeyConflict(ValueError):
    """The same save key was sent with a different payload."""


class SaveKeyGone(ValueError):
    """The entry saved under this key was deleted/changed; retrying must not claim success."""


def clean_save_key(value: object) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    if len(text) > 128 or any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        raise ValueError("save_key must be 1 to 128 printable characters.")
    return text


def save_fingerprint(payload: dict[str, Any]) -> str:
    """One stable hash of the request content (never of the key itself)."""
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def fingerprint_request_body(body: object, *, omit: Iterable[str] = ()) -> str:
    """Fingerprint one request without its key or confirmation-only flags."""
    dump = body.model_dump
    return save_fingerprint(dump(exclude={"save_key", *SAVE_CONFIRMATION_FIELDS, *omit}))


def with_save_meta(
    detail: dict[str, object] | None,
    save_key: str | None,
    fingerprint: str | None,
) -> dict[str, object]:
    out: dict[str, object] = dict(detail or {})
    if save_key and fingerprint:
        out[SAVE_KEY_FIELD] = save_key
        out[SAVE_FINGERPRINT_FIELD] = fingerprint
    return out


def _check_rows(rows: list[sqlite3.Row], fingerprint: str) -> None:
    if not rows:
        return
    seen: set[str] = set()
    for row in rows:
        try:
            detail = json.loads(row["detail"] or "{}")
        except (json.JSONDecodeError, TypeError):
            detail = {}
        if not isinstance(detail, dict):
            detail = {}
        stored = str(detail.get(SAVE_FINGERPRINT_FIELD) or "")
        if stored and stored != fingerprint:
            raise SaveKeyConflict(SAVE_CONFLICT_MESSAGE)
        seen.add(stored)
    if seen and fingerprint not in seen:
        raise SaveKeyConflict(SAVE_CONFLICT_MESSAGE)


def find_event_rows(
    conn: sqlite3.Connection,
    save_key: str | None,
    fingerprint: str,
) -> list[sqlite3.Row]:
    """All ledger rows (including reversed originals) saved under this key, oldest first."""
    if not save_key:
        return []
    rows = conn.execute(
        """
        SELECT * FROM ledger_events
        WHERE json_valid(detail)
          AND json_extract(detail, '$.save_key') = ?
        ORDER BY id ASC
        """,
        (save_key,),
    ).fetchall()
    _check_rows(rows, fingerprint)
    return rows


def event_row_active(conn: sqlite3.Connection, event_id: int) -> bool:
    row = conn.execute(
        """
        SELECT 1 FROM ledger_events e
        WHERE e.id = ? AND e.event_type <> 'REVERSAL'
          AND NOT EXISTS (
              SELECT 1 FROM ledger_events r
              WHERE r.event_type = 'REVERSAL' AND r.related_event_id = e.id
          )
        """,
        (int(event_id),),
    ).fetchone()
    return row is not None


def require_event_rows_active(conn: sqlite3.Connection, rows: list[sqlite3.Row]) -> None:
    if not rows or not all(event_row_active(conn, int(row["id"])) for row in rows):
        raise SaveKeyGone(SAVE_GONE_MESSAGE)


def find_action_row(
    conn: sqlite3.Connection,
    save_key: str | None,
    fingerprint: str,
) -> sqlite3.Row | None:
    """The corporate action row (live or retired) saved under this key, if any."""
    if not save_key:
        return None
    rows = conn.execute(
        """
        SELECT * FROM corporate_actions
        WHERE json_valid(detail)
          AND json_extract(detail, '$.save_key') = ?
        ORDER BY id ASC
        """,
        (save_key,),
    ).fetchall()
    _check_rows(rows, fingerprint)
    return rows[0] if rows else None


__all__ = [
    "SAVE_CONFIRMATION_FIELDS",
    "SAVE_CONFLICT_MESSAGE",
    "SAVE_FINGERPRINT_FIELD",
    "SAVE_GONE_MESSAGE",
    "SAVE_KEY_FIELD",
    "SAVE_META_FIELDS",
    "SaveKeyConflict",
    "SaveKeyGone",
    "clean_save_key",
    "event_row_active",
    "find_action_row",
    "fingerprint_request_body",
    "find_event_rows",
    "require_event_rows_active",
    "save_fingerprint",
    "with_save_meta",
]
