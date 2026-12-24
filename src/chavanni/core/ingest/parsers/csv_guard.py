"""Safe CSV reading and guards for damaged quotation marks."""

from __future__ import annotations

import re
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass

from chavanni.core.ingest.models import IngestionError
from chavanni.core.ingest.parsers.status_columns import unicode_words
from chavanni.core.ledger.disclosure_rows import valid_isin

CSV_FIX_HELP = (
    "Open the file in Excel or LibreOffice, check that line, and save it as CSV or XLSX."
)
_EXCEL_TEXT_RE = re.compile(r'^="((?:[^"]|"")*)"$', re.DOTALL)


@dataclass(frozen=True, slots=True)
class CsvRecord:
    line: int
    cells: list[str]
    unquoted_quotes: tuple[int, ...] = ()


def normalize_heading_cell(cell: object) -> str:
    """A heading with a line break inside quotes becomes one spaced heading."""
    text = "" if cell is None else str(cell)
    if "\n" in text or "\r" in text:
        text = re.sub(r"[ \t]*[\r\n]+[ \t]*", " ", text).strip()
    return text


def normalize_heading_cells(cells: Sequence[object]) -> list[str]:
    return [normalize_heading_cell(cell) for cell in cells]


def _unwrap_excel_text(cell: str) -> str | None:
    """Excel's text cell form such as ="1001"; None when it is not a closed text formula."""
    match = _EXCEL_TEXT_RE.fullmatch(cell.strip())
    if match is None:
        return None
    return match.group(1).replace('""', '"')


def _parse_csv(text: str, delimiter: str, label: str) -> list[CsvRecord]:
    """Read CSV with narrow leniency: literal mid-cell quotes and spaces after a closing quote.

    A quote at the start of a cell opens a quoted cell. Text after its closing quote (apart from
    spaces before the next separator or line end), an unclosed quote at the end of a cell, and an
    extra quote at the start of a cell are refused with the file line and what to do.
    """
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    size = len(normalized)
    index = 0
    line = 1
    records: list[CsvRecord] = []

    def stray(cell_line: int) -> IngestionError:
        return IngestionError(
            f"{label} line {cell_line}: a stray quotation mark in a cell. {CSV_FIX_HELP}"
        )

    while index < size:
        line_end = normalized.find("\n", index)
        if line_end < 0:
            line_end = size
        if normalized.find('"', index, line_end) < 0:
            # A line without a quotation mark is one row: nothing in it can hide a separator.
            records.append(CsvRecord(line, normalized[index:line_end].split(delimiter)))
            index = line_end + 1
            line += 1
            continue
        record_line = line
        cells: list[str] = []
        quote_cells: list[int] = []
        while True:
            cell_line = line
            cell_index = len(cells)
            if index < size and normalized[index] == '"':
                quote_line = line
                index += 1
                buf: list[str] = []
                closed = False
                while index < size:
                    ch = normalized[index]
                    if ch == '"':
                        if index + 1 < size and normalized[index + 1] == '"':
                            buf.append('"')
                            index += 2
                            continue
                        look = index + 1
                        while look < size and normalized[look] in (" ", "\t"):
                            look += 1
                        if look >= size or normalized[look] in (delimiter, "\n"):
                            index = look
                            closed = True
                            break
                        raise IngestionError(
                            f"{label} line {line}: text after a closing quotation mark. "
                            f"{CSV_FIX_HELP}"
                        )
                    next_quote = normalized.find('"', index)
                    if next_quote < 0:
                        next_quote = size
                    plain = normalized[index:next_quote]
                    buf.append(plain)
                    line += plain.count("\n")
                    index = next_quote
                if not closed:
                    raise IngestionError(
                        f"{label} line {quote_line}: the quotation mark is not closed. "
                        f"{CSV_FIX_HELP}"
                    )
                cell = "".join(buf)
                unwrapped = _unwrap_excel_text(cell)
                if unwrapped is not None:
                    cell = unwrapped
                cells.append(cell)
            else:
                excel_cell = normalized.startswith('="', index)
                buf = []
                while index < size and normalized[index] not in (delimiter, "\n"):
                    ch = normalized[index]
                    if ch == '"':
                        before = "".join(buf)
                        if not before.strip():
                            raise stray(line)
                        if not excel_cell:
                            look = index + 1
                            while look < size and normalized[look] in (" ", "\t"):
                                look += 1
                            if look >= size or normalized[look] in (delimiter, "\n"):
                                # A quote at the end of an unquoted cell is an opening or closing
                                # quote mistake, never certain literal text.
                                raise stray(line)
                            quote_cells.append(cell_index)
                        buf.append('"')
                        index += 1
                        continue
                    buf.append(ch)
                    index += 1
                cell = "".join(buf)
                if excel_cell:
                    unwrapped = _unwrap_excel_text(cell)
                    if unwrapped is None:
                        raise IngestionError(
                            f"{label} line {cell_line}: the quotation mark is not closed. "
                            f"{CSV_FIX_HELP}"
                        )
                    cell = unwrapped
                cells.append(cell)

            if index < size and normalized[index] == delimiter:
                index += 1
                continue
            if index < size and normalized[index] == "\n":
                index += 1
                line += 1
            break
        records.append(CsvRecord(record_line, cells, tuple(sorted(set(quote_cells)))))
    return records


