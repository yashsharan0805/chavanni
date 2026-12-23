"""Broker recipe TOML schema, validation, and exact heading signatures (issue #211)."""

from __future__ import annotations

import hashlib
import re
import tomllib
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from chavanni.core.ingest.models import AppliedRecipe, IngestionError
from chavanni.core.ingest.parsers.mapped_columns import (
    ALLOWED_MEANINGS,
    FIELDS,
    SINGLE_FIELDS,
    TYPE_SOURCES,
    _type_word_restricted,
)
from chavanni.core.ingest.parsers.status_columns import (
    status_word_suggestion as _status_word_suggestion,
)
from chavanni.core.log_redaction import _PAN_SHAPED

RECIPE_SCHEMA_VERSION = 1
MAX_RECIPE_BYTES = 64 * 1024
RECIPE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,63}$")
PAN_SHAPED_RE = _PAN_SHAPED

ALLOWED_TOP_LEVEL_KEYS: frozenset[str] = frozenset(
    {
        "schema_version",
        "id",
        "name",
        "broker",
        "report_name",
        "status",
        "file_kind",
        "sheet",
        "kind",
        "default_account",
        "download_hint",
        "columns",
        "fields",
        "date_order",
        "type_source",
        "amount_basis",
        "charges_are_credits",
        "words",
        "status_words",
    }
)
FILE_KIND_MAP: dict[str, str] = {"csv": "csv", "xlsx": "excel"}
ALLOWED_BUNDLED_STATUSES: frozenset[str] = frozenset({"community", "confirmed"})
ALLOWED_USER_STATUSES: frozenset[str] = frozenset({"community", "confirmed", "unverified"})
ALLOWED_KINDS: frozenset[str] = frozenset({"shares_etf", "mutual_fund"})
ALLOWED_DATE_ORDERS: frozenset[str] = frozenset({"dmy", "mdy"})
ALLOWED_AMOUNT_BASES: frozenset[str] = frozenset({"before_charges", "after_charges"})
ALLOWED_FIELDS: frozenset[str] = frozenset(FIELDS) | {"ignore"}
ALLOWED_STATUS_MEANINGS: frozenset[str] = frozenset({"use", "leave_out"})


class RecipeValidationError(IngestionError):
    """Raised when a broker recipe TOML fails schema or safety validation."""


def normalize_raw_heading(cell: str) -> str:
    """Normalize only UTF-8 BOM and embedded line breaks, preserving exact case/whitespace."""
    return (
        cell.lstrip("\ufeff")
        .replace("\r\n", " ")
        .replace("\r", " ")
        .replace("\n", " ")
    )


def recipe_signature(file_kind: str, raw_columns: Sequence[str]) -> str:
    """Strict SHA-256 signature over internal file kind and exact ordered raw headings."""
    internal_kind = FILE_KIND_MAP.get(file_kind, file_kind)
    if internal_kind not in ("csv", "excel"):
        raise RecipeValidationError(f"Unsupported recipe file_kind '{file_kind}'.")
    payload = internal_kind + "\n" + "\x1f".join(raw_columns)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _check_no_pan_or_control(value: str, field_name: str, *, allow_newlines: bool = False) -> None:
    if "\x00" in value:
        raise RecipeValidationError(f"Recipe '{field_name}' cannot contain NUL characters.")
    if not allow_newlines and ("\n" in value or "\r" in value):
        raise RecipeValidationError(f"Recipe '{field_name}' must be a single line.")
    if PAN_SHAPED_RE.search(value):
        raise RecipeValidationError(
            f"Recipe '{field_name}' looks like it contains a PAN; remove personal identifiers."
        )


def _require_str(
    data: Mapping[str, Any],
    key: str,
    *,
    max_len: int = 120,
    allow_empty: bool = False,
) -> str:
    if key not in data:
        raise RecipeValidationError(f"Recipe is missing required key '{key}'.")
    val = data[key]
    if not isinstance(val, str):
        raise RecipeValidationError(f"Recipe '{key}' must be a string.")
    cleaned = val.strip()
    if not allow_empty and not cleaned:
        raise RecipeValidationError(f"Recipe '{key}' cannot be blank.")
    if len(cleaned) > max_len:
        raise RecipeValidationError(f"Recipe '{key}' exceeds {max_len} characters.")
    _check_no_pan_or_control(cleaned, key)
    return cleaned


