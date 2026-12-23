"""Proactive Overview right-margin risk, tax, and freshness notes."""

from __future__ import annotations

import hashlib
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, localcontext

from chavanni.core.analytics.lookthrough import LookThroughReport, compute_look_through
from chavanni.core.config import Config
from chavanni.core.ledger.engine import compute_holdings, compute_reconcile, indian_fy, replay_lots
from chavanni.core.ledger.models import HUNDRED, ZERO, HoldingSummary, Ledger, ReplayResult
from chavanni.core.ledger.settlement import find_possible_double_counts
from chavanni.core.log_redaction import redact_text
from chavanni.core.settings import source_staleness_limit
from chavanni.core.tax.gains import has_approaching_ltcg_lot, realized_gains
from chavanni.core.tax.rules import format_inr, section_label


@dataclass(frozen=True, slots=True)
class RiskNote:
    note_key: str
    severity: str  # warning | info | error
    title: str
    body: str
    link_path: str
    link_label: str


def _fingerprint(parts: list[str]) -> str:
    """Short stable digest of the safe fields that make a note's problem what it is."""
    payload = "\n".join(sorted(parts))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def _safe_pan_id(pan: str, pan_ids: Mapping[str, str]) -> str:
    """Opaque `pans.pan_id` for a note key; never the raw PAN if it is missing from the map."""
    return pan_ids.get(pan) or _fingerprint([pan])


