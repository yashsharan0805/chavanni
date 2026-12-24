"""VRO-grade Look-through portfolio analysis, SEBI Feb-2026 MF overlap, and Plan Audit.

Issue #19 adds one look-through coverage base:
- the base is every share, ETF and mutual fund holding in scope at market value (SGB, EPF, PPF,
  bonds and other assets are outside it);
- coverage is only what a disclosure actually lists: for a fund worth V with listed rows adding
  up to w%, V x w% is covered (shares plus listed non-share rows such as debt/cash/trust units),
  and V x (100-w)% is uncovered `partial_disclosure` unless 100-w is within 0.5 rounding;
- an Indian ISIN's security type (characters 8-9) decides shares (01, including IN9 partly paid
  and DVR), trust units (23 InvIT / 25 REIT) and other non-shares; foreign ISINs use the feed
  asset type/section and fall back to share only for an equity fund; name checks apply only when
  there is no ISIN;
- companies are combined by ISIN across direct holdings, ETFs and funds; a disclosure row without
  an ISIN stays on its own row and is never merged by name;
- an unpriced holding is listed as uncovered with `price_missing` (value unknown, never zero) and
  uses the data-quality model from #17.
"""

from __future__ import annotations

import calendar
import re
from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, localcontext

from chavanni.core.config import DEFAULT_STALENESS_DAYS
from chavanni.core.ledger.disclosure_rows import (
    classify_listed_row,
    isin_security_kind,
)
from chavanni.core.ledger.disclosure_rows import valid_isin as _valid_isin
from chavanni.core.ledger.engine import (
    compute_holdings,
    replay_lots,
    scheme_class_on,
)
from chavanni.core.ledger.models import (
    HUNDRED,
    ZERO,
    HoldingSummary,
    Ledger,
    MfHoldingRow,
    ReplayResult,
    classify_asset_label,
)
from chavanni.core.ledger.quality import (
    DISCLOSURE_INVALID,
    DISCLOSURE_STALE,
    NO_DISCLOSURE,
    NOT_EQUITY,
    PARTIAL_DISCLOSURE,
    PRICE_MISSING,
    PRICE_STALE,
    UNKNOWN_CLASS,
    Quality,
    QualityReason,
    figure_quality,
    make_reason,
    price_is_stale,
    quality_payload,
    reason_label,
)
from chavanni.core.rounding import to_paisa

CENT = Decimal("0.01")
TENTH = Decimal("0.1")
# Individual disclosure weights are rounded (usually to 2-4 decimals); allow half a percentage
# point of drift across all rows before calling a disclosure untrustworthy.
WEIGHT_ROUNDING_TOLERANCE = Decimal("0.5")

BASE_DESCRIPTION = (
    "Base: shares, ETFs and mutual funds at market value. Excludes SGB, EPF, PPF, bonds and "
    "other assets."
)
COVERAGE_DESCRIPTION = (
    "Covered: direct shares plus disclosed fund and ETF holdings. Uncovered: partial or missing "
    "disclosure, old or untrusted weights, gold or debt, or no price."
)
STOCK_PCT_BASE = (
    "look-through company exposure (direct companies and fund/ETF holdings; non-share rows "
    "excluded)"
)

_BASE_KINDS = frozenset({"equity", "etf", "mutual_fund"})
_REIT_RE = re.compile(r"\b(?:reits?|real\s+estate\s+investment\s+trust)\b", re.IGNORECASE)
_INVIT_RE = re.compile(r"\b(?:invits?|infrastructure\s+investment\s+trust)\b", re.IGNORECASE)
_BOND_RE = re.compile(r"\b(?:bonds?|debentures?|ncds?)\b", re.IGNORECASE)
_DEBT_WORDS = (
    "debt",
    "gilt",
    "liquid",
    "overnight",
    "money market",
    "bond",
    "credit risk",
    "banking and psu",
    "duration",
    "fixed maturity",
    "target maturity",
    "income/debt",
)
_HYBRID_WORDS = (
    "hybrid",
    "balanced",
    "arbitrage",
    "multi asset",
    "asset allocation",
    "life cycle",
    "solution oriented",
    "retirement",
    "children",
)


@dataclass(frozen=True, slots=True)
class UnderlyingExposure:
    isin: str | None
    name: str
    sector: str
    market_cap: str
    direct_value: Decimal
    fund_value: Decimal
    total_value: Decimal
    direct_pct: Decimal
    fund_pct: Decimal
    total_pct: Decimal
    via_names: tuple[str, ...]
    no_isin: bool = False
    note: str | None = None


@dataclass(frozen=True, slots=True)
class UncoveredHolding:
    instrument_id: int
    name: str
    isin: str | None
    kind: str
    asset_class: str
    value: Decimal | None
    reason_code: str
    reason_label: str
    reason_detail: str | None = None
    disclosure_month: str | None = None


@dataclass(frozen=True, slots=True)
class FundLookThrough:
    instrument_id: int
    name: str
    isin: str | None
    kind: str
    asset_class: str
    asset_class_source: str
    market_value: Decimal | None
    status: str  # covered | partial | uncovered
    reason_code: str | None = None
    reason_label: str | None = None
    reason_detail: str | None = None
    disclosure_month: str | None = None
    disclosure_source: str | None = None
    listed_weight_pct: Decimal | None = None
    covered_value: Decimal | None = None
    uncovered_value: Decimal | None = None
    share_weight_pct: Decimal | None = None
    not_in_shares_weight_pct: Decimal | None = None
    not_in_shares_value: Decimal | None = None
    trust_units_weight_pct: Decimal | None = None
    trust_units_value: Decimal | None = None
    stocks_count: int = 0


@dataclass(frozen=True, slots=True)
class OverlapCell:
    scheme_a_id: int
    scheme_a_name: str
    scheme_b_id: int
    scheme_b_name: str
    overlap_pct: Decimal
    common_stocks: int


@dataclass(frozen=True, slots=True)
class BreakdownSlice:
    label: str
    value: Decimal
    pct: Decimal


@dataclass(frozen=True, slots=True)
class PlanAuditRow:
    instrument_id: int
    scheme_name: str
    isin: str | None
    plan_type: str
    market_value: Decimal
    ter: Decimal | None
    estimated_annual_drag: Decimal | None


@dataclass(frozen=True, slots=True)
class LookThroughReport:
    total_value: Decimal | None
    covered_value: Decimal
    uncovered_value: Decimal
    coverage_pct: Decimal | None
    not_in_shares_value: Decimal
    base_description: str
    coverage_description: str
    stock_pct_base: str
    coverage_quality: Quality
    effective_stocks: Decimal | None
    top_10_concentration_pct: Decimal | None
    underlying_stocks: list[UnderlyingExposure]
    funds: list[FundLookThrough]
    uncovered_holdings: list[UncoveredHolding]
    overlap_matrix: list[OverlapCell]
    asset_allocation: list[BreakdownSlice]
    sector_allocation: list[BreakdownSlice]
    market_cap_allocation: list[BreakdownSlice]
    plan_audit: list[PlanAuditRow]
    regular_plan_value: Decimal
    estimated_annual_commission_drag: Decimal