def _optional_str(
    data: Mapping[str, Any],
    key: str,
    *,
    max_len: int = 120,
) -> str | None:
    if key not in data:
        return None
    val = data[key]
    if not isinstance(val, str):
        raise RecipeValidationError(f"Recipe '{key}' must be a string.")
    cleaned = val.strip()
    if not cleaned:
        return None
    if len(cleaned) > max_len:
        raise RecipeValidationError(f"Recipe '{key}' exceeds {max_len} characters.")
    _check_no_pan_or_control(cleaned, key)
    return cleaned


@dataclass(frozen=True, slots=True)
class BrokerRecipe:
    """Validated broker recipe ready for exact-heading dispatch."""

    schema_version: int
    id: str
    name: str
    broker: str
    report_name: str
    status: str  # confirmed | community | unverified
    source: str  # bundled | user
    file_kind: str  # csv | xlsx
    table_kind: str  # csv | excel
    sheet: str | None
    kind: str  # shares_etf | mutual_fund
    default_account: str | None
    download_hint: str
    columns: tuple[str, ...]
    fields: tuple[str, ...]
    date_order: str | None
    type_source: str
    amount_basis: str | None
    charges_are_credits: bool
    words: dict[str, str]
    status_words: dict[str, dict[str, str]]
    signature: str
    created_at: str | None = None

    def applied_info(self) -> AppliedRecipe:
        return AppliedRecipe(
            id=self.id,
            name=self.name,
            broker=self.broker,
            report_name=self.report_name,
            status=self.status,
            source=self.source,
        )

    def to_mapping_dict(
        self,
        table_columns: Sequence[str],
        *,
        selected_sheet: str | None = None,
    ) -> dict[str, Any]:
        """Build a column-mapping dict aligned positionally with `table_columns`."""
        cols = list(table_columns)
        mapped_status_words: dict[str, dict[str, str]] = {}
        for raw_col_name, word_map in self.status_words.items():
            matched_any = False
            for idx, recipe_col in enumerate(self.columns):
                if recipe_col == raw_col_name and idx < len(cols):
                    mapped_status_words[cols[idx]] = dict(word_map)
                    matched_any = True
            if not matched_any and raw_col_name in cols:
                mapped_status_words[raw_col_name] = dict(word_map)
        account_name = self.default_account or self.broker or self.name
        return {
            "file_kind": self.table_kind,
            "columns": cols,
            "fields": list(self.fields),
            "sheet": selected_sheet if selected_sheet is not None else self.sheet,
            "kind": self.kind,
            "account_name": account_name,
            "date_order": self.date_order,
            "type_source": self.type_source,
            "words": dict(self.words),
            "status_words": mapped_status_words,
            "instruments": {},
            "amount_basis": self.amount_basis,
            "charges_are_credits": self.charges_are_credits,
            "_amount_basis_supplied": self.amount_basis is not None,
        }