def read_csv_strict(text: str, delimiter: str, label: str) -> list[CsvRecord]:
    """Read CSV safely, reporting a quotation-mark error with its file line."""
    return _parse_csv(text, delimiter, label)


_DATE_HEADING_TOKENS = frozenset({"date", "time", "timestamp", "datetime", "day"})
_NUMBER_HEADING_TOKENS = frozenset(
    {
        "qty", "quantity", "units", "unit", "shares", "share", "price", "rate", "nav",
        "amount", "value", "total", "fees", "fee", "brokerage", "commission", "charges",
        "charge", "stt", "gst", "stamp", "sebi", "dp", "cgst", "sgst", "igst", "cess",
        "id", "no", "number", "ref", "reference", "code",
    }
)
_DATE_RE = re.compile(
    r"^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:$|[T ])|"
    r"\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$|"
    r"\d{1,2}[- /][A-Za-z]{3,9}[- /]\d{2,4}$|"
    r"[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{2,4}$)"
)
_PAN_RE = re.compile(r"^[A-Z]{5}[0-9]{4}[A-Z]$")
# The last character is a check digit, so a heading such as SECURITYNAME is not an ISIN.
_ISIN_RE = re.compile(r"^[A-Z]{2}[A-Z0-9]{9}[0-9]$")


def _looks_like_date(text: str) -> bool:
    stripped = text.strip()
    return bool(stripped) and bool(_DATE_RE.match(stripped))


