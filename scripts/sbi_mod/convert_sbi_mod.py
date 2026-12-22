#!/usr/bin/env python3
"""Convert a locally exported SBI Multi Option Deposit statement to Chavanni FD CSV."""

from __future__ import annotations

import argparse
import csv
import os
import re
import tempfile
from collections.abc import Iterable
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

COLUMNS = (
    "account",
    "pan",
    "kind",
    "name",
    "event_type",
    "trade_date",
    "amount",
    "fd_reference",
    "institution",
)
SBI_COLUMNS = ("post date", "value date", "description", "debit", "credit", "balance")
ZERO = Decimal("0")
AMOUNT = re.compile(r"(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d{1,2})?", re.ASCII)
TYPES = {
    "DEP TFR": ("credit", "CONTRIBUTION"),
    "INTEREST CREDIT": ("credit", "INTEREST"),
    "NPB WDL": ("debit", "WITHDRAWAL"),
    "WDL TFR": ("debit", "WITHDRAWAL"),
}


class ConversionError(ValueError):
    """Safe diagnostic without statement values."""


def cell(value: object) -> str:
    return "" if value is None else str(value).strip()


def label(value: object) -> str:
    return " ".join(cell(value).casefold().split()).rstrip(":")


def money(value: object, row: int, field: str, *, blank: bool = False) -> Decimal:
    value = cell(value)
    if blank and not value:
        return ZERO
    if not AMOUNT.fullmatch(value):
        raise ConversionError(
            f"Row {row}: invalid {field}. Use a non-negative rupee amount with at most two decimals."
        )
    amount = Decimal(value.replace(",", ""))
    if amount > Decimal("999999999999999.99"):
        raise ConversionError(f"Row {row}: {field} is outside the supported amount range.")
    return amount


def statement_date(value: object, row: int, field: str) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    for shape, pattern in (
        (r"\d{2}-\d{2}-\d{4}", "%d-%m-%Y"),
        (r"\d{2}/\d{2}/\d{4}", "%d/%m/%Y"),
        (r"\d{4}-\d{2}-\d{2}", "%Y-%m-%d"),
    ):
        if re.fullmatch(shape, cell(value)):
            try:
                return datetime.strptime(cell(value), pattern).date()
            except ValueError:
                break
    raise ConversionError(f"Row {row}: invalid {field}.")


def movement(description: str, row: int) -> tuple[str, str]:
    for prefix, rule in TYPES.items():
        if description == prefix:
            return rule
        if prefix == "INTEREST CREDIT" or not re.match(
            rf"^{re.escape(prefix)}[\s:/-]", description
        ):
            continue
        suffix = description[len(prefix) :].strip(" :/-")
        if (
            re.fullmatch(r"[A-Z0-9 /.-]+", suffix)
            and re.search(r"[0-9]", suffix)
            and not re.search(r"\b(?:REVERS(?:E|AL|ED)|ADJUSTMENT|INTEREST|MATURITY)\b", suffix)
        ):
            return rule
    raise ConversionError(
        f"Row {row}: unknown or ambiguous transaction description. Review the statement."
    )


