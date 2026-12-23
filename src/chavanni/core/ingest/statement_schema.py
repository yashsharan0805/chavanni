"""Unified statement schema shared by Chavanni CSV and `statement-v1` JSON (issue #212).

Single source of truth for allowed asset kinds, allowed event types, field specifications,
event/snapshot validation, and the machine-readable JSON Schema returned by `get_statement_schema`.
"""

from __future__ import annotations

import hashlib
import uuid
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, DecimalException, localcontext
from typing import Any

from chavanni.core.account_labels import account_label
from chavanni.core.ingest.accounts import (
    PAN_RE,
    account_key,
    manual_account_identity,
)
from chavanni.core.ingest.instrument_kind import kind_for_isin
from chavanni.core.ingest.models import (
    MAX_FIELD_CHARS,
    IngestionError,
    ParsedAccount,
    ParsedEvent,
    ParsedInstrument,
    ParsedSnapshot,
    ParsedStatement,
    compute_dedup_key,
)
from chavanni.core.ledger.cash import (
    BANK_LEDGER_KINDS,
    FIXED_DEPOSIT_KIND,
    SAVINGS_KIND,
    validate_bank_event,
)
from chavanni.core.ledger.fixed_deposits import (
    deposit_dedup_key,
    fd_event_basis,
    fixed_deposit_terms,
    summary_terms,
)
from chavanni.core.ledger.mutations import (
    QUANTITY_REQUIRED_EVENT_TYPES,
    check_event_decimal_bounds,
    custom_valuation_price,
    parse_event_date,
    parse_event_decimal,
    validate_custom_amount_present,
    validate_custom_event,
    validate_epf_amounts,
    validate_epf_opening_balance,
    validate_event_values,
)
from chavanni.core.log_redaction import redact_text_keep_example

STATEMENT_V1_FORMAT = "statement-v1"
STATEMENT_V1_SOURCE = "statement_v1"
STATEMENT_V1_PARSER_VERSION = "statement-v1"

ALLOWED_KINDS: frozenset[str] = frozenset(
    {"equity", "etf", "mutual_fund", "sgb", "epf", "ppf", "custom", "nps"} | BANK_LEDGER_KINDS
)

ALLOWED_EVENT_TYPES: frozenset[str] = frozenset(
    {
        "OPENING_LOT",
        "BUY",
        "SELL",
        "DIVIDEND",
        "DIVIDEND_REINVEST",
        "SWITCH_IN",
        "SWITCH_IN_MERGER",
        "SWITCH_OUT",
        "SWITCH_OUT_MERGER",
        "SEGREGATION",
        "REDEMPTION",
        "SGB_ISSUE",
        "CONTRIBUTION",
        "WITHDRAWAL",
        "INTEREST",
        "VALUATION",
        "TRANSFER_IN",
        "TRANSFER_OUT",
        "RSU_VEST",
    }
)

CORPORATE_ACTION_EVENT_TYPES: frozenset[str] = frozenset(
    {"SPLIT", "BONUS", "MERGER", "DEMERGER", "ISIN_CHANGE"}
)


@dataclass(frozen=True, slots=True)
class FieldSpec:
    """Declarative specification for one statement event or snapshot field."""

    name: str
    value_type: str  # "string" | "decimal_string" | "date" | "boolean"
    description: str
    required: bool = False
    enum: tuple[str, ...] | None = None
    max_length: int | None = None


_DECIMAL_PATTERN = r"^[+-]?\d+(?:\.\d+)?$"
_DATE_PATTERN = r"^\d{4}-\d{2}-\d{2}$"

FD_SUMMARY_FIELD_SPECS = (
    FieldSpec("annual_rate_pct", "decimal_string", "Annual FD rate as a percentage. FD VALUATION only."),
    FieldSpec("opening_date", "date", "Date the FD was opened. FD VALUATION only."),
    FieldSpec("maturity_date", "date", "Date the FD matures. FD VALUATION only."),
    FieldSpec("principal", "decimal_string", "Bank-reported FD principal in INR. FD VALUATION only."),
    FieldSpec("projected_maturity_value", "decimal_string", "Projected FD maturity value in INR. FD VALUATION only."),
)

EVENT_FIELD_SPECS: tuple[FieldSpec, ...] = (
    FieldSpec("account", "string", "Broker, demat, folio, bank, or PRAN account identifier.", max_length=MAX_FIELD_CHARS),
    FieldSpec("pan", "string", "10-character Indian PAN of the account holder (optional if inferred or confirmed in Inbox).", max_length=10),
    FieldSpec("institution", "string", "Institution, broker, bank, or fund house name.", max_length=MAX_FIELD_CHARS),
    FieldSpec("kind", "string", "Asset kind.", enum=tuple(sorted(ALLOWED_KINDS))),
    FieldSpec("isin", "string", "12-character ISIN where applicable (not for fixed deposits).", max_length=12),
    FieldSpec("amfi_code", "string", "AMFI scheme code for mutual funds.", max_length=32),
    FieldSpec("ticker", "string", "Exchange ticker or NPS scheme code.", max_length=MAX_FIELD_CHARS),
    FieldSpec("exchange", "string", "Exchange code such as NSE or BSE.", max_length=32),
    FieldSpec("name", "string", "Human-readable instrument or deposit name.", max_length=MAX_FIELD_CHARS),
    FieldSpec("fd_reference", "string", "Fixed deposit receipt/account reference (kind='fixed_deposit' only).", max_length=MAX_FIELD_CHARS),
    *FD_SUMMARY_FIELD_SPECS,
    FieldSpec("event_type", "string", "Ledger event type (corporate actions belong in propose_corporate_action).", enum=tuple(sorted(ALLOWED_EVENT_TYPES))),
    FieldSpec("trade_date", "date", "Transaction date in YYYY-MM-DD format.", required=True),
    FieldSpec("quantity", "decimal_string", "Units/shares quantity as a decimal string (e.g. '10', '12.3456')."),
    FieldSpec("price", "decimal_string", "Per-unit price or NAV as a decimal string."),
    FieldSpec("amount", "decimal_string", "Total transaction amount in INR as a decimal string."),
    FieldSpec("fees", "decimal_string", "Brokerage/charges/taxes as a decimal string."),
    FieldSpec("employee_amount", "decimal_string", "Employee contribution share for EPF or NPS as a decimal string."),
    FieldSpec("employer_amount", "decimal_string", "Employer contribution share for EPF or NPS as a decimal string."),
    FieldSpec("voluntary_amount", "decimal_string", "Voluntary contribution share for NPS as a decimal string."),
    FieldSpec("taxable_corpus", "decimal_string", "Taxable EPF opening balance portion as a decimal string."),
    FieldSpec("pran", "string", "12-digit NPS PRAN (alternative to 'account' for kind='nps').", max_length=MAX_FIELD_CHARS),
    FieldSpec("nps_tier", "string", "NPS tier ('I' or 'II').", enum=("I", "II")),
    FieldSpec("tier", "string", "Alias for nps_tier ('I' or 'II').", enum=("I", "II")),
    FieldSpec("scheme_code", "string", "NPS scheme code (e.g. 'SM008001').", max_length=64),
    FieldSpec("pension_fund_manager", "string", "NPS pension fund manager name (e.g. 'HDFC').", max_length=MAX_FIELD_CHARS),
    FieldSpec("asset_class", "string", "NPS asset class ('E', 'C', 'G', or 'A').", enum=("E", "C", "G", "A")),
    FieldSpec("nps_charge", "boolean", "True when an NPS TRANSFER_OUT represents unit-deducted charges."),
    FieldSpec("nps_scheme_change", "boolean", "True when an NPS TRANSFER_OUT/TRANSFER_IN pair is a scheme change."),
    FieldSpec("change_id", "string", "Shared identifier pairing an NPS scheme change's TRANSFER_OUT and TRANSFER_IN rows.", max_length=128),
    FieldSpec("nps_change_id", "string", "Alias for change_id.", max_length=128),
    FieldSpec("original_acq_date", "date", "Original acquisition date (YYYY-MM-DD) for grandfathering/transfers."),
    FieldSpec("cost_known", "boolean", "Whether acquisition cost is known for an opening lot or transfer."),
    FieldSpec("acquired_known", "boolean", "Whether acquisition date is known for an opening lot or transfer."),
)