@dataclass(slots=True)
class _ExposureAcc:
    key: tuple[object, ...]
    isin: str | None
    name: str
    sector: str | None = None
    market_cap: str | None = None
    direct_value: Decimal = ZERO
    fund_value: Decimal = ZERO
    via_names: set[str] = field(default_factory=set)
    no_isin: bool = False
    note: str | None = None


@dataclass(slots=True)
class _BaseAnalysis:
    total_value: Decimal | None
    covered_value: Decimal
    uncovered_value: Decimal
    not_in_shares_value: Decimal
    base_holding_count: int
    funds: list[FundLookThrough]
    uncovered: list[UncoveredHolding]
    exposures: dict[tuple[object, ...], _ExposureAcc]
    stale_reasons: list[QualityReason] = field(default_factory=list)


def overlap(
    a: list[MfHoldingRow],
    b: list[MfHoldingRow],
    *,
    a_is_equity: bool = True,
    b_is_equity: bool = True,
) -> tuple[Decimal, int]:
    """SEBI Feb-2026 mutual fund overlap formula: Σ min(wA_i, wB_i), company shares only."""
    with localcontext() as ctx:
        ctx.prec = 120
        ctx.Emax = 999_999_999
        ctx.Emin = -999_999_999
        wa: dict[str, Decimal] = defaultdict(Decimal)
        for r in a:
            isin = _valid_isin(r.holding_isin)
            if not isin or _classify_disclosure_row(r, fund_is_equity=a_is_equity) != "share":
                continue
            wa[isin] += r.weight
        wb: dict[str, Decimal] = defaultdict(Decimal)
        for r in b:
            isin = _valid_isin(r.holding_isin)
            if not isin or _classify_disclosure_row(r, fund_is_equity=b_is_equity) != "share":
                continue
            wb[isin] += r.weight
        common = set(wa.keys()) & set(wb.keys())
        total = sum((min(wa[k], wb[k]) for k in common), ZERO)
        return min(HUNDRED, total).quantize(Decimal("0.1")), len(common)


def effective_stocks(weights_fraction: list[Decimal]) -> Decimal | None:
    """Herfindahl inverse: 1 / Σ w_i^2 where Σ w_i = 1."""
    with localcontext() as ctx:
        ctx.prec = 120
        ctx.Emax = 999_999_999
        ctx.Emin = -999_999_999
        clean = [w for w in weights_fraction if w > ZERO]
        if not clean:
            return None
        s = sum(clean, ZERO)
        if s <= ZERO:
            return None
        norm = [w / s for w in clean]
        denom = sum((w * w for w in norm), ZERO)
        if denom <= ZERO:
            return None
        return (Decimal("1") / denom).quantize(Decimal("0.1"))


def _month_key(month: str | None) -> str | None:
    """A stored YYYY-MM month, or None when its own format can't be read."""
    text = str(month or "").strip()
    match = re.fullmatch(r"(\d{4})-(\d{2})", text)
    if not match:
        return None
    year, mon = int(match.group(1)), int(match.group(2))
    if year < 1900 or year > 9999 or not 1 <= mon <= 12:
        return None
    return f"{year:04d}-{mon:02d}"


def _latest_month_rows(
    rows: list[MfHoldingRow], as_of: date | None = None
) -> list[MfHoldingRow]:
    """Rows of the newest valid disclosure month not after `as_of` (all if no date)."""
    if not rows:
        return []
    limit_key = as_of.strftime("%Y-%m") if as_of is not None else None
    valid: list[tuple[str, MfHoldingRow]] = []
    for row in rows:
        key = _month_key(row.month)
        if key is None:
            continue  # an unreadable month is ignored
        if limit_key is not None and key > limit_key:
            continue  # a month after the as-of date never wins
        valid.append((key, row))
    if not valid:
        return []
    latest_month = max(key for key, _row in valid)
    in_month = [row for key, row in valid if key == latest_month]
    sources = sorted({r.source for r in in_month})
    if len(sources) <= 1:
        return in_month
    # Pick a single preferred source deterministically so multiple feeds in one month never double-count
    chosen_source = sources[0]
    return [r for r in in_month if r.source == chosen_source]