def _looks_like_number(text: str) -> bool:
    stripped = text.strip()
    if not stripped:
        return False
    cleaned = re.sub(r"^[₹$]\s*", "", stripped).replace(",", "")
    if re.fullmatch(r"\(?[+-]?\d+(?:\.\d+)?\)?", cleaned):
        return True
    return bool(re.fullmatch(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)%", stripped))


_STRICT_HEADING_TOKENS = frozenset(
    {
        "date", "dates", "time", "timestamp", "datetime", "day",
        "qty", "quantity", "quantities", "units", "unit", "shares", "share",
        "price", "prices", "rate", "rates", "nav", "amount", "amounts", "amt", "value",
        "values", "total", "fees", "fee", "brokerage", "commission", "charges", "charge",
        "stt", "gst", "stamp", "sebi", "dp", "cgst", "sgst", "igst", "cess", "expense",
        "expenses", "id", "ids", "no", "number", "numbers", "ref", "reference", "code",
        "codes", "type", "types", "side", "action", "buysell", "transactiontype",
        "ordertype", "ticker", "tradingsymbol", "symbol", "scripcode", "script",
        "account", "accounts", "folio", "folios", "accountno", "demat", "clientid",
        "pran", "kind", "exchange", "series", "status", "segment", "isin", "pan",
    }
)


def heading_column_is_strict(heading: object) -> bool:
    """A heading that names a code, date, number, type, status, account or id column."""
    tokens = unicode_words(heading)
    joined = "".join(tokens)
    if any(token in _STRICT_HEADING_TOKENS for token in tokens):
        return True
    return joined in {"buysell", "transactiontype", "ordertype", "clientid", "tradingsymbol"}


def _heading_kind(heading: object) -> str | None:
    tokens = unicode_words(heading)
    token_set = set(tokens)
    if token_set & _DATE_HEADING_TOKENS:
        return "date"
    if token_set & _NUMBER_HEADING_TOKENS:
        return "number"
    return None


def _row_like_line_offsets(
    cell: object, heading_cells: Sequence[object], delimiter: str = ","
) -> list[int]:
    """Offsets of lines inside a quoted cell shaped like a data row of this table."""
    if not isinstance(cell, str) or ("\n" not in cell and "\r" not in cell):
        return []
    header = [str(h) if h is not None else "" for h in heading_cells]
    if len(header) < 2:
        return []
    kinds = [_heading_kind(h) for h in header]
    if not any(kinds):
        return []
    text = cell.replace("\r\n", "\n").replace("\r", "\n")
    offsets: list[int] = []
    for offset, text_line in enumerate(text.split("\n")):
        if not text_line.strip():
            continue
        parts = [part.strip() for part in text_line.split(delimiter)]
        if len(parts) < 2 or sum(1 for part in parts if part) < 2:
            continue
        matched = False
        for part, kind in zip(parts, kinds, strict=False):
            if not part:
                continue
            if (
                _PAN_RE.match(part)
                or _ISIN_RE.match(part)
                or (kind == "date" and _looks_like_date(part))
                or (kind == "number" and _looks_like_number(part))
                or _looks_like_date(part)
            ):
                matched = True
                break
        if matched:
            offsets.append(offset)
    return offsets


def cell_has_row_like_lines(
    cell: object, heading_cells: Sequence[object], delimiter: str = ","
) -> bool:
    """True when a quoted cell holds a line shaped like a data row with a date or a number."""
    return bool(_row_like_line_offsets(cell, heading_cells, delimiter))


def _short_row_looks_like_merged_data(
    texts: Sequence[str],
    heading_cells: Sequence[object],
    delimiter: str = ",",
) -> bool:
    """A short footer row is damaged only if a cell holds a whole row or several data fields."""
    if not any(delimiter in cell or "\n" in cell or "\r" in cell for cell in texts):
        return False
    parts: list[str] = []
    for cell in texts:
        normalized = cell.replace("\r\n", "\n").replace("\r", "\n")
        for line in normalized.split("\n"):
            parts.extend(line.split(delimiter))
    stripped = [part.strip() for part in parts]
    if any(
        part and (_ISIN_RE.fullmatch(part) or _PAN_RE.fullmatch(part))
        for part in stripped
    ):
        return True
    header = [str(h) if h is not None else "" for h in heading_cells]
    if len(stripped) != len(header):
        return False
    kinds = [_heading_kind(h) for h in header]
    has_date = any(
        part and kind == "date" and _looks_like_date(part)
        for part, kind in zip(stripped, kinds, strict=False)
    )
    has_number = any(
        part and kind == "number" and _looks_like_number(part)
        for part, kind in zip(stripped, kinds, strict=False)
    )
    if has_date and has_number:
        return True
    if any(part and _looks_like_date(part) for part in stripped) and has_number:
        return True
    return False


def _row_parts(row: object) -> tuple[int, list[object], tuple[int, ...]]:
    if isinstance(row, CsvRecord):
        return row.line, list(row.cells), row.unquoted_quotes
    if hasattr(row, "cells"):
        cells = list(row.cells)
        line = getattr(row, "line", None)
        if line is None:
            line = getattr(row, "row_number", 0)
        quotes = getattr(row, "unquoted_quotes", ())
        if isinstance(quotes, str):
            quotes = ()
        return int(line), cells, tuple(quotes)
    values = list(row)  # type: ignore[arg-type]
    if len(values) >= 3:
        return int(values[0]), list(values[1]), tuple(values[2] or ())
    return int(values[0]), list(values[1]), ()


def validate_unquoted_quotes(
    heading_cells: Sequence[object],
    rows: Iterable[object],
    *,
    label: str,
    strict_columns: Collection[int] | None = None,
    row_word: str = "line",
) -> None:
    """Refuse a literal unquoted quote in a strict (used/number/code) column."""
    for row in rows:
        line, cells, quote_cells = _row_parts(row)
        for idx in quote_cells:
            if strict_columns is not None and idx not in strict_columns:
                continue
            if 0 <= idx < len(heading_cells):
                heading = normalize_heading_cell(heading_cells[idx]).strip()
                where = f" in column {heading!r}" if heading else f" in column {idx + 1}"
            else:
                where = f" in column {idx + 1}"
            raise IngestionError(
                f"{label} {row_word} {line}: a stray quotation mark in a cell{where}. "
                f"{CSV_FIX_HELP}"
            )


def _is_data_value(text: str) -> bool:
    return bool(
        _looks_like_date(text)
        or _looks_like_number(text)
        or _PAN_RE.fullmatch(text.strip())
        or _ISIN_RE.fullmatch(text.strip())
    )


def _heading_multiline_bad_offset(
    heading_texts: Sequence[str], idx: int, delimiter: str
) -> int | None:
    """The first wrapped line of a heading that holds a data row or the start of one.

    A line with one date or number is an ordinary heading ("Value as on 31-03-2025"), unless the
    heading cells after it hold data too: then the rest of a row is there.
    """
    text = heading_texts[idx].replace("\r\n", "\n").replace("\r", "\n")
    data_follows = any(_is_data_value(cell) for cell in heading_texts[idx + 1 :])
    for offset, line in enumerate(text.split("\n")):
        parts = [piece.strip() for piece in line.split(delimiter)]
        if (len(parts) > 1 or data_follows) and any(part and _is_data_value(part) for part in parts):
            return offset
    return None


def _heading_swallowed_next_row(
    heading_texts: Sequence[str], idx: int, delimiter: str, rows: Sequence[object]
) -> bool:
    """A damaged quotation mark joined this heading to the first cell of the next row.

    The rest of that row then follows as headings. Put back together, it is told from real date or
    year headings ("31-03-2025", "2025") by the rows below: its dates stand where theirs do, and it
    has a quantity or an ISIN too. Rows as wide as the heading row show that its columns are real.
    """
    text = heading_texts[idx].replace("\r\n", "\n").replace("\r", "\n")
    wrapped = text.split("\n")[1:]
    if not any(line.strip() for line in wrapped):
        return False
    below = [
        ["" if cell is None else str(cell).strip() for cell in _row_parts(row)[1]] for row in rows
    ]
    if any(len(cells) >= len(heading_texts) for cells in below):
        return False
    joined = [
        cell.strip()
        for cell in [*"\n".join(wrapped).split(delimiter), *heading_texts[idx + 1 :]]
    ]
    if any(valid_isin(cell) or _PAN_RE.fullmatch(cell) for cell in joined):
        return True
    dates = {col for col, cell in enumerate(joined) if _looks_like_date(cell)}
    has_number = any(_looks_like_number(cell) for cell in joined)
    dated_rows = [cells for cells in below if any(map(_looks_like_date, cells))]
    if not dated_rows:
        return has_number and sum(map(_is_data_value, joined)) >= 2
    date_columns = [
        {col for col, cell in enumerate(cells) if _looks_like_date(cell)} for cells in dated_rows
    ]
    if not dates or not dates <= set.union(*date_columns):
        return False
    always_dates = set.intersection(*date_columns) - dates
    if any(col < len(joined) and joined[col] for col in always_dates):
        return False
    return has_number or any(len(cells) == len(joined) for cells in dated_rows)


def validate_csv_rows(
    heading_cells: Sequence[object],
    rows: Iterable[object],
    *,
    label: str,
    delimiter: str = ",",
    heading_line: int | None = None,
    heading_quote_cells: Collection[int] = (),
    strict_columns: Collection[int] | None = None,
    row_word: str = "line",
) -> None:
    width = len(heading_cells)
    rows = list(rows)
    if heading_line is not None:
        heading_texts = ["" if cell is None else str(cell) for cell in heading_cells]
        for idx in sorted(heading_quote_cells):
            heading = normalize_heading_cell(
                heading_texts[idx] if 0 <= idx < len(heading_texts) else ""
            ).strip()
            where = f" in column {heading!r}" if heading else f" in column {idx + 1}"
            raise IngestionError(
                f"{label} {row_word} {heading_line}: a stray quotation mark in a cell{where}. "
                f"{CSV_FIX_HELP}"
            )
        for idx, cell in enumerate(heading_texts):
            if "\n" in cell or "\r" in cell:
                # A heading may wrap ("Net\nAmount", "Amount\n(Rs.)"); a data row swallowed into
                # the heading is refused. Escaped quotes in a quoted heading are fine.
                bad_offset = _heading_multiline_bad_offset(heading_texts, idx, delimiter)
                if bad_offset is not None:
                    found_line = heading_line + bad_offset
                    raise IngestionError(
                        f"{label} {row_word} {found_line}: a quoted cell spans lines and looks "
                        f"like it contains more rows of this table. {CSV_FIX_HELP}"
                    )
                offsets = _row_like_line_offsets(cell, heading_cells, delimiter)
                if offsets:
                    found_line = heading_line + offsets[0]
                    raise IngestionError(
                        f"{label} {row_word} {found_line}: a quoted cell spans lines and looks "
                        f"like it contains more rows of this table. {CSV_FIX_HELP}"
                    )
                if _heading_swallowed_next_row(heading_texts, idx, delimiter, rows):
                    name = cell.replace("\r", "\n").split("\n")[0].strip()
                    where = f"the heading {name!r}" if name else f"heading {idx + 1}"
                    raise IngestionError(
                        f"{label} {row_word} {heading_line}: a damaged quotation mark in the "
                        f"heading row joins {where} to the next row, so that row would be lost. "
                        f"{CSV_FIX_HELP}"
                    )
            offsets = _row_like_line_offsets(cell, heading_cells, delimiter)
            if offsets:
                found_line = heading_line + offsets[0]
                raise IngestionError(
                    f"{label} {row_word} {found_line}: a quoted cell spans lines and looks like "
                    f"it contains more rows of this table. {CSV_FIX_HELP}"
                )
    for row in rows:
        line, raw_cells, quote_cells = _row_parts(row)
        texts = ["" if cell is None else str(cell) for cell in raw_cells]
        if width > 0 and any(cell.strip() for cell in texts[width:]):
            raise IngestionError(
                f"{label} {row_word} {line}: this row has more filled cells than the heading row. "
                f"{CSV_FIX_HELP}"
            )
        for idx in quote_cells:
            if strict_columns is not None and idx not in strict_columns:
                continue
            if 0 <= idx < len(heading_cells):
                heading = normalize_heading_cell(heading_cells[idx]).strip()
                where = f" in column {heading!r}" if heading else f" in column {idx + 1}"
            else:
                where = f" in column {idx + 1}"
            raise IngestionError(
                f"{label} {row_word} {line}: a stray quotation mark in a cell{where}. "
                f"{CSV_FIX_HELP}"
            )
        if (
            width > 0
            and len(texts) < width
            and _short_row_looks_like_merged_data(texts, heading_cells, delimiter)
        ):
            raise IngestionError(
                f"{label} {row_word} {line}: this row has fewer cells than the heading row. "
                f"{CSV_FIX_HELP}"
            )
        for cell in texts:
            if "\n" not in cell and "\r" not in cell:
                continue
            offsets = _row_like_line_offsets(cell, heading_cells, delimiter)
            if offsets:
                found_line = line + offsets[0]
                raise IngestionError(
                    f"{label} {row_word} {found_line}: a quoted cell spans lines and looks like "
                    f"it contains more rows of this table. {CSV_FIX_HELP}"
                )


__all__ = [
    "CSV_FIX_HELP",
    "CsvRecord",
    "cell_has_row_like_lines",
    "heading_column_is_strict",
    "normalize_heading_cell",
    "normalize_heading_cells",
    "read_csv_strict",
    "validate_csv_rows",
    "validate_unquoted_quotes",
]