SNAPSHOT_FIELD_SPECS: tuple[FieldSpec, ...] = (
    FieldSpec("account", "string", "Account identifier matching the statement's events.", max_length=MAX_FIELD_CHARS),
    FieldSpec("pan", "string", "10-character Indian PAN of the account holder.", max_length=10),
    FieldSpec("institution", "string", "Institution, broker, bank, or fund house name.", max_length=MAX_FIELD_CHARS),
    FieldSpec("kind", "string", "Asset kind.", enum=tuple(sorted(ALLOWED_KINDS))),
    FieldSpec("isin", "string", "12-character ISIN where applicable.", max_length=12),
    FieldSpec("amfi_code", "string", "AMFI scheme code for mutual funds.", max_length=32),
    FieldSpec("ticker", "string", "Exchange ticker or NPS scheme code.", max_length=MAX_FIELD_CHARS),
    FieldSpec("exchange", "string", "Exchange code such as NSE or BSE.", max_length=32),
    FieldSpec("name", "string", "Human-readable instrument or deposit name.", max_length=MAX_FIELD_CHARS),
    FieldSpec("fd_reference", "string", "Fixed deposit receipt/account reference.", max_length=MAX_FIELD_CHARS),
    FieldSpec("pran", "string", "12-digit NPS PRAN.", max_length=MAX_FIELD_CHARS),
    FieldSpec("nps_tier", "string", "NPS tier ('I' or 'II').", enum=("I", "II")),
    FieldSpec("tier", "string", "Alias for nps_tier ('I' or 'II').", enum=("I", "II")),
    FieldSpec("scheme_code", "string", "NPS scheme code.", max_length=64),
    FieldSpec("pension_fund_manager", "string", "NPS pension fund manager name.", max_length=MAX_FIELD_CHARS),
    FieldSpec("asset_class", "string", "NPS asset class ('E', 'C', 'G', or 'A').", enum=("E", "C", "G", "A")),
    FieldSpec("as_of", "date", "Closing-balance date in YYYY-MM-DD format.", required=True),
    FieldSpec("reported_units", "decimal_string", "Closing units/balance reported by the statement as a decimal string.", required=True),
    FieldSpec("reported_value", "decimal_string", "Optional closing market value in INR as a decimal string."),
)

FIELD_SPECS: dict[str, FieldSpec] = {spec.name: spec for spec in EVENT_FIELD_SPECS}
SNAPSHOT_FIELDS: dict[str, FieldSpec] = {spec.name: spec for spec in SNAPSHOT_FIELD_SPECS}

ALLOWED_EVENT_KEYS: frozenset[str] = frozenset(FIELD_SPECS.keys())
ALLOWED_SNAPSHOT_KEYS: frozenset[str] = frozenset(SNAPSHOT_FIELDS.keys())
ALLOWED_TOP_LEVEL_KEYS: frozenset[str] = frozenset(
    {"format", "events", "snapshots", "transcribed_by_agent", "title", "notes"}
)

DECIMAL_EVENT_FIELDS: frozenset[str] = frozenset(
    spec.name for spec in EVENT_FIELD_SPECS if spec.value_type == "decimal_string"
)
DECIMAL_SNAPSHOT_FIELDS: frozenset[str] = frozenset(
    spec.name for spec in SNAPSHOT_FIELD_SPECS if spec.value_type == "decimal_string"
)
BOOLEAN_EVENT_FIELDS: frozenset[str] = frozenset(
    spec.name for spec in EVENT_FIELD_SPECS if spec.value_type == "boolean"
)


class StatementValidationError(IngestionError):
    """Structured validation error naming exact `events[i].<field>` / `snapshots[i].<field>` paths."""

    def __init__(self, message: str, *, path: str | None = None) -> None:
        self.path = path
        safe_message = redact_text_keep_example(message)
        prefix = f"{path}: " if path and not safe_message.startswith(f"{path}:") else ""
        super().__init__(f"{prefix}{safe_message}")


def _coerce_strict_string(
    raw: Any,
    *,
    field_name: str,
    prefix: str,
    strict_decimal_strings: bool,
    is_decimal: bool = False,
    is_boolean: bool = False,
) -> str:
    """Normalize a raw field value into trimmed text, enforcing strict JSON types when enabled."""
    if raw is None:
        return ""
    if is_boolean:
        if isinstance(raw, bool):
            return "true" if raw else "false"
        if isinstance(raw, str):
            return raw.strip()
        if strict_decimal_strings:
            raise StatementValidationError(
                f"{field_name} must be a boolean (true or false).",
                path=f"{prefix}.{field_name}" if prefix else field_name,
            )
        return str(raw).strip()
    if is_decimal:
        if strict_decimal_strings:
            if isinstance(raw, (bool, int, float)) or not isinstance(raw, str):
                raise StatementValidationError(
                    f"{field_name} must be a decimal string (e.g. '100.50'), not a JSON {type(raw).__name__}.",
                    path=f"{prefix}.{field_name}" if prefix else field_name,
                )
            return raw.strip()
        return str(raw).strip()
    if strict_decimal_strings and not isinstance(raw, str):
        raise StatementValidationError(
            f"{field_name} must be a string, not a JSON {type(raw).__name__}.",
            path=f"{prefix}.{field_name}" if prefix else field_name,
        )
    return str(raw).strip()


