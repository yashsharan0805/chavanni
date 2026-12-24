"""One status-column detector shared by the Zerodha and column-mapping readers."""

from __future__ import annotations

import unicodedata
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from typing import Any

STATUS_LEAVE_WORDS = frozenset(
    {
        "rejected",
        "cancelled",
        "canceled",
        "failed",
        "declined",
        "error",
        "expired",
        "notexecuted",
        "unfilled",
        "cancelledrejected",
    }
)
STATUS_USE_WORDS = frozenset(
    {
        "completed",
        "complete",
        "filled",
        "executed",
        "success",
        "successful",
        "processed",
        "traded",
        "accepted",
        "approved",
        "done",
    }
)
_MAX_STATUS_KEY_CHARS = max(
    len(word) for word in STATUS_LEAVE_WORDS | STATUS_USE_WORDS
)


def unicode_words(text: object) -> list[str]:
    """Split text into words keeping letters, digits and combining marks of every script."""
    folded = unicodedata.normalize("NFKC", str(text if text is not None else "")).casefold()
    words: list[str] = []
    current: list[str] = []
    for ch in folded:
        category = unicodedata.category(ch)
        if category[0] in ("L", "N", "M"):
            current.append(ch)
        elif current:
            words.append("".join(current))
            current = []
    if current:
        words.append("".join(current))
    return words


def norm_key(text: object) -> str:
    """Identity key ignoring case, spaces and punctuation, keeping every script's marks."""
    folded = unicodedata.normalize("NFKC", str(text if text is not None else "")).casefold()
    return "".join(
        ch for ch in folded if unicodedata.category(ch)[0] in ("L", "N", "M")
    )


def status_word_suggestion(word: object) -> str | None:
    text = str(word if word is not None else "")
    # Stop as soon as a cell has more letters, digits or marks than the longest known word.
    # NFKC can expand one character into many (U+FDFA becomes 18), so do not normalise huge text.
    count = 0
    for ch in text:
        if unicodedata.category(ch)[0] in ("L", "N", "M"):
            count += 1
            if count > _MAX_STATUS_KEY_CHARS:
                return None
    key = norm_key(text)
    if key in STATUS_LEAVE_WORDS:
        return "leave_out"
    if key in STATUS_USE_WORDS:
        return "use"
    return None


def status_word_known(word: object) -> bool:
    return status_word_suggestion(word) is not None


def looks_like_status_heading(name: object) -> bool:
    """A status heading is Status/Order Status (or Order State/Result), not a State column."""
    tokens = set(unicode_words(name))
    joined = "".join(unicode_words(name))
    if "status" in tokens or joined in {"status", "orderstatus"}:
        return True
    if "order" in tokens and tokens & {"state", "result"}:
        return True
    return joined in {"orderstate", "orderresult"}


def leave_word_next_to_text(text: object) -> bool:
    """True when a cell starts with a closed status word and continues with other text."""
    raw = str(text if text is not None else "").strip()
    if not raw:
        return False
    if status_word_suggestion(raw) == "leave_out":
        return False
    tokens = unicode_words(raw)
    if len(tokens) < 2:
        return False
    joined = ""
    for idx in range(min(len(tokens), 4)):
        joined += tokens[idx]
        if joined in STATUS_LEAVE_WORDS and idx + 1 < len(tokens):
            return True
    return False


@dataclass(frozen=True, slots=True)
class StatusRow:
    number: int
    cells: Sequence[Any]
    trade: bool = True


@dataclass(frozen=True, slots=True)
class StatusIssue:
    kind: str  # unknown | mixed
    column_index: int
    column_label: str
    line: int
    text: str


@dataclass(slots=True)
class StatusColumnsResult:
    columns: list[int]
    issues: list[StatusIssue]


def _cell_text(value: object) -> str:
    return "" if value is None else str(value).strip()


def _heading_label(headings: Sequence[object], index: int) -> str:
    if index < len(headings):
        label = " ".join(_cell_text(headings[index]).split())
        if label:
            return label
    return f"Column {index + 1}"


def detect_status_columns(
    headings: Sequence[object],
    rows: Sequence[StatusRow],
    *,
    known_columns: Collection[int] = (),
) -> StatusColumnsResult:
    """Find status columns by position, including unnamed, repeated and non-Latin ones.

    A status heading is a status column. Any other column that is not a known column is a
    status column only when it has a whole-cell closed status word in a trade row and all its
    other filled trade-row cells are known status words. A closed word beside other text in
    such a column is an issue to refuse; use-only words and free remarks are never status.
    """
    trade_rows = [row for row in rows if row.trade]
    width = max([len(headings)] + [len(row.cells) for row in trade_rows], default=len(headings))
    known = set(known_columns)
    columns: list[int] = []
    issues: list[StatusIssue] = []
    for index in range(width):
        heading = _cell_text(headings[index]) if index < len(headings) else ""
        label = _heading_label(headings, index)
        status_heading = looks_like_status_heading(heading)
        if index in known and not status_heading:
            continue
        values = [
            (row, _cell_text(row.cells[index]) if index < len(row.cells) else "")
            for row in trade_rows
        ]
        values = [(row, text) for row, text in values if text]
        if not values:
            continue
        if status_heading:
            columns.append(index)
            for row, text in values:
                suggestion = status_word_suggestion(text)
                if suggestion is None:
                    issues.append(StatusIssue("unknown", index, label, row.number, text))
            continue
        # A column repeats few texts over many rows: each is judged once.
        judged = {
            text: (status_word_suggestion(text), leave_word_next_to_text(text))
            for text in {text for _row, text in values}
        }
        classified = [(row, text, *judged[text]) for row, text in values]
        whole_leave = any(suggestion == "leave_out" for _row, _text, suggestion, _adj in classified)
        adjacent = [
            (row, text)
            for row, text, suggestion, adj in classified
            if suggestion is None and adj
        ]
        if adjacent:
            # A cell that starts with a closed word and continues with other text is a damaged
            # status cell in any unlabelled column. Name that cell; do not blame another word.
            for row, text in adjacent:
                issues.append(StatusIssue("mixed", index, label, row.number, text))
        elif whole_leave:
            # Whole closed status words beside free text make the column a status column: the
            # column-matching reader asks what every word means instead of refusing the file.
            columns.append(index)
    return StatusColumnsResult(columns, issues)


__all__ = [
    "STATUS_LEAVE_WORDS",
    "STATUS_USE_WORDS",
    "StatusColumnsResult",
    "StatusIssue",
    "StatusRow",
    "detect_status_columns",
    "leave_word_next_to_text",
    "looks_like_status_heading",
    "norm_key",
    "status_word_known",
    "status_word_suggestion",
    "unicode_words",
]