def convert(
    rows: Iterable[Iterable[object]],
    *,
    opening: Decimal | None = None,
    date_field: str = "post date",
) -> list[tuple[str, date, Decimal]]:
    records = [list(row) for row in rows]
    header = None
    for i, row in enumerate(records):
        names = [label(c) for c in row]
        if set(SBI_COLUMNS) <= set(names):
            if any(names.count(key) != 1 for key in SBI_COLUMNS):
                raise ConversionError(f"Row {i + 1}: transaction header has duplicate columns.")
            header = i, {key: names.index(key) for key in SBI_COLUMNS}
            break
    if header is None:
        raise ConversionError(
            "No SBI transaction header with Post Date, Value Date, Description, Debit, Credit and Balance."
        )
    header_idx, columns = header
    expected = ZERO if opening is None else opening
    opening_seen = False
    transactions = []
    previous = None
    credits = debits = ZERO
    for i in range(header_idx + 1, len(records)):
        row = records[i]
        line = i + 1
        if not any(cell(c) for c in row):
            continue
        if row and label(row[0]) == "statement summary":
            check_summary(
                records[i + 1 :],
                line,
                expected - credits + debits,
                debits,
                credits,
                expected,
                columns,
            )
            break
        if len(row) <= max(columns.values()):
            raise ConversionError(f"Row {line}: incomplete transaction row.")
        fields = {key: row[index] for key, index in columns.items()}
        description = " ".join(cell(fields["description"]).upper().split())
        debit = money(fields["debit"], line, "debit", blank=True)
        credit = money(fields["credit"], line, "credit", blank=True)
        balance = money(fields["balance"], line, "balance")
        if description in ("BROUGHT FORWARD", "OPENING BALANCE"):
            if (
                opening_seen
                or transactions
                or debit
                or credit
                or cell(fields["post date"])
                or cell(fields["value date"])
            ):
                raise ConversionError(f"Row {line}: unexpected opening-balance row.")
            opening_seen = True
            if balance != expected:
                if opening is None:
                    raise ConversionError(
                        f"Row {line}: nonzero opening balance. Verify prior FD history and supply --opening-balance."
                    )
                raise ConversionError(
                    f"Row {line}: opening balance does not match --opening-balance."
                )
            continue
        dates = {key: statement_date(fields[key], line, key) for key in ("post date", "value date")}
        day = dates[date_field]
        if previous is not None and day < previous:
            raise ConversionError(
                f"Row {line}: dates run backwards. Export in chronological order."
            )
        previous = day
        direction, event = movement(description, line)
        if (direction == "credit" and (credit <= ZERO or debit)) or (
            direction == "debit" and (debit <= ZERO or credit)
        ):
            raise ConversionError(
                f"Row {line}: debit/credit is ambiguous or conflicts with the transaction description."
            )
        expected += credit - debit
        if expected != balance:
            raise ConversionError(
                f"Row {line}: running balance mismatch. Check the opening balance and missing or changed rows."
            )
        credits += credit
        debits += debit
        transactions.append((event, day, credit or debit))
    if not transactions:
        raise ConversionError("No dated SBI transactions found.")
    return transactions


def check_summary(
    footer: list[list[object]],
    start_line: int,
    opening: Decimal,
    debit: Decimal,
    credit: Decimal,
    balance: Decimal,
    transaction_columns: dict[str, int],
) -> None:
    rows = [(start_line + i + 1, row) for i, row in enumerate(footer) if any(cell(c) for c in row)]
    if len(rows) < 2:
        raise ConversionError(f"Row {start_line}: statement summary is incomplete.")
    label_line, names = rows[0]
    normalized = [label(c) for c in names]
    columns = (
        ("brought forward", "opening balance"),
        ("total debits", "total debit", "total withdrawals"),
        ("total credits", "total credit", "total deposits"),
        ("closing balance",),
    )
    positions = [
        next((j for j, name in enumerate(normalized) if name in aliases), -1) for aliases in columns
    ]
    line, values = rows[1]
    if -1 in positions or len(values) <= max(positions):
        raise ConversionError(f"Row {label_line}: unrecognized SBI statement summary columns.")
    reported = tuple(
        money(values[j], line, aliases[0]) for j, aliases in zip(positions, columns, strict=True)
    )
    if reported != (opening, debit, credit, balance):
        raise ConversionError(
            f"Row {line}: statement summary totals do not reconcile with the transaction rows."
        )
    for footer_line, row in rows[2:]:
        if any(
            index < len(row) and AMOUNT.fullmatch(cell(row[index]))
            for key, index in transaction_columns.items()
            if key in {"debit", "credit", "balance"}
        ) or any(
            index < len(row)
            and re.match(r"^[0-9]{2,4}[-/][0-9]{2}[-/][0-9]{2,4}$", cell(row[index]))
            for key, index in transaction_columns.items()
            if key in {"post date", "value date"}
        ):
            raise ConversionError(
                f"Row {footer_line}: unexpected transaction data after the statement summary."
            )