def _normalize_row(
    raw_row: Mapping[str, Any],
    *,
    prefix: str,
    allowed_keys: frozenset[str],
    decimal_fields: frozenset[str],
    boolean_fields: frozenset[str],
    strict_decimal_strings: bool,
    reject_unknown_keys: bool,
) -> dict[str, str]:
    if not isinstance(raw_row, Mapping):
        raise StatementValidationError("Expected a JSON object.", path=prefix or None)
    if reject_unknown_keys:
        unknown = sorted(set(raw_row.keys()) - allowed_keys)
        if unknown:
            raise StatementValidationError(
                f"Unknown field(s): {', '.join(unknown)}.",
                path=f"{prefix}.{unknown[0]}" if prefix else unknown[0],
            )
    out: dict[str, str] = {}
    for key, val in raw_row.items():
        if key not in allowed_keys:
            continue
        out[key] = _coerce_strict_string(
            val,
            field_name=key,
            prefix=prefix,
            strict_decimal_strings=strict_decimal_strings,
            is_decimal=key in decimal_fields,
            is_boolean=key in boolean_fields,
        )
    for field_name in ("name", "ticker", "account", "institution", "pran", "fd_reference"):
        if len(out.get(field_name) or "") > MAX_FIELD_CHARS:
            raise StatementValidationError(
                f"{field_name} has more than {MAX_FIELD_CHARS} characters. Correct it and try again.",
                path=f"{prefix}.{field_name}" if prefix else field_name,
            )
    return out


def _group_key_for_row(row: Mapping[str, str]) -> tuple[str, str, str] | None:
    kind = (row.get("kind") or "equity").lower()
    if kind not in ALLOWED_KINDS:
        return None
    if kind == "nps":
        if row.get("pran"):
            if row.get("account") and row.get("account", "").upper() != row.get("pran", "").upper():
                return None
            pran = row.get("pran") or ""
        else:
            pran = row.get("account") or ""
        return ("nps", "pran", str(pran).replace(" ", "").upper())
    return manual_account_identity(
        pan=None,
        account=row.get("account") or "",
        inst_kind=kind,
        institution=row.get("institution") or "",
        inst_isin=(row.get("isin") or "").strip().upper() or None,
    )