def parse_recipe_toml(
    toml_text: str | bytes,
    *,
    source: Literal["bundled", "user"],
    created_at: str | None = None,
) -> BrokerRecipe:
    """Validate and parse a broker recipe TOML document."""
    if isinstance(toml_text, bytes):
        if len(toml_text) > MAX_RECIPE_BYTES:
            raise RecipeValidationError(
                f"Recipe file exceeds the {MAX_RECIPE_BYTES // 1024} KB limit."
            )
        try:
            text = toml_text.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise RecipeValidationError("Recipe file is not valid UTF-8 text.") from exc
    else:
        raw_bytes = toml_text.encode("utf-8")
        if len(raw_bytes) > MAX_RECIPE_BYTES:
            raise RecipeValidationError(
                f"Recipe file exceeds the {MAX_RECIPE_BYTES // 1024} KB limit."
            )
        text = toml_text.lstrip("\ufeff")

    try:
        data = tomllib.loads(text)
    except tomllib.TOMLDecodeError as exc:
        raise RecipeValidationError(f"Recipe TOML could not be parsed: {exc}") from exc
    if not isinstance(data, dict):
        raise RecipeValidationError("Recipe TOML must be a table.")

    unknown_keys = sorted(set(data.keys()) - ALLOWED_TOP_LEVEL_KEYS)
    if unknown_keys:
        raise RecipeValidationError(
            "Recipe contains unsupported key(s): " + ", ".join(unknown_keys) + "."
        )

    schema_version = data.get("schema_version")
    if isinstance(schema_version, bool) or not isinstance(schema_version, int):
        raise RecipeValidationError("Recipe 'schema_version' must be integer 1.")
    if schema_version != RECIPE_SCHEMA_VERSION:
        raise RecipeValidationError(
            f"Unsupported recipe schema_version {schema_version}; expected {RECIPE_SCHEMA_VERSION}."
        )

    recipe_id = _require_str(data, "id", max_len=64)
    if not RECIPE_ID_RE.fullmatch(recipe_id):
        raise RecipeValidationError(
            "Recipe 'id' must be 2–64 lowercase letters, digits, hyphens, or underscores, "
            "starting with a letter or digit."
        )

    name = _require_str(data, "name", max_len=120)
    broker = _require_str(data, "broker", max_len=120)
    report_name = _require_str(data, "report_name", max_len=120)

    raw_status = data.get("status")
    if source == "bundled":
        if not isinstance(raw_status, str) or raw_status not in ALLOWED_BUNDLED_STATUSES:
            raise RecipeValidationError(
                "Bundled recipe 'status' must be 'community' or 'confirmed'."
            )
        status = raw_status
    else:
        if raw_status is not None and (
            not isinstance(raw_status, str) or raw_status not in ALLOWED_USER_STATUSES
        ):
            raise RecipeValidationError(
                "Recipe 'status' must be 'community', 'confirmed', or 'unverified'."
            )
        # User-loaded recipes are ALWAYS marked unverified regardless of what the TOML declares.
        status = "unverified"

    file_kind = _require_str(data, "file_kind", max_len=16)
    if file_kind not in FILE_KIND_MAP:
        raise RecipeValidationError("Recipe 'file_kind' must be 'csv' or 'xlsx'.")
    internal_file_kind = FILE_KIND_MAP[file_kind]

    sheet: str | None = None
    if "sheet" in data:
        if file_kind == "csv":
            raise RecipeValidationError("Recipe 'sheet' is not allowed when file_kind is 'csv'.")
        sheet = _require_str(data, "sheet", max_len=120)

    kind = _require_str(data, "kind", max_len=32)
    if kind not in ALLOWED_KINDS:
        raise RecipeValidationError("Recipe 'kind' must be 'shares_etf' or 'mutual_fund'.")

    default_account = _optional_str(data, "default_account", max_len=120)
    download_hint = _optional_str(data, "download_hint", max_len=300) or ""

    raw_columns = data.get("columns")
    if not isinstance(raw_columns, list) or not raw_columns:
        raise RecipeValidationError("Recipe 'columns' must be a non-empty list of column headings.")
    columns: list[str] = []
    for idx, col in enumerate(raw_columns):
        if not isinstance(col, str):
            raise RecipeValidationError(f"Recipe columns[{idx}] must be a string.")
        if "\x00" in col or "\n" in col or "\r" in col or "\ufeff" in col:
            raise RecipeValidationError(
                f"Recipe columns[{idx}] cannot contain line breaks, NUL, or BOM characters."
            )
        if len(col) > 200:
            raise RecipeValidationError(f"Recipe columns[{idx}] exceeds 200 characters.")
        _check_no_pan_or_control(col, f"columns[{idx}]")
        columns.append(col)

    raw_fields = data.get("fields")
    if not isinstance(raw_fields, list) or len(raw_fields) != len(columns):
        raise RecipeValidationError(
            "Recipe 'fields' must be a list of the exact same length as 'columns'."
        )
    fields: list[str] = []
    for idx, fld in enumerate(raw_fields):
        if not isinstance(fld, str) or fld not in ALLOWED_FIELDS:
            raise RecipeValidationError(
                f"Recipe fields[{idx}] has unsupported meaning '{fld}'."
            )
        fields.append(fld)

    counts = Counter(f for f in fields if f != "ignore")
    for field_name, count in counts.items():
        if field_name in SINGLE_FIELDS and count > 1:
            raise RecipeValidationError(
                f"Recipe maps '{field_name}' to more than one column."
            )

    if "date" not in counts:
        raise RecipeValidationError("Recipe must map a 'date' column.")
    if not (counts.get("name") or counts.get("isin") or counts.get("ticker")):
        raise RecipeValidationError("Recipe must map at least one of 'name', 'isin', or 'ticker'.")
    if not (counts.get("price") or counts.get("amount")):
        raise RecipeValidationError("Recipe must map at least one of 'price' or 'amount'.")

    date_order = _optional_str(data, "date_order", max_len=16)
    if date_order is not None and date_order not in ALLOWED_DATE_ORDERS:
        raise RecipeValidationError("Recipe 'date_order' must be 'dmy' or 'mdy'.")

    type_source = _require_str(data, "type_source", max_len=32)
    if type_source not in TYPE_SOURCES:
        raise RecipeValidationError(
            "Recipe 'type_source' must be one of 'column', 'quantity_sign', "
            "'buy_sell_columns', or 'all_purchases'."
        )
    if type_source == "column" and "type" not in counts:
        raise RecipeValidationError("Recipe with type_source = 'column' must map a 'type' column.")
    if type_source != "column" and "type" in counts:
        raise RecipeValidationError("Recipe mapping a 'type' column must set type_source = 'column'.")
    if type_source == "buy_sell_columns":
        if "buy_quantity" not in counts or "sell_quantity" not in counts:
            raise RecipeValidationError(
                "Recipe with type_source = 'buy_sell_columns' must map both "
                "'buy_quantity' and 'sell_quantity'."
            )
    elif "quantity" not in counts:
        raise RecipeValidationError("Recipe must map a 'quantity' column.")

    amount_basis = _optional_str(data, "amount_basis", max_len=32)
    if amount_basis is not None and amount_basis not in ALLOWED_AMOUNT_BASES:
        raise RecipeValidationError(
            "Recipe 'amount_basis' must be 'before_charges' or 'after_charges'."
        )

    raw_credits = data.get("charges_are_credits", False)
    if not isinstance(raw_credits, bool):
        raise RecipeValidationError("Recipe 'charges_are_credits' must be a boolean.")
    charges_are_credits = raw_credits

    words: dict[str, str] = {}
    if "words" in data:
        raw_words = data["words"]
        if not isinstance(raw_words, dict):
            raise RecipeValidationError("Recipe '[words]' must be a table of word -> meaning.")
        for k, v in raw_words.items():
            if not isinstance(k, str) or not k.strip():
                raise RecipeValidationError("Recipe '[words]' keys must be non-empty strings.")
            _check_no_pan_or_control(k, f"words.{k}")
            if not isinstance(v, str) or v not in ALLOWED_MEANINGS:
                raise RecipeValidationError(
                    f"Recipe '[words]' value for '{k}' must be 'buy', 'sell', or 'leave_out'."
                )
            if _type_word_restricted(k) and v != "leave_out":
                raise RecipeValidationError(
                    f"Recipe type word '{k}' is restricted and can only map to 'leave_out'."
                )
            words[k] = v

    status_words: dict[str, dict[str, str]] = {}
    if "status_words" in data:
        raw_status_words = data["status_words"]
        if not isinstance(raw_status_words, dict):
            raise RecipeValidationError(
                "Recipe '[status_words]' must be a table mapping column names to word tables."
            )
        col_set = set(columns)
        for col_name, mapping in raw_status_words.items():
            if not isinstance(col_name, str) or col_name not in col_set:
                raise RecipeValidationError(
                    f"Recipe status_words column '{col_name}' is not in 'columns'."
                )
            if not isinstance(mapping, dict):
                raise RecipeValidationError(
                    f"Recipe '[status_words.{col_name}]' must be a table of word -> 'use'|'leave_out'."
                )
            clean_map: dict[str, str] = {}
            for word, meaning in mapping.items():
                if not isinstance(word, str) or not word.strip():
                    raise RecipeValidationError(
                        f"Recipe '[status_words.{col_name}]' keys must be non-empty strings."
                    )
                _check_no_pan_or_control(word, f"status_words.{col_name}.{word}")
                if not isinstance(meaning, str) or meaning not in ALLOWED_STATUS_MEANINGS:
                    raise RecipeValidationError(
                        f"Recipe '[status_words.{col_name}]' value for '{word}' must be "
                        "'use' or 'leave_out'."
                    )
                if _status_word_suggestion(word) == "leave_out" and meaning == "use":
                    raise RecipeValidationError(
                        f"Recipe status word '{word}' in column '{col_name}' is a closed status "
                        "and cannot be mapped to 'use'."
                    )
                clean_map[word] = meaning
            status_words[col_name] = clean_map

    sig = recipe_signature(file_kind, columns)
    return BrokerRecipe(
        schema_version=schema_version,
        id=recipe_id,
        name=name,
        broker=broker,
        report_name=report_name,
        status=status,
        source=source,
        file_kind=file_kind,
        table_kind=internal_file_kind,
        sheet=sheet,
        kind=kind,
        default_account=default_account,
        download_hint=download_hint,
        columns=tuple(columns),
        fields=tuple(fields),
        date_order=date_order,
        type_source=type_source,
        amount_basis=amount_basis,
        charges_are_credits=charges_are_credits,
        words=words,
        status_words=status_words,
        signature=sig,
        created_at=created_at,
    )
