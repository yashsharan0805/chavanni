"""Universal Chavanni CSV parser for Indian stocks, MFs, SGB, EPF, PPF, and opening lots."""

from __future__ import annotations

from chavanni.core.export_format import (
    LEDGER_CSV_SPREADSHEET_MESSAGE,
    looks_like_exported_ledger_csv,
)
from chavanni.core.ingest.models import (
    MAX_FIELD_CHARS,
    IngestionError,
    ParsedStatement,
)
from chavanni.core.ingest.parsers.csv_guard import (
    normalize_heading_cells,
    read_csv_strict,
    validate_csv_rows,
)
from chavanni.core.ingest.parsers.interface import Detection, Parser
from chavanni.core.ingest.statement_schema import (
    ALLOWED_EVENT_KEYS,
    ALLOWED_EVENT_TYPES,
    ALLOWED_KINDS,
    FD_SUMMARY_FIELD_SPECS,
    build_parsed_statement,
)
from chavanni.core.ledger.cash import FIXED_DEPOSIT_KIND

PARSER_VERSION = "chavanni-csv-v7"
FD_SUMMARY_SOURCE = "fd_summary_csv"
LEGACY_FD_SUMMARY_REQUIRED = {"account", "pan", "name", "as_of", "balance"}
LEGACY_FD_SUMMARY_COLUMNS = LEGACY_FD_SUMMARY_REQUIRED | {
    "fd_reference", "institution", *(spec.name for spec in FD_SUMMARY_FIELD_SPECS),
}


def parse_chavanni_csv(data: bytes, *, require_summary: bool = False) -> ParsedStatement:
    """Parse universal Chavanni CSV (account,pan,kind,isin,ticker,name,event_type,trade_date,quantity,price,amount,fees)."""
    if looks_like_exported_ledger_csv(data):
        raise IngestionError(LEDGER_CSV_SPREADSHEET_MESSAGE)
    try:
        text = data.decode("utf-8-sig", errors="strict")
    except UnicodeDecodeError as exc:
        raise IngestionError("Chavanni CSV is not valid UTF-8 text.") from exc
    records = read_csv_strict(text, ",", "Chavanni CSV")
    if not records:
        raise IngestionError("Chavanni CSV is empty or missing a header row.")
    raw_header_original = [str(h) for h in records[0].cells]
    if not raw_header_original or not any(h.strip() for h in raw_header_original):
        raise IngestionError("Chavanni CSV is empty or missing a header row.")
    raw_header = normalize_heading_cells(raw_header_original)
    data_records = records[1:]
    fieldnames = [h.strip().lower() for h in raw_header]
    headers = {h for h in fieldnames if h}
    if "format_version" in headers:
        raise IngestionError(LEDGER_CSV_SPREADSHEET_MESSAGE)
    legacy_summary = require_summary or bool(headers & {"as_of", "balance"} and "trade_date" not in headers)
    if legacy_summary and (LEGACY_FD_SUMMARY_REQUIRED - headers or headers - LEGACY_FD_SUMMARY_COLUMNS):
        raise IngestionError(
            "Legacy FD summary CSV needs account, pan, name, as_of and balance. "
            "For new files, use the Chavanni CSV template."
        )
    if not legacy_summary and "trade_date" not in headers:
        raise IngestionError("Chavanni CSV missing required 'trade_date' column.")
    if not (headers & {"name", "ticker", "isin"}):
        raise IngestionError("Chavanni CSV must contain at least one of 'name', 'ticker', or 'isin'.")
    used_fields = LEGACY_FD_SUMMARY_COLUMNS if legacy_summary else ALLOWED_EVENT_KEYS
    strict_columns = {idx for idx, name in enumerate(fieldnames) if name in used_fields and name != "name"}
    validate_csv_rows(
        raw_header_original,
        data_records,
        label="Chavanni CSV",
        delimiter=",",
        heading_line=records[0].line,
        heading_quote_cells=records[0].unquoted_quotes,
        strict_columns=strict_columns,
    )

    name_columns = {idx for idx, name in enumerate(fieldnames) if name == "name"}
    quoted_name_rows = {
        record.line for record in data_records if name_columns.intersection(record.unquoted_quotes)
    }
    parsed_rows: list[dict[str, str]] = []
    row_numbers: list[int] = []
    for record in data_records:
        row_num = record.line
        cells = record.cells
        if not cells or not any(str(cell).strip() for cell in cells):
            continue
        if len(cells) < len(fieldnames):
            raise IngestionError(
                f"Chavanni CSV line {row_num}: has fewer columns than the header."
            )
        if len(cells) > len(fieldnames):
            raise IngestionError(
                f"Chavanni CSV line {row_num}: has more columns than the header."
            )
        row = {
            fieldnames[idx]: str(cell or "").strip()
            for idx, cell in enumerate(cells)
            if fieldnames[idx]
        }
        if not any(row.values()):
            continue
        for field_name in ("name", "ticker", "account", "institution", "pran"):
            if len(row.get(field_name) or "") > MAX_FIELD_CHARS:
                raise IngestionError(
                    f"Chavanni CSV line {row_num}: {field_name} has more than "
                    f"{MAX_FIELD_CHARS} characters. Correct it and try again."
                )
        if legacy_summary:
            if any(not row.get(field) for field in LEGACY_FD_SUMMARY_REQUIRED):
                raise IngestionError(
                    f"FD summary CSV line {row_num}: fill in account, pan, name, as_of and balance."
                )
            row.update(kind=FIXED_DEPOSIT_KIND, event_type="VALUATION",
                       trade_date=row["as_of"], amount=row["balance"])
        parsed_rows.append(row)
        row_numbers.append(row_num)

    return build_parsed_statement(
        parsed_rows,
        source_kind="chavanni_csv",
        parser_version=PARSER_VERSION,
        strict_decimal_strings=False,
        row_numbers=row_numbers,
        quoted_name_rows=quoted_name_rows,
        error_prefix=lambda idx, _field: f"Chavanni CSV line {row_numbers[idx]}",
        empty_warning="Chavanni CSV contained no transaction rows.",
        description_prefix="CSV",
    )


NAME = "chavanni_csv"


def detect(data: bytes, filename: str, source_kind: str | None = None) -> Detection | None:
    if source_kind is not None:
        if source_kind in (NAME, FD_SUMMARY_SOURCE):
            return Detection(NAME, f"source_kind is '{source_kind}'", 1.0)
        return None
    lower = filename.lower()
    if lower.endswith(".csv") or lower.endswith(".txt"):
        return Detection(NAME, "CSV/text file fallback", 0.2)
    return None


def parse(
    data: bytes,
    filename: str | None = None,
    password: str | None = None,
    source_kind: str | None = None,
) -> ParsedStatement:
    return parse_chavanni_csv(data, require_summary=source_kind == FD_SUMMARY_SOURCE)


PARSER = Parser(NAME, detect, parse)

__all__ = [
    "ALLOWED_EVENT_TYPES",
    "ALLOWED_KINDS",
    "NAME",
    "PARSER",
    "PARSER_VERSION",
    "detect",
    "parse",
    "parse_chavanni_csv",
]