def _money(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def _pct(value: Decimal) -> Decimal:
    return value.quantize(TENTH, rounding=ROUND_HALF_UP)


def _clean_meta(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned or cleaned == "Unclassified":
        return None
    return cleaned


def _is_reit_or_invit(name: str | None, ticker: str | None = None) -> bool:
    text = f"{name or ''} {ticker or ''}"
    return bool(_REIT_RE.search(text) or _INVIT_RE.search(text))


def _is_bond_like(name: str | None, ticker: str | None = None) -> bool:
    return bool(_BOND_RE.search(f"{name or ''} {ticker or ''}"))


def _lookthrough_isin(ledger: Ledger, isin: str | None) -> str | None:
    """Map an old linked ISIN to the surviving company ISIN so look-through joins them."""
    valid = _valid_isin(isin)
    if not valid:
        return None
    cache = ledger.memo.get("_lookthrough_isin_aliases")
    if not isinstance(cache, dict):
        cache = {}
        resolution = ledger.link_resolution or ledger.memo.get("_link_resolution")
        stored_isins = ledger.instrument_isins or ledger.memo.get("_instrument_isins")
        if resolution is not None and isinstance(stored_isins, dict):
            for stored_id, code in stored_isins.items():
                if not code:
                    continue
                survivor = resolution.survivor(int(stored_id))
                inst = ledger.instruments.get(survivor)
                if inst is not None and inst.isin:
                    cache[str(code).strip().upper()] = str(inst.isin).strip().upper()
        ledger.memo["_lookthrough_isin_aliases"] = cache
    return cache.get(valid, valid)


def _is_company_share(h: HoldingSummary) -> bool:
    """A direct holding follows the same listed-row rule; no-ISIN direct shares keep the name check."""
    if h.kind != "equity":
        return False
    kind = isin_security_kind(h.isin)
    if kind == "share":
        return True
    if kind in ("trust", "fund_unit", "not_share"):
        return False
    if kind == "foreign":
        return classify_listed_row(h.isin, h.name, "", None) == "share"
    # No readable ISIN: a direct equity holding is a company unless its name says otherwise.
    if _is_reit_or_invit(h.name, h.ticker) or _is_bond_like(h.name, h.ticker):
        return False
    if classify_listed_row(h.isin, h.name, "equity", None) != "share":
        return False  # cash-like name
    return True


def _direct_non_company_class(h: HoldingSummary) -> str:
    kind = isin_security_kind(h.isin)
    if kind == "trust":
        return "trust units"
    if kind == "fund_unit":
        return "fund units"
    if kind == "not_share":
        return "not a share"
    if kind == "missing" and _is_reit_or_invit(h.name, h.ticker):
        return "trust units"
    if _is_bond_like(h.name, h.ticker):
        return "bond"
    if classify_listed_row(h.isin, h.name, "equity", None) == "not_share":
        return "cash / non-share"
    return "other"


def _heading_family(category: str | None, sub_category: str | None) -> str | None:
    heading = f"{category or ''} {sub_category or ''}".strip().lower()
    if not heading:
        return None
    if "gold" in heading or "silver" in heading:
        return "gold"
    if any(word in heading for word in _DEBT_WORDS):
        return "debt"
    if any(word in heading for word in _HYBRID_WORDS):
        return "hybrid"
    if "fund of funds" in heading or "fof" in heading:
        return "fund of funds"
    if "overseas" in heading or "international" in heading:
        return "overseas"
    if "equity" in heading or "index" in heading or "etf" in heading:
        return "equity"
    return "other"


def _fund_asset_class(ledger: Ledger, h: HoldingSummary) -> tuple[str, str, str | None]:
    """(asset_class, source, detail) using the one fund classifier and its AMFI category.

    Never reads words from the instrument name here: `scheme_class_on` does that once, inside the
    fund classifier (PR #117), and the AMFI heading separates gold/debt/hybrid/other.
    """
    cls = scheme_class_on(ledger, h.instrument_id, ledger.as_of)
    family = _heading_family(h.category, h.sub_category)
    if cls.basis == "equity_oriented" and not cls.guessed:
        return "equity", cls.source, None
    if cls.guessed:
        if family in ("gold", "debt", "hybrid"):
            return (
                family,
                cls.source,
                f"{family.title()} by its AMFI category; the tax class is a guess, but this category is not equity.",
            )
        return (
            "unknown",
            cls.source,
            "The fund classifier could not settle this fund's asset class from its AMFI category.",
        )
    if family in ("gold", "debt", "hybrid", "fund of funds", "overseas"):
        return (
            family,
            cls.source,
            f"{family.title()} by the fund classifier and its AMFI category; not counted as equity.",
        )
    return (
        "other",
        cls.source,
        "Not an equity fund by the fund classifier and its AMFI category; not counted as equity.",
    )


def _fund_opens_lookthrough(asset_class: str) -> bool:
    """Open any fund/ETF with a disclosure except pure gold, pure debt and unknown class."""
    return asset_class not in ("gold", "debt", "unknown")


def equity_market_cap_eligibility(
    ledger: Ledger, holdings_list: list[HoldingSummary]
) -> tuple[int, int]:
    """Return (eligible_count, unpriced_count) for holdings eligible for equity market-cap mix."""
    eligible = 0
    unpriced = 0
    for h in holdings_list:
        if h.kind == "equity":
            if not _is_company_share(h):
                continue
        elif h.kind in ("etf", "mutual_fund"):
            asset_class, _source, _detail = _fund_asset_class(ledger, h)
            if not _fund_opens_lookthrough(asset_class) or asset_class == "other":
                continue
        else:
            continue
        eligible += 1
        if h.market_value is None:
            unpriced += 1
    return eligible, unpriced


def _classify_disclosure_row(row: MfHoldingRow, *, fund_is_equity: bool = True) -> str:
    """Return 'share', 'trust', 'not_share' or 'unidentified' for one listed disclosure row."""
    if row.is_hedged:
        return "not_share"
    return classify_listed_row(
        row.holding_isin, row.holding_name, row.asset_type, row.weight, industry=row.sector
    )


def _disclosure_row_kind(row: MfHoldingRow, *, fund_is_equity: bool = True) -> str:
    return _classify_disclosure_row(row, fund_is_equity=fund_is_equity)


def _month_end(month: str) -> date | None:
    key = _month_key(month)
    if key is None:
        return None
    year_s, month_s = key.split("-")
    year, mon = int(year_s), int(month_s)
    try:
        return date(year, mon, calendar.monthrange(year, mon)[1])
    except ValueError:
        return None


def _disclosure_stale_limit(staleness_days: Mapping[str, int] | None) -> int:
    if staleness_days and "mf_portfolios" in staleness_days:
        return max(1, int(staleness_days["mf_portfolios"]))
    return max(1, int(DEFAULT_STALENESS_DAYS.get("mf_portfolios", 40)))


def _allocate_cents(value: Decimal, weights: list[Decimal]) -> list[Decimal]:
    """Split a cent amount across weights; last slice keeps the rounding remainder."""
    if not weights:
        return []
    if len(weights) == 1:
        return [value]
    total_weight = sum(weights, ZERO)
    if total_weight <= ZERO:
        return [ZERO] * (len(weights) - 1) + [value]
    out: list[Decimal] = []
    allocated = ZERO
    for w in weights[:-1]:
        part = (value * w / total_weight).quantize(CENT, rounding=ROUND_HALF_UP)
        out.append(part)
        allocated += part
    out.append(value - allocated)
    return out


def _make_uncovered(
    h: HoldingSummary,
    value: Decimal | None,
    reason_code: str,
    *,
    asset_class: str,
    detail: str | None = None,
    disclosure_month: str | None = None,
) -> UncoveredHolding:
    return UncoveredHolding(
        instrument_id=h.instrument_id,
        name=h.name,
        isin=h.isin,
        kind=h.kind,
        asset_class=asset_class,
        value=value,
        reason_code=reason_code,
        reason_label=reason_label(reason_code),
        reason_detail=detail,
        disclosure_month=disclosure_month,
    )


def _make_fund(
    h: HoldingSummary,
    *,
    asset_class: str,
    source: str,
    value: Decimal | None,
    status: str,
    reason_code: str | None = None,
    reason_detail: str | None = None,
    disclosure_month: str | None = None,
    disclosure_source: str | None = None,
    listed_weight_pct: Decimal | None = None,
    covered_value: Decimal | None = None,
    uncovered_value: Decimal | None = None,
    share_weight_pct: Decimal | None = None,
    not_in_shares_weight_pct: Decimal | None = None,
    not_in_shares_value: Decimal | None = None,
    trust_units_weight_pct: Decimal | None = None,
    trust_units_value: Decimal | None = None,
    stocks_count: int = 0,
) -> FundLookThrough:
    return FundLookThrough(
        instrument_id=h.instrument_id,
        name=h.name,
        isin=h.isin,
        kind=h.kind,
        asset_class=asset_class,
        asset_class_source=source,
        market_value=value,
        status=status,
        reason_code=reason_code,
        reason_label=reason_label(reason_code) if reason_code else None,
        reason_detail=reason_detail,
        disclosure_month=disclosure_month,
        disclosure_source=disclosure_source,
        listed_weight_pct=listed_weight_pct,
        covered_value=covered_value,
        uncovered_value=uncovered_value,
        share_weight_pct=share_weight_pct,
        not_in_shares_weight_pct=not_in_shares_weight_pct,
        not_in_shares_value=not_in_shares_value,
        trust_units_weight_pct=trust_units_weight_pct,
        trust_units_value=trust_units_value,
        stocks_count=stocks_count,
    )


def _analyze_base(
    ledger: Ledger,
    holdings_list: list[HoldingSummary],
    *,
    staleness_days: Mapping[str, int] | None,
) -> _BaseAnalysis:
    funds: list[FundLookThrough] = []
    uncovered: list[UncoveredHolding] = []
    exposures: dict[tuple[object, ...], _ExposureAcc] = {}
    stale_reasons: list[QualityReason] = []
    base_count = 0
    priced_total = ZERO
    has_priced = False
    covered_value = ZERO
    uncovered_value = ZERO
    not_in_shares_total = ZERO

    def _exposure(
        key: tuple[object, ...],
        *,
        isin: str | None,
        name: str,
        sector: str | None,
        market_cap: str | None,
        no_isin: bool = False,
        note: str | None = None,
        via: str | None = None,
    ) -> _ExposureAcc:
        acc = exposures.get(key)
        if acc is None:
            acc = _ExposureAcc(
                key=key,
                isin=isin,
                name=name,
                sector=_clean_meta(sector),
                market_cap=_clean_meta(market_cap),
                no_isin=no_isin,
                note=note,
            )
            exposures[key] = acc
        else:
            if acc.sector is None:
                acc.sector = _clean_meta(sector)
            if acc.market_cap is None:
                acc.market_cap = _clean_meta(market_cap)
            if note and not acc.note:
                acc.note = note
        if via:
            acc.via_names.add(via)
        return acc

    def _uncovered_full_fund(
        h: HoldingSummary,
        value: Decimal | None,
        *,
        asset_class: str,
        source: str,
        code: str,
        detail: str | None,
        disclosure_month: str | None = None,
        disclosure_source: str | None = None,
    ) -> None:
        nonlocal uncovered_value
        funds.append(
            _make_fund(
                h,
                asset_class=asset_class,
                source=source,
                value=value,
                status="uncovered",
                reason_code=code,
                reason_detail=detail,
                disclosure_month=disclosure_month,
                disclosure_source=disclosure_source,
                covered_value=ZERO if value is not None else None,
                uncovered_value=value,
            )
        )
        if value is not None:
            uncovered_value += value
        uncovered.append(
            _make_uncovered(
                h,
                value,
                code,
                asset_class=asset_class,
                detail=detail,
                disclosure_month=disclosure_month,
            )
        )

    for h in holdings_list:
        if h.kind not in _BASE_KINDS:
            continue
        base_count += 1
        if h.market_value is None:
            if h.kind in ("etf", "mutual_fund"):
                asset_class, source, _detail = _fund_asset_class(ledger, h)
                funds.append(
                    _make_fund(
                        h,
                        asset_class=asset_class,
                        source=source,
                        value=None,
                        status="uncovered",
                        reason_code=PRICE_MISSING,
                        covered_value=None,
                        uncovered_value=None,
                    )
                )
            else:
                asset_class = "company" if _is_company_share(h) else _direct_non_company_class(h)
            uncovered.append(
                _make_uncovered(
                    h,
                    None,
                    PRICE_MISSING,
                    asset_class=asset_class,
                    detail=(
                        "No price is stored for this holding, so its market value is unknown and it "
                        "is not counted in the base total."
                    ),
                )
            )
            continue

        value = _money(h.market_value)
        priced_total += value
        has_priced = True
        if (
            h.price_source != "ledger"
            and h.price_date is not None
            and price_is_stale(
                h.kind, h.price_date, ledger.as_of, staleness_days=staleness_days
            )
        ):
            stale_reasons.append(make_reason(PRICE_STALE, count=1, value=value))

        if h.kind == "equity":
            if _is_company_share(h):
                covered_value += value
                raw_isin = h.isin.strip().upper() if h.isin and h.isin.strip() else None
                valid_isin = _lookthrough_isin(ledger, h.isin)
                if valid_isin:
                    key: tuple[object, ...] = ("isin", valid_isin)
                    label_isin = valid_isin
                    no_isin = False
                    note = None
                else:
                    key = ("noisin", "direct", h.instrument_id)
                    label_isin = raw_isin
                    no_isin = True
                    note = "No readable ISIN; shown on its own row and not merged by name."
                acc = _exposure(
                    key,
                    isin=label_isin,
                    name=h.name,
                    sector=h.sector,
                    market_cap=h.market_cap,
                    no_isin=no_isin,
                    note=note,
                )
                acc.direct_value += value
                continue

            uncovered_value += value
            asset_class = _direct_non_company_class(h)
            detail = (
                "A REIT/InvIT unit, bond or other non-share is not a company share for the "
                "single-stock warning or look-through companies."
            )
            uncovered.append(
                _make_uncovered(h, value, NOT_EQUITY, asset_class=asset_class, detail=detail)
            )
            continue

        # ETF or mutual fund.
        asset_class, source, cls_detail = _fund_asset_class(ledger, h)
        if not _fund_opens_lookthrough(asset_class):
            code = UNKNOWN_CLASS if asset_class == "unknown" else NOT_EQUITY
            _uncovered_full_fund(
                h,
                value,
                asset_class=asset_class,
                source=source,
                code=code,
                detail=cls_detail,
            )
            continue

        rows = _latest_month_rows(
            ledger.mf_holdings.get(h.instrument_id, []), as_of=ledger.as_of
        )
        if not rows:
            detail = (
                "No monthly portfolio disclosure is loaded for this fund or ETF for this date, "
                "so its holdings cannot be looked through."
            )
            _uncovered_full_fund(
                h,
                value,
                asset_class=asset_class,
                source=source,
                code=NO_DISCLOSURE,
                detail=detail,
            )
            continue

        month = rows[0].month
        disclosure_source = rows[0].source
        month_end = _month_end(month)
        limit = _disclosure_stale_limit(staleness_days)
        if month_end is None:
            detail = f"The disclosure month '{month}' is not valid, so it cannot be trusted."
            _uncovered_full_fund(
                h,
                value,
                asset_class=asset_class,
                source=source,
                code=DISCLOSURE_INVALID,
                detail=detail,
                disclosure_month=month,
                disclosure_source=disclosure_source,
            )
            continue
        age_days = max(0, (ledger.as_of - month_end).days)
        if age_days > limit:
            detail = (
                f"The latest disclosure is for {month}, older than the {limit}-day limit "
                f"({age_days} days old)."
            )
            _uncovered_full_fund(
                h,
                value,
                asset_class=asset_class,
                source=source,
                code=DISCLOSURE_STALE,
                detail=detail,
                disclosure_month=month,
                disclosure_source=disclosure_source,
            )
            continue

        bad_weight = False
        listed_weight = ZERO
        for r in rows:
            w = r.weight
            if not w.is_finite():
                bad_weight = True
                break
            listed_weight += w
        if (
            bad_weight
            or listed_weight <= ZERO
            or listed_weight > HUNDRED + WEIGHT_ROUNDING_TOLERANCE
        ):
            detail = (
                f"The disclosure weights add up to {listed_weight:.2f}%"
                if not bad_weight
                else "The disclosure has an invalid weight."
            )
            if not bad_weight and listed_weight > HUNDRED + WEIGHT_ROUNDING_TOLERANCE:
                detail += ", above 100% beyond rounding, so it cannot be trusted."
            elif listed_weight <= ZERO:
                detail = "The disclosure weights add up to zero, so it cannot be trusted."
            _uncovered_full_fund(
                h,
                value,
                asset_class=asset_class,
                source=source,
                code=DISCLOSURE_INVALID,
                detail=detail,
                disclosure_month=month,
                disclosure_source=disclosure_source,
            )
            continue

        ordered_rows = sorted(
            rows,
            key=lambda r: (
                (r.holding_isin or "").strip().upper(),
                r.holding_name or "",
                str(r.weight),
                r.asset_type,
                1 if r.is_hedged else 0,
                r.source,
            ),
        )
        share_groups: dict[tuple[object, ...], dict[str, object]] = {}
        trust_weight = ZERO
        other_not_share_weight = ZERO
        unidentified_weight = ZERO
        for idx, row in enumerate(ordered_rows):
            if row.weight == ZERO:
                continue
            row_kind = _classify_disclosure_row(
                row, fund_is_equity=(asset_class == "equity")
            )
            if row_kind == "share":
                valid_isin = _lookthrough_isin(ledger, row.holding_isin)
                raw_isin = (row.holding_isin or "").strip().upper() or None
                if valid_isin:
                    key: tuple[object, ...] = ("isin", valid_isin)
                    label_isin = valid_isin
                    no_isin = False
                    note = None
                else:
                    key = ("noisin", "fund", h.instrument_id, idx, row.holding_name)
                    label_isin = raw_isin
                    no_isin = True
                    note = (
                        "No ISIN on the fund/ETF disclosure; shown on its own row and not merged by name."
                    )
                slot = share_groups.get(key)
                if slot is None:
                    share_groups[key] = {
                        "weight": row.weight,
                        "row": row,
                        "isin": label_isin,
                        "no_isin": no_isin,
                        "note": note,
                    }
                else:
                    slot["weight"] = Decimal(slot["weight"]) + row.weight
            elif row_kind == "trust":
                trust_weight += row.weight
            elif row_kind == "not_share":
                other_not_share_weight += row.weight
            else:
                unidentified_weight += row.weight

        identified_weight = listed_weight - unidentified_weight
        fully_listed = (
            identified_weight > ZERO
            and (HUNDRED - identified_weight) <= WEIGHT_ROUNDING_TOLERANCE
        )
        if identified_weight <= ZERO:
            covered_fund_value = ZERO
            uncovered_fund_value = value
            displayed_listed_weight = ZERO
            weight_scale = Decimal("1")
        elif fully_listed:
            covered_fund_value = value
            uncovered_fund_value = ZERO
            displayed_listed_weight = HUNDRED
            weight_scale = HUNDRED / identified_weight
        else:
            uncovered_fund_value = _money(
                value * (HUNDRED - identified_weight) / HUNDRED
            )
            if uncovered_fund_value < ZERO:
                uncovered_fund_value = ZERO
            if uncovered_fund_value > value:
                uncovered_fund_value = value
            covered_fund_value = value - uncovered_fund_value
            displayed_listed_weight = identified_weight
            weight_scale = Decimal("1")

        sorted_share_keys = sorted(share_groups.keys(), key=repr)
        slice_weights: list[Decimal] = []
        slice_kinds: list[tuple[str, tuple[object, ...] | None]] = []
        for key in sorted_share_keys:
            slice_weights.append(Decimal(share_groups[key]["weight"]))
            slice_kinds.append(("share", key))
        if trust_weight != ZERO:
            slice_weights.append(trust_weight)
            slice_kinds.append(("trust", None))
        if other_not_share_weight != ZERO:
            slice_weights.append(other_not_share_weight)
            slice_kinds.append(("not_share", None))
        allocated = _allocate_cents(covered_fund_value, slice_weights)
        trust_value_total = ZERO
        other_not_share_value_total = ZERO
        for (kind_name, key_opt), contrib in zip(slice_kinds, allocated, strict=True):
            if kind_name == "share":
                assert key_opt is not None
                slot = share_groups[key_opt]
                row_obj = slot["row"]
                assert isinstance(row_obj, MfHoldingRow)
                acc = _exposure(
                    key_opt,
                    isin=slot["isin"] if isinstance(slot["isin"], str) else None,
                    name=row_obj.holding_name or str(slot["isin"] or "Unnamed holding"),
                    sector=row_obj.sector,
                    market_cap=row_obj.market_cap,
                    no_isin=bool(slot["no_isin"]),
                    note=slot["note"] if isinstance(slot["note"], str) else None,
                    via=h.name,
                )
                acc.fund_value += contrib
            elif kind_name == "trust":
                trust_value_total += contrib
            else:
                other_not_share_value_total += contrib

        listed_not_in_shares_value = trust_value_total + other_not_share_value_total
        not_in_shares_total += listed_not_in_shares_value
        covered_value += covered_fund_value

        share_weight_raw = sum(
            (Decimal(slot["weight"]) for slot in share_groups.values()), ZERO
        )
        listed_not_in_shares_weight = trust_weight + other_not_share_weight
        share_weight_pct = _pct(share_weight_raw * weight_scale)
        trust_weight_pct = _pct(trust_weight * weight_scale)
        not_in_shares_weight_pct = _pct(listed_not_in_shares_weight * weight_scale)
        if fully_listed:
            status = "covered"
            reason_code: str | None = None
            reason_detail: str | None = None
        else:
            status = "partial"
            reason_code = PARTIAL_DISCLOSURE
            if unidentified_weight > ZERO:
                reason_detail = (
                    "The disclosure has rows it cannot identify; "
                    f"{_pct(max(identified_weight, ZERO)):.1f}% of this fund is listed in "
                    "rows it can classify."
                )
            else:
                reason_detail = (
                    f"The disclosure lists only {_pct(identified_weight):.1f}% of this fund."
                )
            uncovered_value += uncovered_fund_value
            uncovered.append(
                _make_uncovered(
                    h,
                    uncovered_fund_value,
                    PARTIAL_DISCLOSURE,
                    asset_class=asset_class,
                    detail=reason_detail,
                    disclosure_month=month,
                )
            )
        funds.append(
            _make_fund(
                h,
                asset_class=asset_class,
                source=source,
                value=value,
                status=status,
                reason_code=reason_code,
                reason_detail=reason_detail,
                disclosure_month=month,
                disclosure_source=disclosure_source,
                listed_weight_pct=_pct(displayed_listed_weight),
                covered_value=covered_fund_value,
                uncovered_value=uncovered_fund_value,
                share_weight_pct=share_weight_pct,
                not_in_shares_weight_pct=not_in_shares_weight_pct,
                not_in_shares_value=listed_not_in_shares_value,
                trust_units_weight_pct=trust_weight_pct,
                trust_units_value=trust_value_total,
                stocks_count=len(sorted_share_keys),
            )
        )

    total_value = priced_total if has_priced else None
    return _BaseAnalysis(
        total_value=total_value,
        covered_value=covered_value,
        uncovered_value=uncovered_value,
        not_in_shares_value=not_in_shares_total,
        base_holding_count=base_count,
        funds=funds,
        uncovered=uncovered,
        exposures=exposures,
        stale_reasons=stale_reasons,
    )


def _merge_uncovered(rows: list[UncoveredHolding]) -> list[UncoveredHolding]:
    grouped: dict[tuple[int, str], UncoveredHolding] = {}
    for row in rows:
        key = (row.instrument_id, row.reason_code)
        prev = grouped.get(key)
        if prev is None:
            grouped[key] = row
        elif prev.value is None or row.value is None:
            grouped[key] = UncoveredHolding(
                instrument_id=prev.instrument_id,
                name=prev.name,
                isin=prev.isin,
                kind=prev.kind,
                asset_class=prev.asset_class,
                value=None,
                reason_code=prev.reason_code,
                reason_label=prev.reason_label,
                reason_detail=prev.reason_detail,
                disclosure_month=prev.disclosure_month,
            )
        else:
            grouped[key] = UncoveredHolding(
                instrument_id=prev.instrument_id,
                name=prev.name,
                isin=prev.isin,
                kind=prev.kind,
                asset_class=prev.asset_class,
                value=prev.value + row.value,
                reason_code=prev.reason_code,
                reason_label=prev.reason_label,
                reason_detail=prev.reason_detail or row.reason_detail,
                disclosure_month=prev.disclosure_month or row.disclosure_month,
            )
    return sorted(
        grouped.values(),
        key=lambda u: (u.reason_code, -(u.value or ZERO), u.name, u.instrument_id),
    )


def _merge_funds(rows: list[FundLookThrough]) -> list[FundLookThrough]:
    grouped: dict[int, FundLookThrough] = {}
    for row in rows:
        prev = grouped.get(row.instrument_id)
        if prev is None:
            grouped[row.instrument_id] = row
            continue
        def _sum(a: Decimal | None, b: Decimal | None) -> Decimal | None:
            if a is None or b is None:
                return None
            return a + b

        grouped[row.instrument_id] = FundLookThrough(
            instrument_id=prev.instrument_id,
            name=prev.name,
            isin=prev.isin,
            kind=prev.kind,
            asset_class=prev.asset_class,
            asset_class_source=prev.asset_class_source,
            market_value=_sum(prev.market_value, row.market_value),
            status=prev.status if prev.status == row.status else (
                "partial" if "partial" in (prev.status, row.status) else prev.status
            ),
            reason_code=prev.reason_code or row.reason_code,
            reason_label=prev.reason_label or row.reason_label,
            reason_detail=prev.reason_detail or row.reason_detail,
            disclosure_month=prev.disclosure_month or row.disclosure_month,
            disclosure_source=prev.disclosure_source or row.disclosure_source,
            listed_weight_pct=prev.listed_weight_pct
            if prev.listed_weight_pct is not None
            else row.listed_weight_pct,
            covered_value=_sum(prev.covered_value, row.covered_value),
            uncovered_value=_sum(prev.uncovered_value, row.uncovered_value),
            share_weight_pct=prev.share_weight_pct
            if prev.share_weight_pct is not None
            else row.share_weight_pct,
            not_in_shares_weight_pct=prev.not_in_shares_weight_pct
            if prev.not_in_shares_weight_pct is not None
            else row.not_in_shares_weight_pct,
            not_in_shares_value=_sum(prev.not_in_shares_value, row.not_in_shares_value),
            trust_units_weight_pct=prev.trust_units_weight_pct
            if prev.trust_units_weight_pct is not None
            else row.trust_units_weight_pct,
            trust_units_value=_sum(prev.trust_units_value, row.trust_units_value),
            stocks_count=max(prev.stocks_count, row.stocks_count),
        )
    return sorted(grouped.values(), key=lambda f: (-(f.market_value or ZERO), f.name, f.instrument_id))


def _merge_analyses(analyses: list[_BaseAnalysis]) -> _BaseAnalysis:
    total_values = [a.total_value for a in analyses if a.total_value is not None]
    total_value = sum(total_values, ZERO) if total_values else None
    covered_value = sum((a.covered_value for a in analyses), ZERO)
    uncovered_value = sum((a.uncovered_value for a in analyses), ZERO)
    not_in_shares_value = sum((a.not_in_shares_value for a in analyses), ZERO)
    base_count = sum(a.base_holding_count for a in analyses)
    funds = _merge_funds([f for a in analyses for f in a.funds])
    uncovered = _merge_uncovered([u for a in analyses for u in a.uncovered])
    exposures: dict[tuple[object, ...], _ExposureAcc] = {}
    for analysis in analyses:
        for key, acc in analysis.exposures.items():
            prev = exposures.get(key)
            if prev is None:
                exposures[key] = _ExposureAcc(
                    key=acc.key,
                    isin=acc.isin,
                    name=acc.name,
                    sector=acc.sector,
                    market_cap=acc.market_cap,
                    direct_value=acc.direct_value,
                    fund_value=acc.fund_value,
                    via_names=set(acc.via_names),
                    no_isin=acc.no_isin,
                    note=acc.note,
                )
            else:
                prev.direct_value += acc.direct_value
                prev.fund_value += acc.fund_value
                prev.via_names.update(acc.via_names)
                prev.sector = prev.sector or acc.sector
                prev.market_cap = prev.market_cap or acc.market_cap
                prev.note = prev.note or acc.note
    return _BaseAnalysis(
        total_value=total_value,
        covered_value=covered_value,
        uncovered_value=uncovered_value,
        not_in_shares_value=not_in_shares_value,
        base_holding_count=base_count,
        funds=funds,
        uncovered=uncovered,
        exposures=exposures,
        stale_reasons=[r for a in analyses for r in a.stale_reasons],
    )


def _coverage_quality(base: _BaseAnalysis) -> Quality:
    reasons: list[QualityReason] = []
    for u in base.uncovered:
        reasons.append(
            make_reason(
                u.reason_code,
                count=1,
                value=u.value,
                detail=u.reason_detail,
            )
        )
    reasons.extend(base.stale_reasons)
    if base.base_holding_count == 0:
        return figure_quality(
            "look_through",
            reasons,
            empty=True,
            empty_note="No shares, ETFs or funds in this scope — nothing to look through.",
        )
    return figure_quality(
        "look_through",
        reasons,
        figure_known=base.total_value is not None,
    )


def compute_look_through(
    ledger: Ledger,
    *,
    pan: str | None = None,
    bucket: str | None = None,
    holdings_list: list[HoldingSummary] | None = None,
    staleness_days: Mapping[str, int] | None = None,
    replay: ReplayResult | None = None,
) -> LookThroughReport:
    """Compute look-through coverage, exposures, SEBI overlap, allocations, and plan audit."""
    with localcontext() as ctx:
        # Accepted 15-digit event edits can make values exceed the default 28-digit context.
        ctx.prec = 120
        ctx.Emax = 999_999_999
        ctx.Emin = -999_999_999
        return _compute_look_through(
            ledger,
            pan=pan,
            bucket=bucket,
            holdings_list=holdings_list,
            staleness_days=staleness_days,
            replay=replay,
        )


def _compute_look_through(
    ledger: Ledger,
    *,
    pan: str | None = None,
    bucket: str | None = None,
    holdings_list: list[HoldingSummary] | None = None,
    staleness_days: Mapping[str, int] | None = None,
    replay: ReplayResult | None = None,
) -> LookThroughReport:
    rep = replay
    if holdings_list is None:
        if rep is None:
            rep = replay_lots(ledger)
        holdings_list = compute_holdings(ledger, rep, pan=pan, bucket=bucket)

    if pan is None and ledger.pans:
        if rep is None:
            rep = replay_lots(ledger)
        analyses = [
            _analyze_base(
                ledger,
                compute_holdings(ledger, rep, pan=p, bucket=bucket),
                staleness_days=staleness_days,
            )
            for p in sorted(ledger.pans)
        ]
        base = _merge_analyses(analyses)
    else:
        base = _analyze_base(ledger, holdings_list, staleness_days=staleness_days)

    coverage_quality = _coverage_quality(base)
    total_value = base.total_value
    covered_value = base.covered_value
    uncovered_value = base.uncovered_value
    coverage_pct = (
        _pct(covered_value / total_value * HUNDRED)
        if total_value is not None and total_value > ZERO
        else (Decimal("0.0") if total_value == ZERO else None)
    )
    if base.uncovered and coverage_pct is not None and coverage_pct >= HUNDRED:
        # Something is left out (for example a holding with no price): never show 100.0%.
        coverage_pct = Decimal("99.9")

    # 1. Asset allocation across the whole portfolio (unchanged overview mix; all priced holdings).
    total_portfolio = sum(
        (
            h.market_value
            for h in holdings_list
            if h.market_value is not None and h.market_value > ZERO
        ),
        ZERO,
    )
    bucket_totals: dict[str, Decimal] = defaultdict(Decimal)
    for h in holdings_list:
        val = h.market_value or ZERO
        if val <= ZERO:
            continue
        lbl = classify_asset_label(
            h.kind,
            h.scheme_basis,
            name=h.name,
            category=h.category,
            sub_category=h.sub_category,
            ticker=h.ticker,
            guessed=h.scheme_basis_source == "guess",
        )
        bucket_totals[lbl] += val
    asset_allocation = [
        BreakdownSlice(
            label=k,
            value=_money(v),
            pct=_pct(v / total_portfolio * HUNDRED) if total_portfolio > ZERO else Decimal("0.0"),
        )
        for k, v in sorted(bucket_totals.items(), key=lambda x: x[1], reverse=True)
    ]

    # 2. Build company exposures from the merged base. A company's percentage is its share of
    # look-through company exposure (all real companies, direct plus through funds/ETFs); each
    # covered fund's not-in-shares cash/debt part is not a company and is excluded.
    exposure_values = [
        (acc, acc.direct_value + acc.fund_value)
        for acc in base.exposures.values()
        if acc.direct_value + acc.fund_value > ZERO
    ]
    company_total = sum((val for _, val in exposure_values), ZERO)
    underlying: list[UnderlyingExposure] = []
    for acc, total_val in exposure_values:
        underlying.append(
            UnderlyingExposure(
                isin=acc.isin,
                name=acc.name,
                sector=acc.sector or "Unclassified",
                market_cap=acc.market_cap or "Unclassified",
                direct_value=acc.direct_value,
                fund_value=acc.fund_value,
                total_value=total_val,
                direct_pct=_pct(acc.direct_value / company_total * HUNDRED)
                if company_total > ZERO
                else Decimal("0.0"),
                fund_pct=_pct(acc.fund_value / company_total * HUNDRED)
                if company_total > ZERO
                else Decimal("0.0"),
                total_pct=_pct(total_val / company_total * HUNDRED)
                if company_total > ZERO
                else Decimal("0.0"),
                via_names=tuple(sorted(acc.via_names)),
                no_isin=acc.no_isin,
                note=acc.note,
            )
        )
    underlying.sort(key=lambda u: (-u.total_value, u.isin or "", u.name))
    weights = [u.total_value / company_total for u in underlying] if company_total > ZERO else []
    eff_stocks = effective_stocks(weights)
    top_10 = (
        min(HUNDRED, sum((u.total_pct for u in underlying[:10]), ZERO)).quantize(TENTH)
        if underlying
        else None
    )

    sector_totals: dict[str, Decimal] = defaultdict(Decimal)
    cap_totals: dict[str, Decimal] = defaultdict(Decimal)
    for u in underlying:
        sector_totals[u.sector] += u.total_value
        cap_totals[u.market_cap] += u.total_value
    sector_allocation = [
        BreakdownSlice(
            label=k,
            value=_money(v),
            pct=_pct(v / company_total * HUNDRED) if company_total > ZERO else Decimal("0.0"),
        )
        for k, v in sorted(sector_totals.items(), key=lambda x: x[1], reverse=True)
    ]
    cap_allocation = [
        BreakdownSlice(
            label=k,
            value=_money(v),
            pct=_pct(v / company_total * HUNDRED) if company_total > ZERO else Decimal("0.0"),
        )
        for k, v in sorted(cap_totals.items(), key=lambda x: x[1], reverse=True)
    ]

    # 3. Plan audit (all mutual funds, including debt/regular plans).
    plan_audit: list[PlanAuditRow] = []
    regular_val = ZERO
    total_drag = ZERO
    for h in holdings_list:
        if h.kind != "mutual_fund":
            continue
        val = h.market_value or ZERO
        if val <= ZERO:
            continue
        plan_t = (h.plan_type or ("regular" if "regular" in h.name.lower() else "direct")).lower()
        drag: Decimal | None = None
        if plan_t == "regular":
            regular_val += val
            spread = Decimal("0.0075")
            if h.ter is not None and h.ter > ZERO:
                spread = min(spread, h.ter / HUNDRED)
            drag = _money(val * spread)
            total_drag += drag
        plan_audit.append(
            PlanAuditRow(
                instrument_id=h.instrument_id,
                scheme_name=h.name,
                isin=h.isin,
                plan_type=plan_t,
                market_value=_money(val),
                ter=h.ter,
                estimated_annual_drag=drag,
            )
        )

    # 4. Pairwise MF overlap matrix (opened mutual funds with listed company shares).
    covered_mf = [
        f
        for f in base.funds
        if f.kind == "mutual_fund"
        and f.status in ("covered", "partial")
        and f.disclosure_month is not None
        and (f.share_weight_pct or ZERO) > ZERO
    ]
    mf_latest_rows = {
        f.instrument_id: _latest_month_rows(
            ledger.mf_holdings.get(f.instrument_id, []), as_of=ledger.as_of
        )
        for f in covered_mf
    }
    overlap_matrix: list[OverlapCell] = []
    for i in range(len(covered_mf)):
        a = covered_mf[i]
        for j in range(len(covered_mf)):
            b = covered_mf[j]
            pct, cnt = overlap(
                mf_latest_rows[a.instrument_id],
                mf_latest_rows[b.instrument_id],
                a_is_equity=(a.asset_class == "equity"),
                b_is_equity=(b.asset_class == "equity"),
            )
            overlap_matrix.append(
                OverlapCell(
                    scheme_a_id=a.instrument_id,
                    scheme_a_name=a.name,
                    scheme_b_id=b.instrument_id,
                    scheme_b_name=b.name,
                    overlap_pct=pct,
                    common_stocks=cnt,
                )
            )

    return LookThroughReport(
        total_value=total_value,
        covered_value=covered_value,
        uncovered_value=uncovered_value,
        coverage_pct=coverage_pct,
        not_in_shares_value=base.not_in_shares_value,
        base_description=BASE_DESCRIPTION,
        coverage_description=COVERAGE_DESCRIPTION,
        stock_pct_base=STOCK_PCT_BASE,
        coverage_quality=coverage_quality,
        effective_stocks=eff_stocks,
        top_10_concentration_pct=top_10,
        underlying_stocks=underlying,
        funds=base.funds,
        uncovered_holdings=base.uncovered,
        overlap_matrix=overlap_matrix,
        asset_allocation=asset_allocation,
        sector_allocation=sector_allocation,
        market_cap_allocation=cap_allocation,
        plan_audit=sorted(
            plan_audit,
            key=lambda p: (0 if p.plan_type == "regular" else 1, -p.market_value),
        ),
        regular_plan_value=regular_val,
        estimated_annual_commission_drag=total_drag,
    )


def _money_text(value: Decimal | None) -> str | None:
    return f"{to_paisa(value):.2f}" if value is not None else None


def _pct_text(value: Decimal | None) -> str | None:
    return f"{value:.1f}" if value is not None else None


def lookthrough_payload(
    lt: LookThroughReport, *, pan_id: str | None = None
) -> dict[str, object]:
    """One JSON-ready shape shared by the Web API and MCP so their numbers match exactly."""
    return {
        "base_description": lt.base_description,
        "coverage_description": lt.coverage_description,
        "stock_pct_base": lt.stock_pct_base,
        "total_value": _money_text(lt.total_value),
        "covered_value": f"{to_paisa(lt.covered_value):.2f}",
        "uncovered_value": f"{to_paisa(lt.uncovered_value):.2f}",
        "coverage_pct": _pct_text(lt.coverage_pct),
        "not_in_shares_value": f"{to_paisa(lt.not_in_shares_value):.2f}",
        "coverage_quality": quality_payload(lt.coverage_quality, pan_id=pan_id),
        "effective_stocks": str(lt.effective_stocks) if lt.effective_stocks is not None else None,
        "top_10_concentration_pct": _pct_text(lt.top_10_concentration_pct),
        "underlying_stocks": [
            {
                "isin": u.isin,
                "name": u.name,
                "sector": u.sector,
                "market_cap": u.market_cap,
                "direct_value": f"{to_paisa(u.direct_value):.2f}",
                "fund_value": f"{to_paisa(u.fund_value):.2f}",
                "total_value": f"{to_paisa(u.total_value):.2f}",
                "direct_pct": _pct_text(u.direct_pct),
                "fund_pct": _pct_text(u.fund_pct),
                "total_pct": _pct_text(u.total_pct),
                "via_names": list(u.via_names),
                "no_isin": u.no_isin,
                "note": u.note,
            }
            for u in lt.underlying_stocks
        ],
        "funds": [
            {
                "instrument_id": f.instrument_id,
                "name": f.name,
                "isin": f.isin,
                "kind": f.kind,
                "asset_class": f.asset_class,
                "asset_class_source": f.asset_class_source,
                "market_value": _money_text(f.market_value),
                "status": f.status,
                "reason_code": f.reason_code,
                "reason_label": f.reason_label,
                "reason_detail": f.reason_detail,
                "disclosure_month": f.disclosure_month,
                "disclosure_source": f.disclosure_source,
                "listed_weight_pct": _pct_text(f.listed_weight_pct),
                "covered_value": _money_text(f.covered_value),
                "uncovered_value": _money_text(f.uncovered_value),
                "share_weight_pct": _pct_text(f.share_weight_pct),
                "not_in_shares_weight_pct": _pct_text(f.not_in_shares_weight_pct),
                "not_in_shares_value": _money_text(f.not_in_shares_value),
                "trust_units_weight_pct": _pct_text(f.trust_units_weight_pct),
                "trust_units_value": _money_text(f.trust_units_value),
                "stocks_count": f.stocks_count,
            }
            for f in lt.funds
        ],
        "uncovered_holdings": [
            {
                "instrument_id": u.instrument_id,
                "name": u.name,
                "isin": u.isin,
                "kind": u.kind,
                "asset_class": u.asset_class,
                "value": _money_text(u.value),
                "reason_code": u.reason_code,
                "reason_label": u.reason_label,
                "reason_detail": u.reason_detail,
                "disclosure_month": u.disclosure_month,
            }
            for u in lt.uncovered_holdings
        ],
        "overlap_matrix": [
            {
                "scheme_a_id": c.scheme_a_id,
                "scheme_a_name": c.scheme_a_name,
                "scheme_b_id": c.scheme_b_id,
                "scheme_b_name": c.scheme_b_name,
                "overlap_pct": _pct_text(c.overlap_pct),
                "common_stocks": c.common_stocks,
            }
            for c in lt.overlap_matrix
        ],
        "asset_allocation": [
            {"label": s.label, "value": f"{to_paisa(s.value):.2f}", "pct": _pct_text(s.pct)}
            for s in lt.asset_allocation
        ],
        "sector_allocation": [
            {"label": s.label, "value": f"{to_paisa(s.value):.2f}", "pct": _pct_text(s.pct)}
            for s in lt.sector_allocation
        ],
        "market_cap_allocation": [
            {"label": s.label, "value": f"{to_paisa(s.value):.2f}", "pct": _pct_text(s.pct)}
            for s in lt.market_cap_allocation
        ],
        "plan_audit": [
            {
                "instrument_id": p.instrument_id,
                "scheme_name": p.scheme_name,
                "isin": p.isin,
                "plan_type": p.plan_type,
                "market_value": f"{to_paisa(p.market_value):.2f}",
                "ter": str(p.ter) if p.ter is not None else None,
                "estimated_annual_drag": _money_text(p.estimated_annual_drag),
            }
            for p in lt.plan_audit
        ],
        "regular_plan_value": f"{to_paisa(lt.regular_plan_value):.2f}",
        "estimated_annual_commission_drag": f"{to_paisa(lt.estimated_annual_commission_drag):.2f}",
    }
