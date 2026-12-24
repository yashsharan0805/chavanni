"""When a file's name for a share is better than the stored one."""

from __future__ import annotations

import re
from collections.abc import Iterable

NAMED_BY_TICKER_KINDS = frozenset({"equity", "etf", "sgb"})

# Compared without case, spaces or punctuation, so "N/A", "n.a." and "--" are covered.
_PLACEHOLDERS = frozenset(
    {
        "", "NA", "NAN", "NIL", "NONE", "NULL", "TBD", "UNKNOWN", "UNNAMED", "NOTAVAILABLE",
        "NOTAPPLICABLE", "NAMENOTAVAILABLE", "SECURITY", "INSTRUMENT",
    }
)


def _symbol(value: object) -> str:
    text = str(value or "").strip().upper()
    for suffix in (".NS", ".BO"):
        text = text.removesuffix(suffix)
    return re.sub(r"[\s-]+(?:EQ|BE)$", "", text)


def _is_real_name(name: str, codes: set[str]) -> bool:
    """False for an empty or placeholder name, a ticker, an ISIN, a number or "Security INE..."."""
    text = _symbol(name)
    if text in codes or not any(ch.isalpha() for ch in text):
        return False
    for code in codes:
        if len(code) == 12:  # an ISIN
            text = text.replace(code, " ")
    return "".join(ch for ch in text if ch.isalnum()) not in _PLACEHOLDERS


def fuller_name(kind: str, stored: str | None, incoming: str | None, codes: Iterable[object]) -> str | None:
    """`incoming`, when it is a real name and the stored one is only a ticker or a placeholder.

    The exchange price list has no company names, so it stores the ticker. `codes` are the share's
    tickers and ISINs. A stored real name is always kept.
    """
    if kind not in NAMED_BY_TICKER_KINDS:
        return None
    known = {_symbol(code) for code in codes} - {""}
    new_name = " ".join(str(incoming or "").split())
    if _is_real_name(str(stored or ""), known) or not _is_real_name(new_name, known):
        return None
    return new_name