def build_parsed_statement(
    rows_raw: Sequence[Mapping[str, Any]],
    *,
    source_kind: str,
    parser_version: str,
    strict_decimal_strings: bool,
    snapshots_raw: Sequence[Mapping[str, Any]] = (),
    transcribed_by_agent: bool = False,
    reject_unknown_keys: bool = False,
    row_numbers: Sequence[int] | None = None,
    quoted_name_rows: set[int] | None = None,
    error_prefix: Callable[[int, str | None], str] | None = None,
    snapshot_error_prefix: Callable[[int, str | None], str] | None = None,
    empty_warning: str | None = None,
    description_prefix: str = "Statement",
) -> ParsedStatement:
    """Validate and convert event + snapshot mappings into a `ParsedStatement`.

    Shared by both `chavanni_csv` (`strict_decimal_strings=False`) and `standard_statement`
    (`strict_decimal_strings=True`).
    """
    quoted_names = quoted_name_rows or set()

    def _ev_err(idx: int, field_name: str | None, msg: str) -> StatementValidationError:
        if error_prefix is not None:
            label = error_prefix(idx, field_name)
            return StatementValidationError(f"{label}: {msg}")
        path = f"events[{idx}].{field_name}" if field_name else f"events[{idx}]"
        return StatementValidationError(msg, path=path)

    def _sn_err(idx: int, field_name: str | None, msg: str) -> StatementValidationError:
        if snapshot_error_prefix is not None:
            label = snapshot_error_prefix(idx, field_name)
            return StatementValidationError(f"{label}: {msg}")
        path = f"snapshots[{idx}].{field_name}" if field_name else f"snapshots[{idx}]"
        return StatementValidationError(msg, path=path)

    normalized_events: list[tuple[int, int, dict[str, str]]] = []
    for idx, raw_row in enumerate(rows_raw):
        row_num = row_numbers[idx] if row_numbers is not None else idx
        prefix = "" if error_prefix is not None else f"events[{idx}]"
        try:
            row = _normalize_row(
                raw_row,
                prefix=prefix,
                allowed_keys=ALLOWED_EVENT_KEYS,
                decimal_fields=DECIMAL_EVENT_FIELDS,
                boolean_fields=BOOLEAN_EVENT_FIELDS,
                strict_decimal_strings=strict_decimal_strings,
                reject_unknown_keys=reject_unknown_keys,
            )
        except StatementValidationError as exc:
            if error_prefix is not None:
                raise _ev_err(idx, exc.path, str(exc)) from exc
            raise
        if not any(row.values()):
            continue
        normalized_events.append((idx, row_num, row))

    normalized_snapshots: list[tuple[int, dict[str, str]]] = []
    for idx, raw_sn in enumerate(snapshots_raw):
        prefix = "" if snapshot_error_prefix is not None else f"snapshots[{idx}]"
        try:
            sn_row = _normalize_row(
                raw_sn,
                prefix=prefix,
                allowed_keys=ALLOWED_SNAPSHOT_KEYS,
                decimal_fields=DECIMAL_SNAPSHOT_FIELDS,
                boolean_fields=frozenset(),
                strict_decimal_strings=strict_decimal_strings,
                reject_unknown_keys=reject_unknown_keys,
            )
        except StatementValidationError as exc:
            if snapshot_error_prefix is not None:
                raise _sn_err(idx, exc.path, str(exc)) from exc
            raise
        normalized_snapshots.append((idx, sn_row))

    # Infer PAN per account group across all events and snapshots.
    group_pans: dict[tuple[str, str, str], list[tuple[str, int, str | None]]] = defaultdict(list)
    for idx, _row_num, row in normalized_events:
        try:
            key = _group_key_for_row(row)
        except IngestionError as exc:
            raise _ev_err(idx, "account", str(exc)) from exc
        if key is None:
            continue
        pan_val = (row.get("pan") or "").strip().upper() or None
        if pan_val is not None and not PAN_RE.match(pan_val):
            pan_val = None
        group_pans[key].append(("event", idx, pan_val))
    for idx, sn_row in normalized_snapshots:
        try:
            key = _group_key_for_row(sn_row)
        except IngestionError as exc:
            raise _sn_err(idx, "account", str(exc)) from exc
        if key is None:
            continue
        pan_val = (sn_row.get("pan") or "").strip().upper() or None
        if pan_val is not None and not PAN_RE.match(pan_val):
            pan_val = None
        group_pans[key].append(("snapshot", idx, pan_val))

    inferred_group_pan: dict[tuple[str, str, str], str] = {}
    ambiguous_groups: set[tuple[str, str, str]] = set()
    nps_conflict_rows: dict[tuple[str, int], tuple[str, str]] = {}
    for key, entries in group_pans.items():
        distinct = {pan for _kind, _i, pan in entries if pan}
        if key[0] == "nps" and len(distinct) > 1:
            first = next(pan for _kind, _i, pan in entries if pan)
            for row_kind, idx, pan_val in entries:
                if pan_val and pan_val != first:
                    nps_conflict_rows[(row_kind, idx)] = (key[2], pan_val)
                    break
            continue
        if len(distinct) == 1:
            inferred_group_pan[key] = next(iter(distinct))
        elif len(distinct) > 1:
            ambiguous_groups.add(key)

    accounts_map: dict[str, ParsedAccount] = {}
    instruments: dict[str, ParsedInstrument] = {}
    events: list[ParsedEvent] = []
    snapshots: list[ParsedSnapshot] = []
    warnings: list[str] = []
    seen_occ: dict[tuple[str, str], int] = defaultdict(int)
    nps_transfers: list[tuple[int, int, str | None]] = []
    fd_summary_dates: set[tuple[str, str, date]] = set()
    fd_references_by_mode: dict[tuple[str, str, bool], set[str]] = defaultdict(set)

    def _resolve_row_identity(
        row: Mapping[str, str],
        *,
        row_kind: str,
        idx: int,
        row_num: int,
        err_fn: Callable[[int, str | None, str], StatementValidationError],
        fd_summary: bool = False,
    ) -> tuple[str, str, str, str, str | None, dict[str, str], str | None]:
        inst_kind = (row.get("kind") or "equity").lower()
        if inst_kind not in ALLOWED_KINDS:
            raise err_fn(idx, "kind", f"unsupported asset kind '{inst_kind}'.")
        inst_kind = kind_for_isin(inst_kind, row.get("isin"))

        isin = row.get("isin", "").upper() or None
        ticker = row.get("ticker", "").upper() or None
        if inst_kind in BANK_LEDGER_KINDS and (isin or ticker):
            label = "fixed deposit" if inst_kind == FIXED_DEPOSIT_KIND else "savings account"
            raise err_fn(
                idx,
                "isin" if isin else "ticker",
                f"use a name for the {label} and leave ISIN and ticker blank.",
            )
        name = row.get("name") or ticker or isin or row.get("scheme_code", "").upper() or ""
        if not name:
            raise err_fn(idx, "name", "missing instrument name, ticker, and isin.")
        if row_kind == "event" and row_num in quoted_names and not isin and not ticker:
            from chavanni.core.ingest.parsers.csv_guard import CSV_FIX_HELP

            raise err_fn(
                idx,
                "name",
                f"a stray quotation mark in a cell in column 'name'. {CSV_FIX_HELP}",
            )

        if (row_kind, idx) in nps_conflict_rows:
            conflict_pran, _conflict_pan = nps_conflict_rows[(row_kind, idx)]
            masked = account_label("NPS", conflict_pran, "nps")
            raise err_fn(
                idx,
                "pan",
                f"{masked} has rows for two PANs; one PRAN belongs to one person.",
            )
        pan = row.get("pan", "").upper() or None
        if pan is not None and not PAN_RE.match(pan):
            raise err_fn(idx, "pan", f"invalid PAN format '{pan}'.")
        group_key = _group_key_for_row(row)
        if pan is None and group_key is not None:
            if group_key in ambiguous_groups:
                if group_key[0] == "nps":
                    label = account_label("NPS", group_key[2], "nps")
                else:
                    label = f"{inst_kind} account {row.get('account') or '(no account name)'}"
                raise err_fn(
                    idx,
                    "pan",
                    f"{label} has rows for more than one PAN; add the PAN to this row.",
                )
            pan = inferred_group_pan.get(group_key)

        nps_details: dict[str, str] = {}
        nps_tier: str | None = None
        if inst_kind == "nps":
            from chavanni.core.nps import normalize_scheme_name, parse_nps_metadata

            try:
                parsed_nps = parse_nps_metadata(
                    scheme_code=row.get("scheme_code") or row.get("ticker") or "",
                    pension_fund_manager=row.get("pension_fund_manager") or "",
                    asset_class=row.get("asset_class") or "",
                    tier=row.get("nps_tier") or row.get("tier") or "",
                )
                nps_tier = parsed_nps.tier
                nps_details = parsed_nps.as_metadata()
            except ValueError as exc:
                raise err_fn(idx, "scheme_code", str(exc)) from exc
            if not name or name in (ticker or "", isin or "", (row.get("scheme_code") or "").upper()):
                name = (
                    f"{nps_details['pension_fund_manager']} NPS "
                    f"{('Scheme ' + nps_details['asset_class'] + ' ') if nps_details.get('asset_class') else ''}"
                    f"Tier {nps_details['tier']}"
                )
            try:
                name = normalize_scheme_name(name) or name
            except ValueError as exc:
                raise err_fn(idx, "name", str(exc)) from exc
            ticker = ticker or nps_details["scheme_code"]
            if row.get("pran"):
                if row.get("account") and row.get("account") != row.get("pran"):
                    raise err_fn(
                        idx,
                        "pran",
                        "give the PRAN in either 'account' or 'pran', not two different values.",
                    )
                account_value = row.get("pran") or ""
            else:
                account_value = row.get("account") or ""
            try:
                acc_kind, institution, ext_acc = manual_account_identity(
                    pan=pan,
                    account=account_value,
                    inst_kind=inst_kind,
                    institution="",
                    nps_tier=nps_tier,
                )
            except IngestionError as exc:
                raise err_fn(idx, "pran", str(exc)) from exc
        else:
            if (
                row.get("scheme_code")
                or row.get("pension_fund_manager")
                or row.get("nps_tier")
                or row.get("tier")
                or row.get("asset_class")
                or row.get("pran")
            ):
                raise err_fn(idx, "kind", "NPS scheme columns apply only to kind 'nps'.")
            try:
                acc_kind, institution, ext_acc = manual_account_identity(
                    pan=pan,
                    account=row.get("account") or "",
                    inst_kind=inst_kind,
                    institution=row.get("institution") or "",
                    inst_isin=(row.get("isin") or "").strip().upper() or None,
                )
            except IngestionError as exc:
                raise err_fn(idx, "account", str(exc)) from exc
        acc_key = f"{account_key(acc_kind, institution, ext_acc)}@{pan or ''}"
        if acc_key not in accounts_map:
            accounts_map[acc_key] = ParsedAccount(
                account_key=acc_key,
                kind=acc_kind,
                institution=institution,
                external_id=ext_acc,
                detected_pan=pan,
            )

        fd_basis: str | None = None
        fd_terms: dict[str, str] = {}
        if row.get("fd_reference") and inst_kind != FIXED_DEPOSIT_KIND:
            raise err_fn(idx, "fd_reference", "fd_reference applies only to fixed deposits.")
        if inst_kind == FIXED_DEPOSIT_KIND:
            try:
                fd_terms = fixed_deposit_terms(row.get("fd_reference"))
            except ValueError as exc:
                raise err_fn(idx, "fd_reference", str(exc)) from exc
            fd_basis = deposit_dedup_key(name, fd_terms["reference"])
            if fd_summary:
                fd_terms["tracking"] = "summary"
        elif inst_kind == SAVINGS_KIND:
            fd_basis = f"{inst_kind.upper()}:{name.upper()}"

        inst_key = (
            f"NPS:{nps_details['scheme_code']}:{nps_details['tier']}"
            if inst_kind == "nps" and nps_details
            else (isin or f"{inst_kind.upper()}:{ticker or name.upper()}")
        )
        if fd_basis is not None:
            inst_key = f"{fd_basis}@{hashlib.sha256(acc_key.encode()).hexdigest()}"
            if row_kind == "event" and inst_kind == FIXED_DEPOSIT_KIND:
                existing = instruments.get(inst_key)
                other_refs = fd_references_by_mode[(acc_key, name.casefold(), not fd_summary)]
                reference = fd_terms["reference"]
                if (
                    existing is not None
                    and (existing.metadata["fixed_deposit"].get("tracking") == "summary") != fd_summary
                ) or (other_refs and (not reference or "" in other_refs)):
                    raise err_fn(
                        idx,
                        "fd_reference",
                        "A fixed deposit cannot mix snapshots and transactions. "
                        "Use distinct deposit names or receipt references for separate deposits.",
                    )
                fd_references_by_mode[(acc_key, name.casefold(), fd_summary)].add(reference)
        if inst_key not in instruments:
            instruments[inst_key] = ParsedInstrument(
                instrument_key=inst_key,
                kind=inst_kind,
                isin=isin,
                amfi_code=row.get("amfi_code") or None,
                ticker=ticker,
                exchange=row.get("exchange") or ("NSE" if inst_kind in ("equity", "etf") else None),
                name=name,
                amc=nps_details.get("pension_fund_manager") if nps_details else None,
                category="NPS" if inst_kind == "nps" else None,
                sub_category=f"Tier {nps_details['tier']}" if nps_details else None,
                metadata={"fixed_deposit": fd_terms} if fd_basis is not None else dict(nps_details),
                fd_account_key=acc_key if fd_basis is not None else None,
            )

        return inst_kind, acc_key, inst_key, name, fd_basis, nps_details, pan

    for idx, row_num, row in normalized_events:
        ev_type = (row.get("event_type") or "BUY").upper()
        if ev_type in CORPORATE_ACTION_EVENT_TYPES:
            raise _ev_err(
                idx,
                "event_type",
                f"corporate action '{ev_type}' is not allowed in statements; use propose_corporate_action instead.",
            )
        if ev_type not in ALLOWED_EVENT_TYPES:
            raise _ev_err(idx, "event_type", f"unsupported event_type '{ev_type}'.")

        fd_summary = ev_type == "VALUATION" and row.get("kind", "").lower() == FIXED_DEPOSIT_KIND
        if fd_summary:
            for field in ("account", "pan", "name", "trade_date", "amount"):
                if not row.get(field):
                    raise _ev_err(idx, field, f"Fill in {field} for the fixed-deposit snapshot.")
        else:
            fields = [spec.name for spec in FD_SUMMARY_FIELD_SPECS if row.get(spec.name)]
            if fields:
                raise _ev_err(
                    idx,
                    fields[0],
                    f"Use {', '.join(fields)} only on fixed-deposit VALUATION rows. "
                    "Clear these fields or upload the balance as an FD snapshot.",
                )

        inst_kind, acc_key, inst_key, name, fd_basis, _nps_details, _pan = _resolve_row_identity(
            row, row_kind="event", idx=idx, row_num=row_num, err_fn=_ev_err, fd_summary=fd_summary
        )

        if inst_kind in ("epf", "ppf") and ev_type in ("TRANSFER_IN", "TRANSFER_OUT"):
            raise _ev_err(
                idx,
                "event_type",
                "EPF and PPF accounts don't support transfers. Enter a WITHDRAWAL or an OPENING_LOT balance instead.",
            )
        if inst_kind in ("epf", "ppf") and ev_type in ("DIVIDEND", "DIVIDEND_REINVEST"):
            raise _ev_err(
                idx,
                "event_type",
                "EPF and PPF accounts don't support dividends. Enter INTEREST or a CONTRIBUTION instead.",
            )
        if ev_type == "VALUATION" and not fd_summary and inst_kind not in ("epf", "ppf", "custom"):
            raise _ev_err(
                idx,
                "event_type",
                "VALUATION is only for EPF, PPF, fixed deposits and custom assets.",
            )
        if inst_kind == "nps" and ev_type in ("DIVIDEND", "DIVIDEND_REINVEST", "INTEREST"):
            raise _ev_err(
                idx,
                "event_type",
                f"{ev_type} is not supported for NPS; NPS tax isn't supported yet.",
            )

        try:
            t_date = parse_event_date(row.get("trade_date", ""))
        except ValueError as exc:
            raise _ev_err(idx, "trade_date", str(exc)) from exc

        try:
            qty_raw = row.get("quantity", "").strip()
            bank_holding = inst_kind in BANK_LEDGER_KINDS
            if bank_holding:
                qty_raw = qty_raw or "1"
            if inst_kind == "custom" and ev_type in ("CONTRIBUTION", "WITHDRAWAL"):
                validate_custom_event(
                    event_type=ev_type, instrument_kind=inst_kind, quantity=Decimal("0")
                )
            if not qty_raw and (
                ev_type in QUANTITY_REQUIRED_EVENT_TYPES
                or (inst_kind == "custom" and ev_type == "VALUATION")
            ):
                if inst_kind == "custom":
                    if ev_type == "VALUATION":
                        raise ValueError(
                            "Enter the number of units this stated value is for. A custom asset is "
                            "counted in units; for a one-off asset such as a plot, enter 1."
                        )
                    raise ValueError(
                        "Enter the number of units for this custom asset. For a one-off asset such "
                        "as a plot, enter 1."
                    )
                raise ValueError("Fill in the quantity: it is missing or blank.")
            try:
                qty = parse_event_decimal("quantity", qty_raw or "0")
            except ValueError as exc:
                raise _ev_err(idx, "quantity", str(exc)) from exc
            if inst_kind == "custom":
                validate_custom_amount_present(
                    event_type=ev_type,
                    instrument_kind=inst_kind,
                    amount_text=row.get("amount", ""),
                )
            nps_transfer_like = inst_kind == "nps" and ev_type in ("TRANSFER_OUT", "TRANSFER_IN")
            nps_charge_row = bool(
                inst_kind == "nps"
                and row.get("nps_charge")
                and row.get("nps_charge", "").strip().lower() in ("1", "true", "yes")
            )
            if nps_transfer_like:
                price = Decimal("0")
                amount = Decimal("0")
                fees = Decimal("0")
                amount_derived = True
            else:
                price_raw = row.get("price", "").strip() or ("1" if bank_holding else "0")
                try:
                    if inst_kind == "nps" and ev_type == "BUY":
                        from chavanni.core.nps import parse_nps_nav

                        price = parse_nps_nav(price_raw)
                    else:
                        price = parse_event_decimal("price", price_raw)
                except ValueError as exc:
                    raise _ev_err(idx, "price", str(exc)) from exc
                amount_raw = row.get("amount", "").strip()
                if bank_holding and not amount_raw:
                    label = "fixed deposit" if inst_kind == FIXED_DEPOSIT_KIND else "savings account"
                    raise _ev_err(idx, "amount", f"Enter the recorded amount for the {label}.")
                amount_derived = not amount_raw
                if amount_raw:
                    try:
                        amount = parse_event_decimal("amount", amount_raw)
                    except ValueError as exc:
                        raise _ev_err(idx, "amount", str(exc)) from exc
                else:
                    try:
                        with localcontext() as ctx:
                            ctx.prec = 60
                            amount = (qty * price).quantize(Decimal("0.01"))
                    except DecimalException as exc:
                        raise ValueError(
                            "Could not calculate the amount from quantity × price. Check the numbers."
                        ) from exc
                    amount = check_event_decimal_bounds("amount", amount)
                try:
                    fees = parse_event_decimal("fees", row.get("fees", "").strip() or "0")
                except ValueError as exc:
                    raise _ev_err(idx, "fees", str(exc)) from exc
            if inst_kind == "custom":
                validate_custom_event(
                    event_type=ev_type,
                    instrument_kind=inst_kind,
                    quantity=qty,
                    amount=amount,
                )
                if ev_type == "VALUATION":
                    price = custom_valuation_price(amount, qty)
            if bank_holding:
                validate_bank_event(
                    ev_type, amount=amount, fees=fees, quantity=qty, price=price,
                    kind=inst_kind, summary=fd_summary,
                )
            validate_event_values(
                ev_type,
                qty,
                price,
                amount,
                amount_derived=amount_derived,
            )
            if inst_kind == "nps":
                from chavanni.core.nps import validate_nps_contribution_amounts

                detail = validate_nps_contribution_amounts(
                    event_type=ev_type,
                    total=amount,
                    employee_amount=row.get("employee_amount") or None,
                    employer_amount=row.get("employer_amount") or None,
                    voluntary_amount=row.get("voluntary_amount") or None,
                )
                if ev_type == "BUY":
                    detail["nps_contribution"] = True
                if nps_charge_row:
                    if ev_type != "TRANSFER_OUT":
                        raise ValueError("nps_charge applies only to a TRANSFER_OUT row.")
                    detail["nps_charge"] = True
                explicit_change = (
                    (row.get("change_id") or row.get("nps_change_id") or "").strip()
                )
                if row.get("nps_scheme_change") and row.get("nps_scheme_change", "").strip().lower() in ("1", "true", "yes"):
                    if ev_type not in ("TRANSFER_OUT", "TRANSFER_IN"):
                        raise ValueError("nps_scheme_change applies only to TRANSFER_OUT or TRANSFER_IN.")
                if explicit_change and ev_type not in ("TRANSFER_OUT", "TRANSFER_IN"):
                    raise ValueError("change_id applies only to an NPS TRANSFER_OUT or TRANSFER_IN row.")
                if explicit_change:
                    detail["change_id"] = explicit_change
                if not nps_transfer_like:
                    for optional_key in ("original_acq_date", "cost_known", "acquired_known"):
                        if row.get(optional_key):
                            detail[optional_key] = row[optional_key].strip()
                        if optional_key == "original_acq_date" and optional_key in detail:
                            try:
                                date.fromisoformat(detail[optional_key])
                            except ValueError as exc:
                                raise ValueError("original_acq_date must be YYYY-MM-DD.") from exc
                        if optional_key in ("cost_known", "acquired_known") and optional_key in detail:
                            low = str(detail[optional_key]).strip().lower()
                            if low not in ("true", "false"):
                                raise ValueError(f"{optional_key} must be true or false.")
                            detail[optional_key] = low == "true"
            else:
                detail = validate_epf_amounts(
                    event_type=ev_type,
                    instrument_kind=inst_kind,
                    total=amount,
                    employee_amount=row.get("employee_amount") or None,
                    employer_amount=row.get("employer_amount") or None,
                )
                detail.update(
                    validate_epf_opening_balance(
                        event_type=ev_type,
                        instrument_kind=inst_kind,
                        total=amount,
                        trade_date=t_date,
                        taxable_corpus=row.get("taxable_corpus") or None,
                    )
                )
                if row.get("voluntary_amount") or row.get("nps_charge") or row.get("nps_scheme_change"):
                    raise ValueError("NPS columns apply only to kind 'nps'.")
                for optional_key in ("original_acq_date", "cost_known", "acquired_known"):
                    if row.get(optional_key):
                        detail[optional_key] = row[optional_key].strip()
                        if optional_key == "original_acq_date":
                            try:
                                date.fromisoformat(detail[optional_key])
                            except ValueError as exc:
                                raise ValueError("original_acq_date must be YYYY-MM-DD.") from exc
                        else:
                            low = str(detail[optional_key]).strip().lower()
                            if low not in ("true", "false"):
                                raise ValueError(f"{optional_key} must be true or false.")
                            detail[optional_key] = low == "true"
                if (
                    inst_kind == "custom"
                    and amount == 0
                    and ev_type
                    in (
                        "BUY",
                        "OPENING_LOT",
                        "SWITCH_IN",
                        "DIVIDEND_REINVEST",
                        "SGB_ISSUE",
                        "RSU_VEST",
                        "SEGREGATION",
                    )
                    and "cost_known" not in detail
                ):
                    detail["cost_known"] = True
            if fd_summary:
                key = (acc_key, inst_key, t_date)
                if key in fd_summary_dates:
                    raise ValueError("Include only one snapshot for this FD on each as-of date.")
                fd_summary_dates.add(key)
                detail["fd_summary_terms"] = summary_terms(row, as_of=t_date)
        except ValueError as exc:
            raise _ev_err(idx, None, str(exc)) from exc

        dkey = compute_dedup_key(
            event_type=ev_type,
            instrument_key=fd_event_basis(fd_basis, detail) if fd_basis is not None else inst_key,
            trade_date=t_date,
            quantity=qty,
            amount=amount,
        )
        occ = seen_occ[(acc_key, dkey)]
        seen_occ[(acc_key, dkey)] += 1
        events.append(
            ParsedEvent(
                account_key=acc_key,
                instrument_key=inst_key,
                event_type=ev_type,
                trade_date=t_date,
                settle_date=None,
                quantity=qty,
                price=price,
                amount=amount,
                fees=fees,
                dedup_key=dkey,
                occurrence_index=occ,
                detail=detail,
                description=f"{description_prefix} {ev_type} {name}",
            )
        )
        if (
            inst_kind == "nps"
            and ev_type in ("TRANSFER_OUT", "TRANSFER_IN")
            and not detail.get("nps_charge")
        ):
            nps_transfers.append(
                (
                    row_num,
                    len(events) - 1,
                    detail.get("change_id") if isinstance(detail.get("change_id"), str) else None,
                )
            )

    if nps_transfers:
        _pair_and_validate_nps_transfers(
            events,
            nps_transfers,
            accounts_map,
            label_prefix="Chavanni CSV" if error_prefix is not None else "statement-v1",
        )

    for idx, sn_row in normalized_snapshots:
        _inst_kind, acc_key, inst_key, _name, _fd_basis, _nps_details, _pan = _resolve_row_identity(
            sn_row, row_kind="snapshot", idx=idx, row_num=idx, err_fn=_sn_err
        )
        try:
            as_of_date = parse_event_date(sn_row.get("as_of", ""))
        except ValueError as exc:
            raise _sn_err(idx, "as_of", str(exc)) from exc
        units_raw = sn_row.get("reported_units", "").strip()
        if not units_raw:
            raise _sn_err(idx, "reported_units", "reported_units is required.")
        try:
            reported_units = parse_event_decimal("reported_units", units_raw)
        except ValueError as exc:
            raise _sn_err(idx, "reported_units", str(exc)) from exc
        if reported_units < Decimal("0"):
            raise _sn_err(idx, "reported_units", "reported_units cannot be negative.")
        value_raw = sn_row.get("reported_value", "").strip()
        reported_value: Decimal | None = None
        if value_raw:
            try:
                reported_value = parse_event_decimal("reported_value", value_raw)
            except ValueError as exc:
                raise _sn_err(idx, "reported_value", str(exc)) from exc
            if reported_value < Decimal("0"):
                raise _sn_err(idx, "reported_value", "reported_value cannot be negative.")
        snapshots.append(
            ParsedSnapshot(
                account_key=acc_key,
                instrument_key=inst_key,
                as_of=as_of_date,
                reported_units=reported_units,
                reported_value=reported_value,
            )
        )

    if not events and not snapshots and empty_warning:
        warnings.append(empty_warning)

    return ParsedStatement(
        source_kind=source_kind,
        parser_version=parser_version,
        accounts=list(accounts_map.values()),
        instruments=instruments,
        events=events,
        snapshots=snapshots,
        warnings=warnings,
        transcribed_by_agent=transcribed_by_agent,
    )