def read_rows(path: Path, sheet: str | None) -> Iterable[Iterable[object]]:
    suffix = path.suffix.lower()
    if suffix == ".csv":
        if sheet:
            raise ConversionError("--sheet applies only to XLSX.")
        with path.open(encoding="utf-8-sig", newline="") as stream:
            yield from csv.reader(stream, strict=True)
    elif suffix == ".xlsx":
        try:
            from openpyxl import load_workbook
        except ImportError:
            raise ConversionError(
                "XLSX requires openpyxl. Use a CSV export or run in Chavanni's Python environment."
            ) from None
        try:
            workbook = load_workbook(path, read_only=True, data_only=True)
        except Exception:
            raise ConversionError(
                "Could not open XLSX. Export an unlocked CSV or XLSX locally."
            ) from None
        try:
            if sheet is None and len(workbook.sheetnames) != 1:
                raise ConversionError("XLSX has multiple worksheets. Select one with --sheet.")
            if sheet is not None and sheet not in workbook.sheetnames:
                raise ConversionError("The selected worksheet was not found.")
            yield from workbook[sheet or workbook.sheetnames[0]].iter_rows(values_only=True)
        finally:
            workbook.close()
    else:
        raise ConversionError("Expected a locally exported .csv or .xlsx file.")


def write_output(path: Path, rows: Iterable[Iterable[object]]) -> None:
    # Publish only a complete file, with owner-only permissions and without overwriting.
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", newline="", dir=path.parent
    ) as stream:
        writer = csv.writer(stream)
        writer.writerow(COLUMNS)
        writer.writerows(rows)
        stream.flush()
        os.link(stream.name, path)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("statement", type=Path)
    parser.add_argument("output", type=Path)
    for key in ("account", "pan", "name", "fd-reference"):
        parser.add_argument("--" + key, required=True)
    parser.add_argument("--institution", default="")
    parser.add_argument(
        "--opening-balance", help="Verified prior ledger balance for a partial statement."
    )
    parser.add_argument("--date-field", default="post", choices=("post", "value"))
    parser.add_argument("--sheet")
    args = parser.parse_args(argv)
    account, name, institution = (
        value.strip() for value in (args.account, args.name, args.institution)
    )
    pan = args.pan.strip().upper()
    reference = "".join(args.fd_reference.split()).upper()
    if (
        not account
        or not name
        or max(map(len, (account, name, institution))) > 100
        or any(ord(c) < 32 for c in account + name + institution)
        or not re.fullmatch(r"[A-Z]{5}[0-9]{4}[A-Z]", pan)
        or not re.fullmatch(r"(?=.{1,64}$)(?=.*[A-Z0-9])[A-Z0-9/.-]+", reference)
    ):
        parser.error("Enter valid account, owner PAN, deposit name and FD reference.")
    if args.output.suffix.lower() != ".csv":
        parser.error("The output filename must end in .csv.")
    try:
        opening = (
            money(args.opening_balance, 0, "opening balance")
            if args.opening_balance is not None
            else None
        )
        transactions = convert(
            read_rows(args.statement, args.sheet),
            opening=opening,
            date_field=args.date_field + " date",
        )
        write_output(
            args.output,
            (
                (
                    account,
                    pan,
                    "fixed_deposit",
                    name,
                    event,
                    day.isoformat(),
                    format(amount, "f"),
                    reference,
                    institution,
                )
                for event, day, amount in transactions
            ),
        )
    except ConversionError as exc:
        parser.exit(2, f"Conversion failed: {exc}\n")
    except FileExistsError:
        parser.exit(2, "Conversion failed: output file already exists. Choose a new name.\n")
    except (OSError, csv.Error, UnicodeError):
        parser.exit(
            2,
            "Conversion failed: could not read the statement or write the CSV. Check the file, encoding and output folder.\n",
        )
    print(f"Converted {len(transactions)} transactions. Running balances reconciled.")


if __name__ == "__main__":
    main()
