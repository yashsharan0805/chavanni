"""Shared rules for investments whose value comes from recorded cash movements."""

from __future__ import annotations

from decimal import Decimal

FIXED_DEPOSIT_KIND = "fixed_deposit"
CASH_LEDGER_KINDS = frozenset({"epf", "ppf", FIXED_DEPOSIT_KIND})


def validate_fixed_deposit_event(
    event_type: str, *, amount: Decimal, fees: Decimal, quantity: Decimal, price: Decimal
) -> None:
    """Accept only explicit INR movements, with one placeholder unit and no separate fees."""
    if event_type not in ("CONTRIBUTION", "INTEREST", "WITHDRAWAL"):
        raise ValueError(
            "Fixed deposits support CONTRIBUTION, INTEREST credited to the deposit, "
            "and WITHDRAWAL."
        )
    if amount <= 0:
        raise ValueError("Enter a fixed-deposit amount greater than zero.")
    if quantity != 1 or price != 1:
        raise ValueError("Enter fixed-deposit amounts using quantity 1 and price 1.")
    if fees != 0:
        raise ValueError("Fixed deposits do not support a separate fee amount.")