def _pair_and_validate_nps_transfers(
    events: list[ParsedEvent],
    candidates: list[tuple[int, int, str | None]],
    accounts_map: dict[str, ParsedAccount],
    *,
    label_prefix: str = "Chavanni CSV",
) -> None:
    """Validate that NPS transfers form complete two-row scheme changes."""
    how = (
        "Enter an NPS scheme change from Holdings -> NPS -> Scheme change, or export the full "
        "ledger archive and import that."
    )
    by_key: dict[str, list[tuple[int, int]]] = defaultdict(list)
    unkeyed: list[tuple[int, int]] = []
    for row_num, index, explicit in candidates:
        if explicit:
            by_key[explicit].append((row_num, index))
        else:
            unkeyed.append((row_num, index))

    def check_group(group: list[tuple[int, int]], label: str) -> None:
        rows = [(row_num, events[index]) for row_num, index in group]
        outs = [(n, e) for n, e in rows if e.event_type == "TRANSFER_OUT"]
        ins = [(n, e) for n, e in rows if e.event_type == "TRANSFER_IN"]
        if len(outs) != 1 or len(ins) != 1:
            nums = ", ".join(str(n) for n, _ in sorted(rows))
            raise StatementValidationError(
                f"{label_prefix} line(s) {nums}: NPS scheme change {label} needs exactly one "
                f"TRANSFER_OUT and one TRANSFER_IN (two rows). {how}"
            )
        out_num, out_ev = outs[0]
        in_ev = ins[0][1]
        if in_ev.trade_date != out_ev.trade_date:
            raise StatementValidationError(
                f"{label_prefix} line {out_num}: both rows of NPS scheme change {label} must be on "
                f"the same date. {how}"
            )
        if out_ev.quantity <= Decimal("0") or in_ev.quantity <= Decimal("0"):
            raise StatementValidationError(
                f"{label_prefix} line {out_num}: NPS scheme change {label} units must be greater than zero. {how}"
            )
        if in_ev.instrument_key == out_ev.instrument_key:
            raise StatementValidationError(
                f"{label_prefix} line {out_num}: NPS scheme change {label} must move to a different scheme. {how}"
            )
        out_tier = out_ev.instrument_key.rsplit(":", 1)[-1].upper()
        in_tier = in_ev.instrument_key.rsplit(":", 1)[-1].upper()
        if out_tier == "I" and in_tier == "II":
            raise StatementValidationError(
                f"{label_prefix} line {out_num}: NPS scheme change {label} can't move Tier I to Tier II; "
                f"only Tier II to Tier I and moves within a tier are allowed. {how}"
            )

    assigned: dict[int, str] = {}
    for cid, group in by_key.items():
        check_group(group, f"'{cid}'")
        for _n, idx in group:
            assigned[idx] = cid

    if unkeyed:
        groups: dict[tuple[object, ...], list[tuple[int, int]]] = defaultdict(list)
        for row_num, idx in unkeyed:
            ev = events[idx]
            acc = accounts_map.get(ev.account_key)
            key = (
                acc.detected_pan if acc is not None else None,
                acc.external_id if acc is not None else ev.account_key,
                ev.trade_date,
            )
            groups[key].append((row_num, idx))
        for group in groups.values():
            outs = [(n, i) for n, i in group if events[i].event_type == "TRANSFER_OUT"]
            ins = [(n, i) for n, i in group if events[i].event_type == "TRANSFER_IN"]
            if len(outs) != 1 or len(ins) != 1:
                nums = ", ".join(str(n) for n, _ in sorted(group))
                raise StatementValidationError(
                    f"{label_prefix} line(s) {nums}: NPS TRANSFER_OUT/TRANSFER_IN must be a complete "
                    f"two-row scheme change. {how}"
                )
            cid = uuid.uuid4().hex
            check_group(group, f"(rows {', '.join(str(n) for n, _ in sorted(group))})")
            for _n, idx in group:
                assigned[idx] = cid

    for idx, detail in ((idx, events[idx].detail) for _n, idx, _c in candidates):
        cid = assigned.get(idx) or detail.get("change_id")
        if not cid:
            raise StatementValidationError(
                f"{label_prefix}: an NPS scheme change is missing its change_id. {how}"
            )
        detail["nps_scheme_change"] = True
        detail["change_id"] = str(cid)


