"""Shared validation for investments and accounts whose value comes from the cash ledger."""

from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal

FIXED_DEPOSIT_KIND = "fixed_deposit"
SAVINGS_KIND = "savings_account"
BANK_LEDGER_KINDS = frozenset({FIXED_DEPOSIT_KIND, SAVINGS_KIND})
CASH_LEDGER_KINDS = BANK_LEDGER_KINDS | {"epf", "ppf"}


def is_summary_deposit(kind: str, metadata: Mapping[str, object]) -> bool:
    terms = metadata.get("fixed_deposit")
    return kind == FIXED_DEPOSIT_KIND and isinstance(terms, dict) and terms.get("tracking") == "summary"


def validate_bank_event(
    event_type: str, *, amount: Decimal, fees: Decimal, quantity: Decimal, price: Decimal,
    kind: str = FIXED_DEPOSIT_KIND, summary: bool = False,
) -> None:
    if summary:
        if kind != FIXED_DEPOSIT_KIND or event_type != "VALUATION":
            raise ValueError("A summary fixed deposit only accepts an as-of balance.")
        if amount < 0:
            raise ValueError("An as-of FD balance cannot be negative.")
    else:
        if event_type not in ("CONTRIBUTION", "INTEREST", "WITHDRAWAL"):
            asset = "Fixed deposits" if kind == FIXED_DEPOSIT_KIND else "Savings accounts"
            raise ValueError(f"{asset} support CONTRIBUTION, INTEREST credited to the account, and WITHDRAWAL.")
        if amount <= 0:
            asset = "fixed-deposit" if kind == FIXED_DEPOSIT_KIND else "savings-account"
            raise ValueError(f"Enter a {asset} amount greater than zero.")
    if quantity != 1 or price != 1:
        raise ValueError("Enter cash movements using quantity 1 and price 1.")
    if fees != 0:
        raise ValueError("A bank movement does not support a separate fee amount.")