def _band(value: Decimal, width: Decimal) -> int:
    """Floor a non-negative percentage into fixed-width bands for stable note keys."""
    return int(value // width)


def _fmt_inr_compact(val: Decimal) -> str:
    with localcontext() as ctx:
        ctx.prec = 120
        ctx.Emax = 999_999_999
        ctx.Emin = -999_999_999
        if val >= Decimal("10000000"):
            return f"₹{(val / Decimal('10000000')):.2f} Cr"
        if val >= Decimal("100000"):
            return f"₹{(val / Decimal('100000')):.2f} L"
        return f"₹{val:,.0f}"


def compute_risk_notes(
    ledger: Ledger,
    config: Config,
    *,
    dismissed: dict[str, tuple[str, str | None]],
    pan_ids: Mapping[str, str],
    pan: str | None = None,
    holdings_list: list[HoldingSummary] | None = None,
    lookthrough: LookThroughReport | None = None,
    replay: ReplayResult | None = None,
    staleness_days: Mapping[str, int] | None = None,
) -> list[RiskNote]:
    """Generate concise, actionable margin notes for the Overview screen.

    `pan_ids` maps each PAN to its opaque id (`chavanni.core.pans.pan_ids`). Note keys and links
    use that id, never the PAN: note keys travel in URL paths when a note is dismissed.
    """
    today = ledger.as_of
    limits = staleness_days if staleness_days is not None else config.staleness_days
    rep = replay if replay is not None else replay_lots(ledger)
    h_list = holdings_list if holdings_list is not None else compute_holdings(ledger, rep, pan=pan)
    lt = (
        lookthrough
        if lookthrough is not None
        else compute_look_through(
            ledger,
            pan=pan,
            holdings_list=h_list,
            staleness_days=limits,
            replay=rep,
        )
    )
    notes: list[RiskNote] = []

    # 1. Reconcile mismatches
    reconcile_rows = compute_reconcile(ledger, pan=pan)
    mismatches = [r for r in reconcile_rows if r.status == "mismatch"]
    if mismatches:
        # Key: count + digest of each mismatch's internal account/instrument ids, statement date,
        # reported/computed units and difference. A new, different or larger mismatch is a new key;
        # no PAN or account number enters it.
        mismatch_parts = [
            f"{r.account_id}:{r.instrument_id}:{r.as_of.isoformat()}:{r.reported_units:.4f}:"
            f"{r.computed_units:.4f}:{r.diff_units:.4f}"
            for r in mismatches
        ]
        notes.append(
            RiskNote(
                note_key=f"reconcile:mismatches:{len(mismatches)}:{_fingerprint(mismatch_parts)}",
                severity="warning",
                title=f"{len(mismatches)} statement balance mismatch{'es' if len(mismatches) > 1 else ''}",
                body=f"{mismatches[0].instrument_name} differs by {mismatches[0].diff_units:+.3f} units vs statement.",
                link_path="/reconcile",
                link_label="Review Reconcile",
            )
        )

    # 1b. Shares counted twice: broker trades plus a depository row for the same shares (#14)
    doubles = [d for d in find_possible_double_counts(ledger) if pan is None or d.pan == pan]
    if doubles:
        # Key: count + digest of each holding's opaque pan id, instrument id, units, depository
        # kind and event ids; never a PAN or account label/number.
        double_parts = [
            f"{_safe_pan_id(d.pan, pan_ids)}:{d.instrument_id}:{d.units:.4f}:{d.depository_noun}:"
            f"{','.join(str(i) for i in d.depository_event_ids)}"
            for d in sorted(doubles, key=lambda x: (x.pan, x.instrument_id))
        ]
        notes.append(
            RiskNote(
                note_key=f"reconcile:double_counts:{len(doubles)}:{_fingerprint(double_parts)}",
                severity="warning",
                title=f"{len(doubles)} holding{'s' if len(doubles) > 1 else ''} may be counted twice",
                body=(
                    f"{doubles[0].instrument_name}: {doubles[0].units:.3f} units appear as broker trades "
                    f"and as a {doubles[0].depository_noun}. Undo the depository import and import again."
                ),
                link_path="/reconcile",
                link_label="Review Reconcile",
            )
        )

    # 1c. Look-through coverage: say exactly what is covered and what is left out (issue #19).
    uncovered_rows = list(getattr(lt, "uncovered_holdings", ()) or ())
    covered_val = getattr(lt, "covered_value", None)
    total_val = getattr(lt, "total_value", None)
    uncovered_val = getattr(lt, "uncovered_value", None)
    cov_pct = getattr(lt, "coverage_pct", None)
    if uncovered_rows and covered_val is not None and uncovered_val is not None:
        counts: dict[str, tuple[str, int]] = {}
        for u in uncovered_rows:
            label = getattr(u, "reason_label", None) or getattr(u, "reason_code", "uncovered")
            code = getattr(u, "reason_code", label)
            prev = counts.get(code)
            counts[code] = (label, (prev[1] if prev else 0) + 1)
        reason_parts = [f"{label}: {count}" for label, count in sorted(counts.values())]
        display_pct = cov_pct
        if display_pct is not None and display_pct >= HUNDRED:
            display_pct = Decimal("99.9")
        if total_val is not None and display_pct is not None:
            n_unc = len(uncovered_rows)
            body = (
                f"{format_inr(uncovered_val, 2)} outside shares in {n_unc} uncovered "
                f"holding{'s' if n_unc != 1 else ''} ({', '.join(reason_parts)}). "
                f"{format_inr(covered_val, 2)} of {format_inr(total_val, 2)} covered "
                f"({display_pct:.1f}%)."
            )
            if any(getattr(u, "value", None) is None for u in uncovered_rows):
                body = body[:-1] + " Some unpriced."
        else:
            n_unc = len(uncovered_rows)
            body = (
                f"No priced shares, ETFs or funds. {n_unc} held holding"
                f"{'s' if n_unc != 1 else ''} have no price ({', '.join(reason_parts)})."
            )
        scope_key = _safe_pan_id(pan, pan_ids) if pan else "family"
        band = _band(cov_pct, Decimal("5")) if cov_pct is not None else -1
        cov_parts = [
            f"{getattr(u, 'instrument_id', 0)}:{getattr(u, 'reason_code', '')}"
            for u in sorted(
                uncovered_rows,
                key=lambda u: (
                    getattr(u, "instrument_id", 0),
                    getattr(u, "reason_code", ""),
                ),
            )
        ]
        notes.append(
            RiskNote(
                note_key=f"coverage:{scope_key}:{len(cov_parts)}:{band}:{_fingerprint(cov_parts)}",
                severity="warning",
                title=(
                    f"Look-through covers {min(cov_pct, Decimal('99.9')):.1f}%"
                    if cov_pct is not None
                    else "Look-through coverage incomplete"
                ),
                body=body,
                link_path="/overlap",
                link_label="Inspect look-through",
            )
        )

    # 2. Regular plan drag (VRO-style alert)
    if lt.regular_plan_value > ZERO:
        # Key: count + digest of each regular plan holding's instrument id and units held (4 dp),
        # with no value or drag so a NAV/price move keeps a dismissed alert hidden. Buying more or
        # adding a regular fund changes the key. Units come from the holding when plan_audit does
        # not carry them.
        units_by_inst = {h.instrument_id: h.units for h in h_list}
        regular_rows = sorted(
            (p for p in lt.plan_audit if p.plan_type == "regular"),
            key=lambda p: p.instrument_id,
        )
        plan_parts = []
        for p in regular_rows:
            units = getattr(p, "units", None)
            if units is None:
                units = units_by_inst.get(p.instrument_id, ZERO)
            plan_parts.append(f"{p.instrument_id}:{units:.4f}")
        if not plan_parts:
            fallback = sorted(
                (
                    h
                    for h in h_list
                    if h.kind == "mutual_fund"
                    and (h.plan_type or "").lower() == "regular"
                ),
                key=lambda h: h.instrument_id,
            )
            plan_parts = [f"{h.instrument_id}:{h.units:.4f}" for h in fallback]
        notes.append(
            RiskNote(
                note_key=f"plan:regular_drag:{len(plan_parts)}:{_fingerprint(plan_parts)}",
                severity="warning",
                title="Regular plans",
                body=(
                    f"{_fmt_inr_compact(lt.regular_plan_value)} in Regular plans; about "
                    f"{_fmt_inr_compact(lt.estimated_annual_commission_drag)}/yr extra cost."
                ),
                link_path="/overlap",
                link_label="See plan audit",
            )
        )

    # 3. Per-PAN Section 112A harvest headroom: the exemption plus any losses new gains would
    # set off first, so it can be more than the exemption itself.
    fy = indian_fy(today)
    ltcg_section = section_label("112A", fy) or "s.112A"
    target_pans = [pan] if pan else sorted(ledger.pans.keys())
    for p in target_pans:
        g = realized_gains(ledger, fy, p, replay=rep)
        pid = pan_ids.get(p)
        if pid is None:
            continue  # no opaque id, so no key or link that keeps the PAN out of URLs
        label = redact_text(ledger.pans[p].label) if p in ledger.pans else f"PAN ••••{p[-4:]}"
        if not g.totals_complete:
            # A sale with an unknown cost or date may hold a gain or a loss, so the room left is
            # unknown: never state a figure that could lead to more tax than shown (#13).
            n = g.excluded_sales_count
            # Key: PAN opaque id, FY, count and digest of each left-out sale's event/instrument
            # ids, date, units and reasons. A new or changed left-out sale reappears.
            unknown_parts = [
                f"{r.sell_event_id}:{r.instrument_id}:{r.sell_date.isoformat()}:{r.units:.4f}:"
                f"{'+'.join(r.reasons)}"
                for r in sorted(
                    g.incomplete_rows,
                    key=lambda r: (
                        r.sell_date,
                        r.sell_event_id,
                        r.instrument_id,
                        getattr(r, "lot_id", None) or 0,
                    ),
                )
            ]
            work_by_hand = [
                r
                for r in g.incomplete_rows
                if getattr(r, "status", None) == "work_this_out_by_hand"
                or "custom_asset_tax_unsupported" in getattr(r, "reasons", ())
            ]
            if work_by_hand and len(work_by_hand) == len(g.incomplete_rows):
                body = (
                    f"{n} custom-asset sale{'' if n == 1 else 's'} in FY {fy} for PAN ••••{p[-4:]} "
                    f"ha{'s' if n == 1 else 've'} no checked tax rule; work "
                    f"{'it' if n == 1 else 'them'} out by hand. {ltcg_section} room stays unknown."
                )
            else:
                body = (
                    f"{n} sale{'' if n == 1 else 's'} in FY {fy} for PAN ••••{p[-4:]} "
                    f"need{'s' if n == 1 else ''} a cost, purchase date or sale price. "
                    f"{ltcg_section} room stays unknown."
                )
            notes.append(
                RiskNote(
                    note_key=f"tax:headroom_unknown:{pid}:{fy}:{n}:{_fingerprint(unknown_parts)}",
                    severity="warning",
                    title=f"LTCG room unknown ({label})",
                    body=body,
                    link_path=f"/tax?pan_id={pid}",
                    link_label="Review sales",
                )
            )
        elif g.ltcg_112a_headroom > Decimal("5000"):
            notes.append(
                RiskNote(
                    note_key=f"tax:headroom:{pid}:{fy}:{g.ltcg_112a_headroom:.2f}",
                    severity="info",
                    title=f"LTCG headroom ({label})",
                    body=(
                        f"About {_fmt_inr_compact(g.ltcg_112a_headroom)} more equity LTCG in {ltcg_section} "
                        f"can be realized in FY {fy} for PAN ••••{p[-4:]} without adding tax."
                        + (f" {g.estimate_note}" if g.estimate_note else "")
                    ),
                    link_path=f"/tax?pan_id={pid}",
                    link_label="Tax harvesting",
                )
            )

    # 4. Approaching LTCG boundary
    approaching = has_approaching_ltcg_lot(ledger, pan=pan, within_days=30)
    if approaching:
        name, days, ltcg_d, rule_note = approaching[0]
        # Key: digest of every approaching lot's instrument name and LTCG date. The days countdown
        # and the raw name do not enter the key (so a dismissed lot stays dismissed as days pass,
        # and no user-entered name can put a PAN or account number in it); a new/different lot does.
        approaching_parts = [
            f"{lot_name}:{lot_date.isoformat()}" for lot_name, _days, lot_date, _note in approaching
        ]
        notes.append(
            RiskNote(
                note_key=f"tax:approaching_ltcg:{_fingerprint(approaching_parts)}",
                severity="info",
                title="Lot crossing 1-year LTCG mark",
                body=(
                    f"{name} turns long-term in {days} days ({ltcg_d.strftime('%d %b %Y')})."
                    + (f" {rule_note}" if rule_note else "")
                ),
                link_path="/holdings",
                link_label="Check lots",
            )
        )

    # 5. High pairwise MF overlap (>40%)
    high_overlap = [
        c
        for c in lt.overlap_matrix
        if c.scheme_a_id < c.scheme_b_id and c.overlap_pct >= Decimal("40")
    ]
    if high_overlap:
        top = max(high_overlap, key=lambda c: c.overlap_pct)
        # Key: count + digest of every high-overlap pair's scheme ids and a 10-point band of its
        # overlap. The common-stock count and exact percentage are left out so monthly disclosures
        # inside the same band keep a dismissed alert hidden; a new pair or higher band changes
        # the key.
        overlap_parts = [
            f"{c.scheme_a_id}:{c.scheme_b_id}:{_band(c.overlap_pct, Decimal('10'))}"
            for c in sorted(
                high_overlap, key=lambda c: (c.scheme_a_id, c.scheme_b_id)
            )
        ]
        notes.append(
            RiskNote(
                note_key=f"overlap:high:{len(overlap_parts)}:{_fingerprint(overlap_parts)}",
                severity="warning",
                title=f"High fund overlap ({top.overlap_pct:.1f}%)",
                body=f"{top.scheme_a_name} and {top.scheme_b_name} share {top.common_stocks} stocks.",
                link_path="/overlap",
                link_label="Open Overlap Matrix",
            )
        )

    # 6. Single-stock concentration (>10% of covered value), real companies only.
    over_10 = [
        u
        for u in getattr(lt, "underlying_stocks", ())
        if getattr(u, "is_company", True) and u.total_pct > Decimal("10")
    ]
    if over_10:
        top_s = over_10[0]
        pct_text = f"{top_s.total_pct:.1f}"
        # Key: count + digest of every stock over 10% (ISIN/ticker or name digest) and a 5-point
        # band of its weight. Hashing the parts keeps user-typed ISIN/ticker/name text out of the
        # key; exact weight moves inside a band keep a dismissed alert hidden, while a new stock
        # or a move into a higher band changes the key.
        conc_parts = [
            f"{u.isin or _fingerprint([u.name])}:{_band(u.total_pct, Decimal('5'))}"
            for u in sorted(over_10, key=lambda u: (u.isin or u.name, u.name))
        ]
        if covered_val is not None and total_val is not None:
            base_note = (
                f"Base: {format_inr(covered_val, 2)} of {format_inr(total_val, 2)}."
            )
        else:
            base_note = ""
        notes.append(
            RiskNote(
                note_key=f"concentration:{len(conc_parts)}:{_fingerprint(conc_parts)}",
                severity="warning",
                title=f"Single-stock weight {pct_text}%",
                body=(
                    f"{top_s.name} is {pct_text}% of look-through company exposure."
                    + (f" {base_note}" if base_note else "")
                ),
                link_path="/overlap",
                link_label="Inspect look-through",
            )
        )

    # 7. Stale statement imports
    source_labels = {
        "cas_cams": "CAMS mutual fund statement",
        "cas_kfintech": "KFintech mutual fund statement",
        "cas_mfcentral": "MFCentral mutual fund statement",
        "cas_nsdl": "NSDL demat statement",
        "cas_cdsl": "CDSL demat statement",
        "zerodha_tradebook": "Zerodha tradebook",
        "cdsl_dpc9": "CDSL transaction file",
        "chavanni_csv": "Chavanni CSV",
    }
    for src_kind, imp_date in sorted(ledger.import_latest_dates.items()):
        threshold = source_staleness_limit(src_kind, limits)
        age = (today - imp_date).days
        if age > threshold:
            label = source_labels.get(src_kind, src_kind.replace("_", " "))
            notes.append(
                RiskNote(
                    # Key: digest of source, last import date and threshold. Passing days do not
                    # change it (so snooze works), a different/older stale statement or threshold
                    # does, and a typed source kind never appears raw in the key.
                    note_key=f"stale:{_fingerprint([f'{src_kind}:{imp_date.isoformat()}:{threshold}'])}",
                    severity="warning",
                    title=f"Stale import: {label}",
                    body=f"Last import {age} days ago · limit {threshold} days.",
                    link_path="/inbox",
                    link_label="Update import",
                )
            )

    # Filter dismissed / snoozed notes
    visible: list[RiskNote] = []
    for n in notes:
        d_info = dismissed.get(n.note_key)
        if d_info is not None:
            action, until_str = d_info
            if action == "dismiss":
                continue
            if action == "snooze" and until_str:
                try:
                    if date.fromisoformat(until_str) >= today:
                        continue
                except ValueError:
                    pass
        visible.append(n)
    return visible