def _field_spec_to_json_schema(spec: FieldSpec) -> dict[str, Any]:
    prop: dict[str, Any] = {"description": spec.description}
    if spec.value_type == "boolean":
        prop["type"] = "boolean"
    elif spec.value_type == "decimal_string":
        prop["type"] = "string"
        prop["pattern"] = _DECIMAL_PATTERN
    elif spec.value_type == "date":
        prop["type"] = "string"
        prop["format"] = "date"
        prop["pattern"] = _DATE_PATTERN
    else:
        prop["type"] = "string"
    if spec.enum is not None:
        prop["enum"] = list(spec.enum)
    if spec.max_length is not None:
        prop["maxLength"] = spec.max_length
    return prop


def statement_v1_json_schema() -> dict[str, Any]:
    """Generate the `statement-v1` JSON Schema from the live schema constants and field specs."""
    event_props = {spec.name: _field_spec_to_json_schema(spec) for spec in EVENT_FIELD_SPECS}
    snapshot_props = {spec.name: _field_spec_to_json_schema(spec) for spec in SNAPSHOT_FIELD_SPECS}

    examples: list[dict[str, Any]] = [
        {
            "format": STATEMENT_V1_FORMAT,
            "events": [
                {
                    "account": "ZERODHA-DEMO",
                    "institution": "Zerodha",
                    "kind": "equity",
                    "isin": "INE002A01018",
                    "ticker": "RELIANCE",
                    "exchange": "NSE",
                    "name": "Reliance Industries Ltd",
                    "event_type": "BUY",
                    "trade_date": "2024-06-15",
                    "quantity": "10",
                    "price": "2950.00",
                    "amount": "29500.00",
                    "fees": "45.50",
                },
                {
                    "account": "FOLIO-123456",
                    "institution": "Parag Parikh Mutual Fund",
                    "kind": "mutual_fund",
                    "isin": "INF879O01027",
                    "name": "Parag Parikh Flexi Cap Fund - Direct Growth",
                    "event_type": "BUY",
                    "trade_date": "2024-07-01",
                    "quantity": "125.4321",
                    "price": "79.7244",
                    "amount": "10000.00",
                },
            ],
            "snapshots": [
                {
                    "account": "FOLIO-123456",
                    "institution": "Parag Parikh Mutual Fund",
                    "kind": "mutual_fund",
                    "isin": "INF879O01027",
                    "name": "Parag Parikh Flexi Cap Fund - Direct Growth",
                    "as_of": "2024-07-31",
                    "reported_units": "125.4321",
                    "reported_value": "10250.00",
                }
            ],
        },
        {
            "format": STATEMENT_V1_FORMAT,
            "events": [
                {
                    "account": "EPF-PRIMARY",
                    "institution": "EPFO",
                    "kind": "epf",
                    "name": "EPF Account",
                    "event_type": "CONTRIBUTION",
                    "trade_date": "2024-04-30",
                    "amount": "15000.00",
                    "employee_amount": "7500.00",
                    "employer_amount": "7500.00",
                },
                {
                    "account": "EPF-PRIMARY",
                    "institution": "EPFO",
                    "kind": "epf",
                    "name": "EPF Account",
                    "event_type": "INTEREST",
                    "trade_date": "2025-03-31",
                    "amount": "12400.00",
                },
            ],
        },
        {
            "format": STATEMENT_V1_FORMAT,
            "events": [
                {
                    "account": "PPF-SBI-01",
                    "institution": "SBI",
                    "kind": "ppf",
                    "name": "SBI PPF",
                    "event_type": "CONTRIBUTION",
                    "trade_date": "2024-04-05",
                    "amount": "150000.00",
                },
                {
                    "account": "PPF-SBI-01",
                    "institution": "SBI",
                    "kind": "ppf",
                    "name": "SBI PPF",
                    "event_type": "INTEREST",
                    "trade_date": "2025-03-31",
                    "amount": "10650.00",
                },
            ],
        },
        {
            "format": STATEMENT_V1_FORMAT,
            "events": [
                {
                    "pran": "110012345678",
                    "kind": "nps",
                    "nps_tier": "I",
                    "scheme_code": "SM008001",
                    "pension_fund_manager": "HDFC",
                    "asset_class": "E",
                    "name": "HDFC NPS Scheme E Tier I",
                    "event_type": "BUY",
                    "trade_date": "2024-05-10",
                    "quantity": "120.5000",
                    "price": "41.4938",
                    "amount": "5000.00",
                    "employee_amount": "5000.00",
                }
            ],
        },
    ]

    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": "Chavanni statement-v1",
        "description": (
            "Structured statement payload accepted by Chavanni Inbox and MCP `submit_statement`. "
            "All money, quantity, price, and snapshot unit/value fields MUST be decimal strings "
            "(never JSON numbers). Corporate actions (SPLIT, BONUS, MERGER, DEMERGER, ISIN_CHANGE) "
            "must be proposed with `propose_corporate_action`, not inside statements."
        ),
        "type": "object",
        "additionalProperties": False,
        "required": ["format", "events"],
        "properties": {
            "format": {"type": "string", "const": STATEMENT_V1_FORMAT},
            "title": {"type": "string", "maxLength": MAX_FIELD_CHARS},
            "notes": {"type": "string", "maxLength": 2000},
            "transcribed_by_agent": {"type": "boolean"},
            "events": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["trade_date"],
                    "properties": event_props,
                },
            },
            "snapshots": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["as_of", "reported_units"],
                    "properties": snapshot_props,
                },
            },
        },
        "allowed_kinds": sorted(ALLOWED_KINDS),
        "allowed_event_types": sorted(ALLOWED_EVENT_TYPES),
        "disallowed_corporate_action_types": sorted(CORPORATE_ACTION_EVENT_TYPES),
        "examples": examples,
    }
