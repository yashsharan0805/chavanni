"""Universal Chavanni CSV parser for transactions and as-of balances."""

from __future__ import annotations

import hashlib
import uuid
from collections import defaultdict
from datetime import date
from decimal import Decimal, DecimalException, localcontext

from chavanni.core.account_labels import account_label
from chavanni.core.export_format import (
    LEDGER_CSV_SPREADSHEET_MESSAGE,
    looks_like_exported_ledger_csv,
)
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
    ParsedStatement,
    compute_dedup_key,
)
from chavanni.core.ingest.parsers.csv_guard import (
    CSV_FIX_HELP,
    normalize_heading_cells,
    read_csv_strict,
    validate_csv_rows,
)
from chavanni.core.ingest.parsers.interface import Detection, Parser
from chavanni.core.ledger.cash import BANK_LEDGER_KINDS, FIXED_DEPOSIT_KIND, validate_bank_event
from chavanni.core.ledger.fixed_deposits import (
    bank_event_basis,
    deposit_dedup_key,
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

PARSER_VERSION = "chavanni-csv-v7"
FD_SUMMARY_SOURCE = "fd_summary_csv"
FD_SUMMARY_TERMS = {
    "annual_rate_pct", "maturity_date", "opening_date", "principal", "projected_maturity_value",
}
LEGACY_FD_SUMMARY_REQUIRED = {"account", "pan", "name", "as_of", "balance"}
LEGACY_FD_SUMMARY_COLUMNS = LEGACY_FD_SUMMARY_REQUIRED | FD_SUMMARY_TERMS | {"fd_reference", "institution"}

ALLOWED_KINDS = frozenset(
    {"equity", "etf", "mutual_fund", "sgb", "epf", "ppf", "custom", "nps"} | BANK_LEDGER_KINDS
)
ALLOWED_EVENT_TYPES = frozenset(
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
    used_fields = {
        "account", "amfi_code", "amount", "asset_class", "change_id", "employee_amount",
        "employer_amount", "event_type", "exchange", "fees", "institution", "isin", "kind",
        "name", "nps_change_id", "nps_charge", "nps_scheme_change", "nps_tier", "pan",
        "pension_fund_manager", "pran", "price", "quantity", "scheme_code", "taxable_corpus",
        "ticker", "tier", "trade_date", "voluntary_amount", "original_acq_date",
        "cost_known", "acquired_known", "fd_reference",
    } | FD_SUMMARY_TERMS
    if legacy_summary:
        used_fields |= LEGACY_FD_SUMMARY_REQUIRED
    strict_columns = {
        idx for idx, name in enumerate(fieldnames) if name in used_fields and name != "name"
    }
    validate_csv_rows(
        raw_header_original,
        data_records,
        label="Chavanni CSV",
        delimiter=",",
        heading_line=records[0].line,
        heading_quote_cells=records[0].unquoted_quotes,
        strict_columns=strict_columns,
    )

    accounts_map: dict[str, ParsedAccount] = {}
    instruments: dict[str, ParsedInstrument] = {}
    events: list[ParsedEvent] = []
    warnings: list[str] = []
    seen_occ: dict[tuple[str, str], int] = defaultdict(int)
    nps_transfers: list[tuple[int, int, str | None]] = []

    name_columns = {idx for idx, name in enumerate(fieldnames) if name == "name"}
    quoted_name_rows = {
        record.line for record in data_records if name_columns.intersection(record.unquoted_quotes)
    }
    parsed_rows: list[tuple[int, dict[str, str]]] = []
    summary_dates: set[tuple[str, str, date]] = set()
    fd_references_by_mode: dict[tuple[str, str, bool], set[str]] = defaultdict(set)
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
        parsed_rows.append((row_num, row))

    def _group_key(row: dict[str, str]) -> tuple[str, str, str] | None:
        kind = (row.get("kind") or "equity").lower()
        if kind not in ALLOWED_KINDS:
            return None
        if kind == "nps":
            if row.get("pran"):
                if row.get("account") and row.get("account").upper() != row.get("pran").upper():
                    return None
                pran = row.get("pran") or ""
            else:
                pran = row.get("account") or ""
            return ("nps", "pran", str(pran).replace(" ", "").upper())
        # The account these rows are filed under, so differently written cells are one account.
        return manual_account_identity(
            pan=None,
            account=row.get("account") or "",
            inst_kind=kind,
            institution=row.get("institution") or "",
            inst_isin=(row.get("isin") or "").strip().upper() or None,
        )

    group_pans: dict[tuple[str, str, str], list[tuple[int, str | None]]] = defaultdict(list)
    for row_num, row in parsed_rows:
        try:
            key = _group_key(row)
        except IngestionError as exc:
            raise IngestionError(f"Chavanni CSV line {row_num}: {exc}") from exc
        if key is None:
            continue
        pan_val = (row.get("pan") or "").strip().upper() or None
        if pan_val is not None and not PAN_RE.match(pan_val):
            pan_val = None
        group_pans[key].append((row_num, pan_val))
    inferred_group_pan: dict[tuple[str, str, str], str] = {}
    ambiguous_groups: set[tuple[str, str, str]] = set()
    nps_conflict_rows: dict[int, tuple[str, str]] = {}
    for key, entries in group_pans.items():
        distinct = {pan for _n, pan in entries if pan}
        if key[0] == "nps" and len(distinct) > 1:
            first = next(pan for _n, pan in entries if pan)
            for row_num, pan_val in entries:
                if pan_val and pan_val != first:
                    nps_conflict_rows[row_num] = (key[2], pan_val)
                    break
            continue
        if len(distinct) == 1:
            inferred_group_pan[key] = next(iter(distinct))
        elif len(distinct) > 1:
            ambiguous_groups.add(key)

    for row_num, row in parsed_rows:
        ev_type = (row.get("event_type") or "BUY").upper()
        if ev_type not in ALLOWED_EVENT_TYPES:
            raise IngestionError(f"Chavanni CSV line {row_num}: unsupported event_type '{ev_type}'.")

        inst_kind = (row.get("kind") or "equity").lower()
        if inst_kind not in ALLOWED_KINDS:
            raise IngestionError(f"Chavanni CSV line {row_num}: unsupported asset kind '{inst_kind}'.")
        inst_kind = kind_for_isin(inst_kind, row.get("isin"))
        summary = inst_kind == FIXED_DEPOSIT_KIND and ev_type == "VALUATION"
        if summary and any(not row.get(field) for field in ("account", "pan", "name", "trade_date", "amount")):
            raise IngestionError(
                f"Chavanni CSV line {row_num}: fill in account, pan, name, trade_date and amount for the FD snapshot."
            )
        if inst_kind in ("epf", "ppf") and ev_type in ("TRANSFER_IN", "TRANSFER_OUT"):
            raise IngestionError(
                f"Chavanni CSV line {row_num}: EPF and PPF accounts don't support transfers. "
                "Enter a WITHDRAWAL or an OPENING_LOT balance instead."
            )
        if inst_kind in ("epf", "ppf") and ev_type in ("DIVIDEND", "DIVIDEND_REINVEST"):
            raise IngestionError(
                f"Chavanni CSV line {row_num}: EPF and PPF accounts don't support dividends. "
                "Enter INTEREST or a CONTRIBUTION instead."
            )
        if ev_type == "VALUATION" and not summary and inst_kind not in ("epf", "ppf", "custom"):
            raise IngestionError(
                f"Chavanni CSV line {row_num}: VALUATION is only for EPF, PPF, fixed deposits and custom assets."
            )

        isin = row.get("isin", "").upper() or None
        ticker = row.get("ticker", "").upper() or None
        if inst_kind in BANK_LEDGER_KINDS and (isin or ticker):
            raise IngestionError(
                f"Chavanni CSV line {row_num}: use a name for the bank holding and leave "
                "ISIN and ticker blank."
            )
        name = row.get("name") or ticker or isin or row.get("scheme_code", "").upper() or ""
        if not name:
            raise IngestionError(f"Chavanni CSV line {row_num}: missing instrument name, ticker, and isin.")
        if row_num in quoted_name_rows and not isin and not ticker:
            # The name alone says which holding this is, so a stray mark would make a second one.
            raise IngestionError(
                f"Chavanni CSV line {row_num}: a stray quotation mark in a cell in column 'name'. "
                f"{CSV_FIX_HELP}"
            )

        if row_num in nps_conflict_rows:
            conflict_pran, _conflict_pan = nps_conflict_rows[row_num]
            masked = account_label("NPS", conflict_pran, "nps")
            raise IngestionError(
                f"Chavanni CSV line {row_num}: {masked} has rows for two PANs; "
                "one PRAN belongs to one person."
            )
        pan = row.get("pan", "").upper() or None
        if pan is not None and not PAN_RE.match(pan):
            raise IngestionError(f"Chavanni CSV line {row_num}: invalid PAN format '{pan}'.")
        group_key = _group_key(row)
        if pan is None and group_key is not None:
            if group_key in ambiguous_groups:
                if group_key[0] == "nps":
                    label = account_label("NPS", group_key[2], "nps")
                else:
                    label = f"{inst_kind} account {row.get('account') or '(no account name)'}"
                raise IngestionError(
                    f"Chavanni CSV line {row_num}: {label} has rows for more than one PAN; "
                    "add the PAN to this row."
                )
            pan = inferred_group_pan.get(group_key)

        nps_details: dict[str, str] = {}
        nps_tier: str | None = None
        if inst_kind == "nps":
            from chavanni.core.nps import (
                normalize_scheme_name,
                parse_nps_metadata,
                parse_nps_nav,
                validate_nps_contribution_amounts,
            )

            if ev_type in ("DIVIDEND", "DIVIDEND_REINVEST", "INTEREST"):
                raise IngestionError(
                    f"Chavanni CSV line {row_num}: {ev_type} is not supported for NPS; "
                    "NPS tax isn't supported yet."
                )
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
                raise IngestionError(f"Chavanni CSV line {row_num}: {exc}") from exc
            if not name or name in (ticker or "", isin or "", (row.get("scheme_code") or "").upper()):
                name = (
                    f"{nps_details['pension_fund_manager']} NPS "
                    f"{('Scheme ' + nps_details['asset_class'] + ' ') if nps_details.get('asset_class') else ''}"
                    f"Tier {nps_details['tier']}"
                )
            try:
                name = normalize_scheme_name(name) or name
            except ValueError as exc:
                raise IngestionError(f"Chavanni CSV line {row_num}: {exc}") from exc
            ticker = ticker or nps_details["scheme_code"]
            if row.get("pran"):
                if row.get("account") and row.get("account") != row.get("pran"):
                    raise IngestionError(
                        f"Chavanni CSV line {row_num}: give the PRAN in either 'account' or 'pran', not two different values."
                    )
                account_value = row.get("pran") or ""
            else:
                account_value = row.get("account") or ""
            acc_kind, institution, ext_acc = manual_account_identity(
                pan=pan,
                account=account_value,
                inst_kind=inst_kind,
                institution="",
                nps_tier=nps_tier,
            )
        else:
            if row.get("scheme_code") or row.get("pension_fund_manager") or row.get("nps_tier") or row.get("asset_class"):
                raise IngestionError(
                    f"Chavanni CSV line {row_num}: NPS scheme columns apply only to kind 'nps'."
                )
            acc_kind, institution, ext_acc = manual_account_identity(
                pan=pan,
                account=row.get("account") or "",
                inst_kind=inst_kind,
                institution=row.get("institution") or "",
                inst_isin=(row.get("isin") or "").strip().upper() or None,
            )
        acc_key = f"{account_key(acc_kind, institution, ext_acc)}@{pan or ''}"

        if acc_key not in accounts_map:
            accounts_map[acc_key] = ParsedAccount(
                account_key=acc_key,
                kind=acc_kind,
                institution=institution,
                external_id=ext_acc,
                detected_pan=pan,
            )

        fd_basis = None
        fd_terms: dict[str, str] = {}
        if row.get("fd_reference") and inst_kind != FIXED_DEPOSIT_KIND:
            raise IngestionError(f"Chavanni CSV line {row_num}: fd_reference applies only to fixed deposits.")
        if inst_kind == FIXED_DEPOSIT_KIND:
            try:
                fd_terms = fixed_deposit_terms(row.get("fd_reference"))
            except ValueError as exc:
                raise IngestionError(f"Chavanni CSV line {row_num}: {exc}") from exc
            fd_basis = deposit_dedup_key(name, fd_terms["reference"])
            if summary:
                fd_terms["tracking"] = "summary"
        elif inst_kind in BANK_LEDGER_KINDS:
            fd_basis = f"{inst_kind.upper()}:{name.upper()}"

        inst_key = (
            f"NPS:{nps_details['scheme_code']}:{nps_details['tier']}"
            if inst_kind == "nps" and nps_details
            else (isin or f"{inst_kind.upper()}:{ticker or name.upper()}")
        )
        if fd_basis is not None:
            # The same reference or name under two accounts represents two deposits.
            inst_key = f"{fd_basis}@{hashlib.sha256(acc_key.encode()).hexdigest()}"
        if inst_kind == FIXED_DEPOSIT_KIND:
            existing = instruments.get(inst_key)
            other_refs = fd_references_by_mode[(acc_key, name.casefold(), not summary)]
            reference = fd_terms["reference"]
            if (
                existing is not None and (existing.metadata["fixed_deposit"].get("tracking") == "summary") != summary
            ) or (other_refs and (not reference or "" in other_refs)):
                raise IngestionError(
                    f"Chavanni CSV line {row_num}: a fixed deposit cannot mix snapshots and transactions. "
                    "Use distinct deposit names or receipt references for separate deposits."
                )
            fd_references_by_mode[(acc_key, name.casefold(), summary)].add(reference)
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

        try:
            t_date = parse_event_date(row.get("trade_date", ""))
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
            qty = parse_event_decimal("quantity", qty_raw or "0")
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
                and row.get("nps_charge").strip().lower() in ("1", "true", "yes")
            )
            if nps_transfer_like:
                # NPS scheme changes and charges store no cost; the replay carries source lots.
                price = Decimal("0")
                amount = Decimal("0")
                fees = Decimal("0")
                amount_derived = True
            else:
                price_raw = row.get("price", "").strip() or ("1" if bank_holding else "0")
                if inst_kind == "nps" and ev_type == "BUY":
                    price = parse_nps_nav(price_raw)
                else:
                    price = parse_event_decimal("price", price_raw)
                amount_raw = row.get("amount", "").strip()
                if bank_holding and not amount_raw:
                    label = "fixed deposit" if inst_kind == FIXED_DEPOSIT_KIND else "savings account"
                    raise ValueError(f"Enter the recorded amount for the {label}.")
                amount_derived = not amount_raw
                if amount_raw:
                    amount = parse_event_decimal("amount", amount_raw)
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
                fees = parse_event_decimal("fees", row.get("fees", "").strip() or "0")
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
                    kind=inst_kind, summary=summary,
                )
            validate_event_values(
                ev_type,
                qty,
                price,
                amount,
                amount_derived=amount_derived,
            )
            if inst_kind == "nps":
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
                if row.get("nps_scheme_change") and row.get("nps_scheme_change").strip().lower() in ("1", "true", "yes"):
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
            if summary:
                key = (acc_key, inst_key, t_date)
                if key in summary_dates:
                    raise ValueError("Include only one snapshot for this FD on each as-of date.")
                summary_dates.add(key)
                detail["fd_summary_terms"] = summary_terms(row, as_of=t_date)
        except ValueError as exc:
            raise IngestionError(f"Chavanni CSV line {row_num}: {exc}") from exc

        dkey = compute_dedup_key(
            event_type=ev_type,
            instrument_key=bank_event_basis(fd_basis or inst_key, detail),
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
                description=f"CSV {ev_type} {name}",
            )
        )
        if (
            inst_kind == "nps"
            and ev_type in ("TRANSFER_OUT", "TRANSFER_IN")
            and not detail.get("nps_charge")
        ):
            nps_transfers.append((row_num, len(events) - 1, detail.get("change_id") if isinstance(detail.get("change_id"), str) else None))

    if nps_transfers:
        _pair_and_validate_nps_transfers(events, nps_transfers, accounts_map)

    if not events:
        warnings.append("Chavanni CSV contained no transaction rows.")

    return ParsedStatement(
        source_kind="chavanni_csv",
        parser_version=PARSER_VERSION,
        accounts=list(accounts_map.values()),
        instruments=instruments,
        events=events,
        snapshots=[],
        warnings=warnings,
    )


def _pair_and_validate_nps_transfers(
    events: list[ParsedEvent],
    candidates: list[tuple[int, int, str | None]],
    accounts_map: dict[str, ParsedAccount],
) -> None:
    """A CSV NPS transfer must be a complete scheme change (out leg + its in leg(s)).

    A bare TRANSFER_OUT/TRANSFER_IN is never silently treated as a scheme change: it is refused
    with instructions to enter the change through Holdings -> NPS. Complete pairs with the same
    change_id (or one unambiguous out+in set in one file) are accepted and grouped.
    """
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
            raise IngestionError(
                f"Chavanni CSV line(s) {nums}: NPS scheme change {label} needs exactly one "
                f"TRANSFER_OUT and one TRANSFER_IN (two rows). {how}"
            )
        out_num, out_ev = outs[0]
        in_ev = ins[0][1]
        if in_ev.trade_date != out_ev.trade_date:
            raise IngestionError(
                f"Chavanni CSV line {out_num}: both rows of NPS scheme change {label} must be on "
                f"the same date. {how}"
            )
        if out_ev.quantity <= Decimal("0") or in_ev.quantity <= Decimal("0"):
            raise IngestionError(
                f"Chavanni CSV line {out_num}: NPS scheme change {label} units must be greater than zero. {how}"
            )
        if in_ev.instrument_key == out_ev.instrument_key:
            raise IngestionError(
                f"Chavanni CSV line {out_num}: NPS scheme change {label} must move to a different scheme. {how}"
            )
        out_tier = out_ev.instrument_key.rsplit(":", 1)[-1].upper()
        in_tier = in_ev.instrument_key.rsplit(":", 1)[-1].upper()
        if out_tier == "I" and in_tier == "II":
            raise IngestionError(
                f"Chavanni CSV line {out_num}: NPS scheme change {label} can't move Tier I to Tier II; "
                f"only Tier II to Tier I and moves within a tier are allowed. {how}"
            )

    assigned: dict[int, str] = {}
    for cid, group in by_key.items():
        check_group(group, f"'{cid}'")
        for _n, idx in group:
            assigned[idx] = cid

    if unkeyed:
        # Group unkeyed rows by (PAN, PRAN, trade date); a unique complete out+in set is accepted.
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
                raise IngestionError(
                    f"Chavanni CSV line(s) {nums}: NPS TRANSFER_OUT/TRANSFER_IN must be a complete "
                    f"two-row scheme change. {how}"
                )
            cid = uuid.uuid4().hex
            try:
                check_group(group, f"(rows {', '.join(str(n) for n, _ in sorted(group))})")
            except IngestionError:
                raise
            for _n, idx in group:
                assigned[idx] = cid

    for idx, detail in ((idx, events[idx].detail) for _n, idx, _c in candidates):
        cid = assigned.get(idx) or detail.get("change_id")
        if not cid:
            raise IngestionError(f"Chavanni CSV: an NPS scheme change is missing its change_id. {how}")
        detail["nps_scheme_change"] = True
        detail["change_id"] = str(cid)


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
