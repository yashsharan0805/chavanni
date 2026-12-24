"""Built-in MFCentral Detailed CAS PDF parser using pypdfium2 positioned text extraction."""

from __future__ import annotations

import ctypes
import io
import math
import re
import statistics
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_raw
from casparser.enums import TransactionType

from chavanni.core.ingest.models import IngestionError

MFCENTRAL_PARSER_VERSION = "cas-mfcentral-v1"

MFCENTRAL_SUMMARY_MESSAGE = (
    "MFCentral Summary CAS PDFs are not supported because they omit transaction dates and "
    "purchase prices. Request a Detailed CAS PDF from MFCentral, CAMS, or KFintech instead."
)
MFCENTRAL_UNSUPPORTED_MESSAGE = (
    "This looks like a re-printed or unsupported MFCentral PDF. Upload the original Detailed "
    "CAS PDF downloaded from MFCentral (not printed to PDF and not a Summary CAS), or request "
    "a Detailed CAS from CAMS or KFintech."
)
MFCENTRAL_EMPTY_MESSAGE = (
    "Could not read any folios or schemes from this MFCentral Detailed CAS PDF. Upload the "
    "original Detailed CAS PDF downloaded from MFCentral, or request a Detailed CAS from "
    "CAMS or KFintech."
)

# Explicit resource limits (on top of limited_child.py bounds).
MAX_PAGES = 500
MAX_CHARS_PER_PAGE = 200_000
MAX_TOTAL_CHARS = 5_000_000
MAX_TRANSACTIONS = 100_000
MAX_FIELD_LEN = 2_000
MAX_WARNINGS = 200
_MAX_DECIMAL_ABS = Decimal("1e18")

_BALANCE_TOLERANCE = Decimal("0.0005")
_RECONCILE_WARN_TOLERANCE = Decimal("0.005")

_NEGATIVE_GUARD_MARKERS = (
    "camscasws",
    "kfincasws",
    "nsdl consolidated account statement",
    "about nsdl",
    "central depository services (india) limited",
)
_DETAILED_MARKER_RE = re.compile(r"\bMFCentralDetailCAS(?:_v[\d.]+)?\b", re.IGNORECASE)
_SUMMARY_MARKER_RE = re.compile(r"\bMFCentralCASSummary(?:_v[\d.]+)?\b", re.IGNORECASE)
_AS_ON_DATE_RE = re.compile(r"\bas\s+on\s+date\s*:", re.IGNORECASE)

_PERIOD_RE = re.compile(
    r"\(?\s*From\s+Date\s*:\s*(\d{1,2}-[A-Za-z]{3}-\d{4})\s+"
    r"To\s+Date\s*:\s*(\d{1,2}-[A-Za-z]{3}-\d{4})\s*\)?",
    re.IGNORECASE,
)
_PAN_RE = re.compile(r"\b([A-Z]{5}\d{4}[A-Z])\b")
_PAN_LABEL_RE = re.compile(r"\bPAN\s*[:\-]\s*([A-Z]{5}\d{4}[A-Z])\b", re.IGNORECASE)
_EMAIL_RE = re.compile(r"\b([A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,})\b")
_NAME_LABEL_RE = re.compile(r"^(?:Investor\s+)?Name\s*[:\-]\s*(.+)$", re.IGNORECASE)
_EMAIL_LABEL_RE = re.compile(r"^Email(?:\s+Id)?\s*[:\-]\s*(.+)$", re.IGNORECASE)

_DATE_TOKEN_RE = re.compile(r"^(\d{1,2}-[A-Za-z]{3}-\d{4})$")
_DATE_PREFIX_RE = re.compile(r"^(\d{1,2}-[A-Za-z]{3}-\d{4})\b")
_ISIN_RE = re.compile(r"\b(INF[0-9A-Z]{8}\d)\b", re.IGNORECASE)
_FOLIO_LINE_RE = re.compile(r"^FOLIO\s+NO\.?\s*[:\-]\s*(.+)$", re.IGNORECASE)
_PANKYC_RE = re.compile(r"\bPAN\s*KYC\s*[:\-]\s*(?:OK|NOT\s+OK|[A-Z]+)\b", re.IGNORECASE)
_KYC_LINE_RE = re.compile(r"\bKYC\s*[:\-]\s*(OK|NOT\s+OK)\b", re.IGNORECASE)
_OPENING_RE = re.compile(
    r"Opening\s+Unit\s+Balance\s*[:\-]\s*([+-]?\(?[\d,]+(?:\.\d+)?\)?)",
    re.IGNORECASE,
)
_CLOSING_RE = re.compile(
    r"Closing\s+Unit\s+Balance\s*[:\-]\s*([+-]?\(?[\d,]+(?:\.\d+)?\)?)",
    re.IGNORECASE,
)
_NAV_AS_ON_RE = re.compile(
    r"NAV\s+(?:as\s+)?on\s+(\d{1,2}-[A-Za-z]{3}-\d{4})\s*[:\-]\s*(?:INR|Rs\.?|₹)?\s*([+-]?\(?[\d,]+(?:\.\d+)?\)?)",
    re.IGNORECASE,
)
_VALUATION_ON_RE = re.compile(
    r"(?:Valuation|Market\s+Value)\s+(?:as\s+)?on\s+(\d{1,2}-[A-Za-z]{3}-\d{4})\s*[:\-]\s*(?:INR|Rs\.?|₹)?\s*([+-]?\(?[\d,]+(?:\.\d+)?\)?)",
    re.IGNORECASE,
)
_NO_TXN_RE = re.compile(
    r"No\s+Transaction(?:s)?\s+during\s+this\s+statement\s+period",
    re.IGNORECASE,
)
_PAGE_OF_RE = re.compile(r"^Page\s*\d+\s*of\s*\d+$", re.IGNORECASE)
_SECTION_TAB_RE = re.compile(
    r"^(?:SoA\s+Holdings(?:\s+Demat\s+Holdings)?|Demat\s+Holdings(?:\s+SoA\s+Holdings)?)$",
    re.IGNORECASE,
)
_EMPTY_SECTION_RE = re.compile(
    r"^-*\s*No\b.*\bFolios?\s+Found\s*-*$",
    re.IGNORECASE,
)
_CURRENCY_SUBHEADER_RE = re.compile(
    r"^(?:\(\s*(?:INR|Rs\.?|₹)\s*\)\s*|(?:INR|Rs\.?|₹)\s*)+$",
    re.IGNORECASE,
)
_HEADER_UNIT_SUFFIX_RE = re.compile(r"\(\s*(?:INR|Rs\.?|₹)\s*\)", re.IGNORECASE)
_AMC_RE = re.compile(
    r"^.+\b(?:Mutual\s+Fund|Fund\s+House|MF|Asset\s+Management(?:\s+Company)?(?:\s+Ltd\.?)?)\s*$",
    re.IGNORECASE,
)
_ADVISOR_RE = re.compile(
    r"\(\s*Advisor\s*:\s*([^)]*?)(?:\)|(?=\s+(?:ISIN|Opening\s+Unit\s+Balance|Registrar|RTA)\b|$))",
    re.IGNORECASE,
)
_FORMERLY_RE = re.compile(r"\(\s*(?:formerly|erstwhile)\b[^)]*\)", re.IGNORECASE)
_NUMERIC_TOKEN_RE = re.compile(
    r"^(?:(?:INR|Rs\.?|₹)\s*)?(\(?[+-]?(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d+)?\)?)$",
    re.IGNORECASE,
)
_CURRENCY_ONLY_RE = re.compile(r"^(?:INR|Rs\.?|₹)$", re.IGNORECASE)
_DASH_PLACEHOLDER_RE = re.compile(r"^[-–—]{1,3}$")

_FOOTER_PREFIXES = (
    "this is a system generated",
    "this is a computer generated",
    "system generated statement",
    "powered by mfcentral",
    "disclaimer:",
    "for any query",
    "please verify",
    "note:",
    "generated on",
)


@dataclass(slots=True)
class _Glyph:
    ch: str
    x0: float
    x1: float
    # Where the font starts and ends the character, with the empty space at its sides.
    advance_x0: float
    advance_x1: float
    baseline: float
    height: float
    stream_idx: int
    space_before: bool


@dataclass(slots=True)
class _Word:
    text: str
    x0: float
    x1: float

    @property
    def center(self) -> float:
        return (self.x0 + self.x1) / 2.0


@dataclass(slots=True)
class _TextLine:
    page_idx: int
    baseline: float
    words: list[_Word]
    text: str


@dataclass(slots=True)
class _ColumnLayout:
    date_end: float
    txn_end: float
    amount_end: float
    units_end: float
    nav_end: float

    def classify_x(self, x: float) -> str:
        if x < self.date_end:
            return "date"
        if x < self.txn_end:
            return "transaction"
        if x < self.amount_end:
            return "amount"
        if x < self.units_end:
            return "units"
        if x < self.nav_end:
            return "nav"
        return "balance"


@dataclass(slots=True)
class _RawTxn:
    page_idx: int
    baseline: float
    is_first_on_page: bool
    trade_date: date
    description: str
    amount: Decimal | None
    units: Decimal | None
    raw_units: Decimal | None
    nav: Decimal | None
    balance: Decimal | None
    txn_type: TransactionType


@dataclass(slots=True)
class _SchemeBuilder:
    amc: str
    folio: str
    pan: str | None
    kyc: str | None
    header_lines: list[str] = field(default_factory=list)
    opening: Decimal | None = None
    close: Decimal | None = None
    nav_date: date | None = None
    nav_value: Decimal | None = None
    val_date: date | None = None
    val_value: Decimal | None = None
    no_transactions: bool = False
    txns: list[_RawTxn] = field(default_factory=list)


def _extract_page_text_simple(page: Any) -> str:
    tp = page.get_textpage()
    try:
        return tp.get_text_bounded() or ""
    finally:
        tp.close()


def _has_negative_guard(text_low: str) -> bool:
    return any(marker in text_low for marker in _NEGATIVE_GUARD_MARKERS)


def probe_mfcentral_document(doc: Any) -> Literal["detailed", "summary"] | None:
    """Inspect first 2 pages of an open PdfDocument to classify MFCentral CAS PDFs."""
    chunks: list[str] = []
    page_count = min(len(doc), 2)
    for idx in range(page_count):
        page = doc[idx]
        try:
            chunks.append(_extract_page_text_simple(page))
        finally:
            page.close()
    combined = "\n".join(chunks)
    low = combined.casefold()
    if _has_negative_guard(low):
        return None
    if _DETAILED_MARKER_RE.search(combined):
        return "detailed"
    if _SUMMARY_MARKER_RE.search(combined):
        return "summary"
    if ("mfcentral" in low or "mf central" in low) and (
        "consolidated account summary" in low or _AS_ON_DATE_RE.search(combined)
    ):
        return "summary"
    return None


def diagnose_mfcentral_failure(data: bytes, password: str) -> str | None:
    """After casparser fails, determine whether the PDF is an unsupported/reprinted MFCentral PDF."""
    try:
        doc = pdfium.PdfDocument(io.BytesIO(data), password=password)
    except Exception:  # noqa: BLE001 - unreadable/locked PDF cannot be diagnosed here
        return None
    try:
        chunks: list[str] = []
        for idx in range(min(len(doc), 2)):
            page = doc[idx]
            try:
                chunks.append(_extract_page_text_simple(page))
            finally:
                page.close()
    except Exception:  # noqa: BLE001
        return None
    finally:
        doc.close()

    combined = "\n".join(chunks)
    low = combined.casefold()
    if _has_negative_guard(low):
        return None
    if "mfcentral" not in low and "mf central" not in low:
        return None
    if (
        _SUMMARY_MARKER_RE.search(combined)
        or "consolidated account summary" in low
        or _AS_ON_DATE_RE.search(combined)
    ):
        return MFCENTRAL_SUMMARY_MESSAGE
    return MFCENTRAL_UNSUPPORTED_MESSAGE


def _parse_date_str(raw: str) -> date:
    try:
        return datetime.strptime(raw.strip(), "%d-%b-%Y").date()
    except ValueError as exc:
        raise IngestionError(f"Invalid date '{raw}' in MFCentral CAS PDF.") from exc


def _parse_number(raw: str, *, strict: bool = True) -> Decimal | None:
    s = raw.strip()
    if not s:
        return None
    m = _NUMERIC_TOKEN_RE.match(s)
    if not m:
        if strict:
            raise IngestionError(f"Malformed numeric value '{raw}' in MFCentral CAS PDF.")
        return None
    core = m.group(1)
    neg = False
    if core.startswith("(") and core.endswith(")"):
        neg = True
        core = core[1:-1]
    elif core.startswith("(") or core.endswith(")"):
        if strict:
            raise IngestionError(f"Malformed numeric value '{raw}' in MFCentral CAS PDF.")
        return None
    core = core.replace(",", "")
    try:
        val = Decimal(core)
    except InvalidOperation as exc:
        if strict:
            raise IngestionError(f"Malformed numeric value '{raw}' in MFCentral CAS PDF.") from exc
        return None
    if not val.is_finite() or abs(val) > _MAX_DECIMAL_ABS:
        raise IngestionError(f"Out-of-range numeric value '{raw}' in MFCentral CAS PDF.")
    if neg and val > Decimal("0"):
        val = -val
    return val


def _extract_page_lines(
    page: Any,
    page_idx: int,
    total_chars_so_far: int,
) -> tuple[list[_TextLine], int]:
    """Extract baseline-clustered positioned words from one page using exact PDFium char indices."""
    tp = page.get_textpage()
    try:
        n_chars = int(tp.count_chars())
        if n_chars > MAX_CHARS_PER_PAGE:
            raise IngestionError(
                f"MFCentral CAS PDF page {page_idx + 1} exceeds the character limit "
                f"({MAX_CHARS_PER_PAGE:,} characters)."
            )
        new_total = total_chars_so_far + n_chars
        if new_total > MAX_TOTAL_CHARS:
            raise IngestionError(
                f"MFCentral CAS PDF exceeds the total character limit ({MAX_TOTAL_CHARS:,} characters)."
            )

        glyphs: list[_Glyph] = []
        ox = ctypes.c_double(0.0)
        oy = ctypes.c_double(0.0)
        raw_tp = tp.raw
        pending_space = False
        for ci in range(n_chars):
            codepoint = int(pdfium_raw.FPDFText_GetUnicode(raw_tp, ci))
            if codepoint <= 0 or codepoint > 0x10FFFF or 0xD800 <= codepoint <= 0xDFFF:
                continue
            ch = chr(codepoint)
            if ch in (" ", "\t", "\r", "\n") or ch.isspace():
                pending_space = True
                continue
            if ch == "\ufffd":
                pending_space = True
                continue
            try:
                x0, y0, x1, y1 = tp.get_charbox(ci)
            except pdfium.PdfiumError:
                continue
            try:
                advance_x0, _, advance_x1, _ = tp.get_charbox(ci, loose=True)
            except pdfium.PdfiumError:
                advance_x0, advance_x1 = x0, x1
            if not (advance_x1 > advance_x0):
                advance_x0, advance_x1 = x0, x1
            if not (
                math.isfinite(x0)
                and math.isfinite(y0)
                and math.isfinite(x1)
                and math.isfinite(y1)
                and x1 > x0
                and y1 > y0
            ):
                continue
            ok = int(pdfium_raw.FPDFText_GetCharOrigin(raw_tp, ci, ctypes.byref(ox), ctypes.byref(oy)))
            baseline = float(oy.value) if (ok != 0 and math.isfinite(oy.value)) else float(y0)
            glyphs.append(
                _Glyph(
                    ch=ch,
                    x0=float(x0),
                    x1=float(x1),
                    advance_x0=float(advance_x0),
                    advance_x1=float(advance_x1),
                    baseline=baseline,
                    height=float(y1 - y0),
                    stream_idx=ci,
                    space_before=pending_space,
                )
            )
            pending_space = False
    finally:
        tp.close()

    if not glyphs:
        return [], new_total

    # Cluster glyphs by baseline (within 2.0 pt), top-to-bottom (higher PDF y first).
    glyphs.sort(key=lambda g: (-g.baseline, g.x0))
    clusters: list[tuple[float, list[_Glyph]]] = []
    for g in glyphs:
        if clusters and abs(g.baseline - clusters[-1][0]) <= 2.0:
            clusters[-1][1].append(g)
        else:
            clusters.append((g.baseline, [g]))

    lines: list[_TextLine] = []
    for anchor_baseline, cluster in clusters:
        cluster.sort(key=lambda g: g.x0)
        median_h = statistics.median(g.height for g in cluster) if cluster else 8.0
        gap_thresh = max(1.8, 0.45 * median_h)

        words: list[_Word] = []
        prev_g = cluster[0]
        cur_chars: list[str] = [prev_g.ch]
        cur_x0 = prev_g.x0
        cur_x1 = prev_g.x1
        for g in cluster[1:]:
            explicit_space = g.space_before and g.stream_idx > prev_g.stream_idx
            # Narrow characters such as "1" have empty space at their sides. That isn't a gap: a
            # gap also lies between the places where the font ends one and starts the next.
            gap = g.x0 - cur_x1 > gap_thresh and (
                g.advance_x0 - prev_g.advance_x1 > 0.25 * gap_thresh
            )
            if explicit_space or gap:
                words.append(_Word(text="".join(cur_chars), x0=cur_x0, x1=cur_x1))
                cur_chars = [g.ch]
                cur_x0 = g.x0
                cur_x1 = g.x1
            else:
                cur_chars.append(g.ch)
                if g.x1 > cur_x1:
                    cur_x1 = g.x1
            prev_g = g
        words.append(_Word(text="".join(cur_chars), x0=cur_x0, x1=cur_x1))
        text = " ".join(w.text for w in words).strip()
        if text:
            lines.append(_TextLine(page_idx=page_idx, baseline=anchor_baseline, words=words, text=text))

    return lines, new_total


def _normalize_header_token(raw: str) -> str:
    stripped = _HEADER_UNIT_SUFFIX_RE.sub("", raw)
    return stripped.casefold().strip("():.")


def _detect_column_header(lines: list[_TextLine], idx: int) -> tuple[_ColumnLayout | None, int]:
    """Detect the 6-column table header on line `idx` or across wrapped lines within 16 pt."""
    line = lines[idx]
    line_norm = _HEADER_UNIT_SUFFIX_RE.sub(" ", line.text).casefold()
    # Line `idx` itself must look like a table header (at least two header keywords),
    # so we never swallow a preceding investor/scheme line into a multi-line header match.
    header_keywords = (
        "date",
        "transaction",
        "transactions",
        "description",
        "amount",
        "units",
        "unit",
        "price",
        "nav",
        "balance",
    )
    header_keyword_set = frozenset(header_keywords)
    norm_tokens = [
        tok for tok in (_normalize_header_token(w.text) for w in line.words) if tok
    ]
    kw_hits = sum(1 for kw in header_keywords if re.search(rf"\b{kw}\b", line_norm))
    all_pure_header = bool(norm_tokens) and all(tok in header_keyword_set for tok in norm_tokens)
    if kw_hits < 2 and not all_pure_header:
        return None, 0

    def _layout_from_words(words: list[_Word]) -> _ColumnLayout | None:
        def find_word(pred) -> _Word | None:
            matches = [w for w in words if pred(_normalize_header_token(w.text))]
            if not matches:
                return None
            return min(matches, key=lambda w: w.x0)

        w_date = find_word(lambda t: t == "date")
        w_txn = find_word(lambda t: t in ("transaction", "transactions", "description"))
        w_amt = find_word(lambda t: t == "amount")
        w_units = find_word(lambda t: t == "units")
        w_nav = find_word(lambda t: t in ("price", "nav"))
        w_bal = find_word(lambda t: t == "balance")

        if None in (w_date, w_txn, w_amt, w_units, w_nav, w_bal):
            return None

        assert w_date is not None and w_txn is not None and w_amt is not None
        assert w_units is not None and w_nav is not None and w_bal is not None

        if not (w_date.x0 < w_txn.x0 < w_amt.x0 < w_units.x0 < w_nav.x0 < w_bal.x0):
            return None

        # Use midpoint-based intervals between column centers so centered Stimulsoft headers
        # over wider right-aligned numeric columns never spill into adjacent columns.
        date_end = (w_date.x1 + w_txn.x0) / 2.0
        txn_end = (w_txn.x1 + w_amt.center) / 2.0
        amount_end = (w_amt.center + w_units.center) / 2.0
        units_end = (w_units.center + w_nav.center) / 2.0
        nav_end = (w_nav.center + w_bal.center) / 2.0
        return _ColumnLayout(
            date_end=date_end,
            txn_end=txn_end,
            amount_end=amount_end,
            units_end=units_end,
            nav_end=nav_end,
        )

    def _consume_currency_subheaders(start_idx: int, prev_line: _TextLine) -> int:
        extra = 0
        cur_prev = prev_line
        while start_idx + extra < len(lines):
            cand = lines[start_idx + extra]
            if (
                cand.page_idx == cur_prev.page_idx
                and 0.0 <= cur_prev.baseline - cand.baseline <= 16.0
                and _CURRENCY_SUBHEADER_RE.match(cand.text.strip())
            ):
                extra += 1
                cur_prev = cand
            else:
                break
        return extra

    single = _layout_from_words(line.words)
    if single is not None:
        extra = _consume_currency_subheaders(idx + 1, line)
        return single, 1 + extra

    # Check if next line is within 16 pt on the same page and completes a wrapped header row.
    if idx + 1 < len(lines):
        nxt = lines[idx + 1]
        if (
            nxt.page_idx == line.page_idx
            and 0.0 <= line.baseline - nxt.baseline <= 16.0
            and not _DATE_PREFIX_RE.match(nxt.text)
        ):
            nxt_low = _HEADER_UNIT_SUFFIX_RE.sub(" ", nxt.text).casefold()
            if any(
                k in nxt_low
                for k in ("balance", "inr", "nav", "price", "units", "amount")
            ) or _CURRENCY_SUBHEADER_RE.match(nxt.text.strip()):
                combined = _layout_from_words(list(line.words) + list(nxt.words))
                if combined is not None:
                    extra = _consume_currency_subheaders(idx + 2, nxt)
                    return combined, 2 + extra

    return None, 0


def _is_skippable_line(text: str) -> bool:
    s = text.strip()
    if not s:
        return True
    low = s.casefold()
    if _DETAILED_MARKER_RE.search(s):
        return True
    if _PAGE_OF_RE.match(s):
        return True
    if low == "consolidated account statement":
        return True
    if _SECTION_TAB_RE.match(s):
        return True
    if _EMPTY_SECTION_RE.match(s):
        return True
    if _CURRENCY_SUBHEADER_RE.match(s):
        return True
    if any(low.startswith(p) for p in _FOOTER_PREFIXES):
        return True
    return False


def _is_amc_line(text: str) -> bool:
    s = text.strip()
    if not s or len(s) > 140:
        return False
    if _DATE_PREFIX_RE.match(s):
        return False
    if _ISIN_RE.search(s):
        return False
    low = s.casefold()
    for bad in (
        "folio no",
        "advisor:",
        "opening unit balance",
        "closing unit balance",
        "valuation",
        "nav as on",
        "nav on",
        "kyc",
        "pan :",
        "pan:",
        "email",
        "from date",
        "no transaction",
        "consolidated account statement",
    ):
        if bad in low:
            return False
    return bool(_AMC_RE.match(s))


def _is_hard_structural_line(text: str) -> bool:
    """Structural markers that can NEVER be a wrapped transaction description continuation."""
    s = text.strip()
    if not s:
        return True
    if _is_skippable_line(s):
        return True
    if _DATE_PREFIX_RE.match(s):
        return True
    if _FOLIO_LINE_RE.match(s):
        return True
    if _OPENING_RE.search(s) or _CLOSING_RE.search(s):
        return True
    if _NAV_AS_ON_RE.search(s) or _VALUATION_ON_RE.search(s):
        return True
    if _NO_TXN_RE.search(s):
        return True
    if _KYC_LINE_RE.match(s) or _PANKYC_RE.match(s) or _PAN_LABEL_RE.match(s):
        return True
    if _ISIN_RE.search(s):
        return True
    return False


def _classify_transaction(
    description: str,
    units: Decimal | None,
    amount: Decimal | None,
) -> TransactionType:
    low = " ".join(description.split()).casefold()
    zero_units = units is None or units == Decimal("0")
    has_out_word = bool(re.search(r"\bout\b", low))

    # 1. Zero-unit tax rows (never misclassify trades like "Redemption (Less STT)" or
    #    "Purchase (Incl. Stamp Duty)" or "IDCW Reinvestment (Net of TDS)").
    if zero_units:
        if "stamp duty" in low:
            return TransactionType.STAMP_DUTY_TAX
        if re.search(r"\bstt\b", low) or "securities transaction tax" in low:
            return TransactionType.STT_TAX
        if (
            ("dividend" in low or "idcw" in low)
            and ("payout" in low or "paid" in low or "net of tds" in low or "less tds" in low)
            and not re.search(r"\btds\s+on\b|\btax\s+deducted\b", low)
        ):
            return TransactionType.DIVIDEND_PAYOUT
        if re.search(r"\btds\b", low) or "tax deducted" in low or "withholding tax" in low:
            return TransactionType.TDS_TAX

    # 2. Zero-unit administrative/non-financial rows (check before SIP/Reversal so SIPCancelled -> MISC).
    if zero_units and (
        "sipcancelled" in low
        or "sip cancelled" in low
        or "sip canceled" in low
        or "address updated" in low
        or "registration of nominee" in low
        or "nominee" in low
        or "bank mandate" in low
        or "change of" in low
        or "kyc" in low
        or "contact" in low
        or "email" in low
        or "mobile" in low
        or "mandate" in low
        or "lien" in low
        or "pledge" in low
        or "unpledge" in low
    ):
        if "dividend" not in low and "idcw" not in low:
            return TransactionType.MISC

    # 3. Explicit dividend/IDCW reinvestment (before generic trade verbs).
    if ("dividend" in low or "idcw" in low) and ("reinvest" in low or "re-invest" in low):
        return TransactionType.DIVIDEND_REINVEST

    # 4. Explicit trade / transfer / corporate-action verbs BEFORE generic dividend/IDCW
    #    (so "Redemption - IDCW Option", "Purchase - SIP - IDCW", "Merger Switch In - IDCW Payout"
    #    classify by their actual transaction verb).
    if any(k in low for k in ("reversal", "reversed", "rejection", "rejected", "dishonour", "bounced")):
        return TransactionType.REVERSAL

    if re.search(r"\bgift\b", low):
        if (units is not None and units < Decimal("0")) or has_out_word:
            return TransactionType.GIFT_OUT
        return TransactionType.GIFT_IN

    if re.search(r"\btransmission\b", low):
        if (units is not None and units < Decimal("0")) or has_out_word:
            return TransactionType.TRANSMISSION_OUT
        return TransactionType.TRANSMISSION_IN

    if "merger" in low or "amalgamation" in low:
        if (units is not None and units < Decimal("0")) or has_out_word:
            return TransactionType.SWITCH_OUT_MERGER
        return TransactionType.SWITCH_IN_MERGER

    if "switch" in low or re.search(r"\bstp\b", low) or "systematic transfer" in low:
        if (
            (units is not None and units < Decimal("0"))
            or has_out_word
            or "switch-out" in low
            or "stp-out" in low
        ):
            return TransactionType.SWITCH_OUT
        return TransactionType.SWITCH_IN

    if "segregat" in low or "side pocket" in low:
        return TransactionType.SEGREGATION

    if re.search(r"\bbonus\b", low):
        return TransactionType.BONUS

    if re.search(r"\bsip\b", low) or "systematic investment" in low:
        if zero_units and (amount is None or amount == Decimal("0")):
            return TransactionType.MISC
        return TransactionType.PURCHASE_SIP

    if (
        "redemption" in low
        or re.search(r"\bswp\b", low)
        or "systematic withdrawal" in low
        or "withdrawal" in low
        or "repurchase" in low
        or "lateral shift out" in low
    ):
        return TransactionType.REDEMPTION

    if (
        "purchase" in low
        or "allotment" in low
        or "subscription" in low
        or re.search(r"\bnfo\b", low)
        or "lateral shift in" in low
    ):
        return TransactionType.PURCHASE

    # 5. Generic dividend / IDCW fallback.
    if "dividend" in low or "idcw" in low:
        if not zero_units and units is not None and units > Decimal("0"):
            return TransactionType.DIVIDEND_REINVEST
        return TransactionType.DIVIDEND_PAYOUT

    if zero_units:
        return TransactionType.MISC

    raise IngestionError(
        f"Could not classify MFCentral transaction '{description[:120]}' with non-zero units ({units})."
    )


def _parse_transaction_line(
    line: _TextLine,
    layout: _ColumnLayout | None,
    *,
    is_first_on_page: bool,
) -> _RawTxn | None:
    if not line.words or not _DATE_TOKEN_RE.match(line.words[0].text):
        return None
    trade_date = _parse_date_str(line.words[0].text)
    rest = line.words[1:]
    if not rest:
        return None

    amount: Decimal | None = None
    units: Decimal | None = None
    nav: Decimal | None = None
    balance: Decimal | None = None
    desc_words: list[str] = []

    # First check for 4 trailing numeric/dash columns on the right (handles wide centered-header
    # Stimulsoft landscape tables where right-aligned numeric cells extend past header x1).
    trailing_slots: list[tuple[str, Decimal | None]] = []
    split_idx = len(rest)
    while split_idx > 0 and len(trailing_slots) < 4:
        w = rest[split_idx - 1]
        if layout is not None and w.center < layout.txn_end:
            break
        tok = w.text
        if _CURRENCY_ONLY_RE.match(tok):
            split_idx -= 1
            continue
        if _NUMERIC_TOKEN_RE.match(tok):
            trailing_slots.append(("num", _parse_number(tok, strict=True)))
            split_idx -= 1
            continue
        if _DASH_PLACEHOLDER_RE.match(tok) and (layout is None or w.center >= layout.txn_end):
            trailing_slots.append(("dash", None))
            split_idx -= 1
            continue
        break

    if len(trailing_slots) == 4 and any(kind == "num" for kind, _ in trailing_slots):
        trailing_slots.reverse()
        amount, units, nav, balance = (v for _, v in trailing_slots)
        desc_words = [w.text for w in rest[:split_idx]]
    elif layout is not None:
        col_tokens: dict[str, list[str]] = {
            "amount": [],
            "units": [],
            "nav": [],
            "balance": [],
        }
        any_num_seen = False
        for w in rest:
            col = layout.classify_x(w.center)
            if col in ("date", "transaction"):
                desc_words.append(w.text)
            else:
                if _CURRENCY_ONLY_RE.match(w.text):
                    continue
                if _DASH_PLACEHOLDER_RE.match(w.text):
                    any_num_seen = True
                    continue
                if _NUMERIC_TOKEN_RE.match(w.text):
                    col_tokens[col].append(w.text)
                    any_num_seen = True
                elif not any_num_seen:
                    # Long description word spilling past txn_end before numeric columns begin.
                    desc_words.append(w.text)
                else:
                    raise IngestionError(
                        f"Malformed numeric token '{w.text}' in MFCentral transaction row on {trade_date.isoformat()}."
                    )

        def _take_col(name: str) -> Decimal | None:
            toks = col_tokens[name]
            if not toks:
                return None
            if len(toks) > 1:
                raise IngestionError(
                    f"Unexpected multiple numeric tokens in '{name}' column on {trade_date.isoformat()}."
                )
            return _parse_number(toks[0], strict=True)

        amount = _take_col("amount")
        units = _take_col("units")
        nav = _take_col("nav")
        balance = _take_col("balance")
    else:
        trailing_slots.reverse()
        vals = [v for _, v in trailing_slots]
        desc_words = [w.text for w in rest[:split_idx]]
        if len(vals) == 3:
            amount, units, nav = vals
        elif len(vals) == 2:
            amount, units = vals
        elif len(vals) == 1:
            amount = vals[0]

    description = " ".join(desc_words).strip()
    if len(description) > MAX_FIELD_LEN:
        raise IngestionError(
            f"MFCentral transaction description exceeds {MAX_FIELD_LEN} characters."
        )
    return _RawTxn(
        page_idx=line.page_idx,
        baseline=line.baseline,
        is_first_on_page=is_first_on_page,
        trade_date=trade_date,
        description=description,
        amount=amount,
        units=units,
        raw_units=units,
        nav=nav,
        balance=balance,
        txn_type=TransactionType.UNKNOWN,
    )


def _clean_scheme_header(raw_lines: list[str]) -> tuple[str, str | None, str | None]:
    joined = " ".join(" ".join(ln.split()) for ln in raw_lines if ln.strip()).strip()
    if len(joined) > MAX_FIELD_LEN:
        joined = joined[:MAX_FIELD_LEN]

    isin: str | None = None
    m_isin = _ISIN_RE.search(joined)
    if m_isin:
        isin = m_isin.group(1).upper()

    advisor: str | None = None
    m_adv = _ADVISOR_RE.search(joined)
    if m_adv:
        adv_val = " ".join(m_adv.group(1).split()).strip(" -:,)")
        advisor = adv_val or None

    cleaned = _OPENING_RE.sub("", joined)
    cleaned = _PANKYC_RE.sub("", cleaned)
    cleaned = _KYC_LINE_RE.sub("", cleaned)
    cleaned = _PAN_LABEL_RE.sub("", cleaned)
    cleaned = re.sub(r"\bISIN\s*[:\-]?\s*INF[0-9A-Z]{8}\d\b", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(
        r"\b(?:Registrar|RTA)\s*[:\-]\s*[A-Za-z0-9 &.\-]+$",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = _ADVISOR_RE.sub("", cleaned)
    cleaned = _FORMERLY_RE.sub("", cleaned)
    cleaned = " ".join(cleaned.split()).strip(" -:,()")
    return cleaned, isin, advisor


def _norm_desc(desc: str) -> str:
    return " ".join(desc.split()).casefold()


def _reclassify_after_sign_flip(txn: _RawTxn) -> TransactionType:
    """Re-derive directional transfer/switch type if sign-fix flipped units.

    Note: PURCHASE / PURCHASE_SIP flipped to negative units intentionally keep their type
    so cas_pdf.py treats them as purchase reversals rather than taxable redemptions.
    """
    t = txn.txn_type
    u = txn.units
    if u is None:
        return t
    if u < Decimal("0"):
        if t == TransactionType.SWITCH_IN:
            return TransactionType.SWITCH_OUT
        if t == TransactionType.SWITCH_IN_MERGER:
            return TransactionType.SWITCH_OUT_MERGER
        if t == TransactionType.GIFT_IN:
            return TransactionType.GIFT_OUT
        if t == TransactionType.TRANSMISSION_IN:
            return TransactionType.TRANSMISSION_OUT
    else:
        if t == TransactionType.SWITCH_OUT:
            return TransactionType.SWITCH_IN
        if t == TransactionType.SWITCH_OUT_MERGER:
            return TransactionType.SWITCH_IN_MERGER
        if t == TransactionType.GIFT_OUT:
            return TransactionType.GIFT_IN
        if t == TransactionType.TRANSMISSION_OUT:
            return TransactionType.TRANSMISSION_IN
    return t


def _finalize_scheme(
    sb: _SchemeBuilder,
    warnings: list[str],
    cov_end: date | None,
) -> dict[str, Any] | None:
    scheme_name, isin, advisor = _clean_scheme_header(sb.header_lines)
    # Never emit phantom schemes from stray boilerplate when there is no ISIN, no transactions,
    # no opening/closing units, and no valuation.
    if (
        isin is None
        and not sb.txns
        and sb.opening is None
        and sb.close is None
        and sb.val_value is None
    ):
        return None
    if not scheme_name and not isin and not sb.txns and sb.close is None and sb.opening is None:
        return None

    opening = sb.opening if sb.opening is not None else Decimal("0")
    running = opening
    deduped_txns: list[_RawTxn] = []

    def _warn(msg: str) -> None:
        if len(warnings) < MAX_WARNINGS:
            warnings.append(msg)

    for cand in sb.txns:
        cand.txn_type = _classify_transaction(cand.description, cand.units, cand.amount)

        # Stimulsoft page-break duplicate deduplication (scoped per folio & scheme),
        # including when sign-fix flipped the prior page's last row.
        if deduped_txns and cand.is_first_on_page and cand.page_idx > deduped_txns[-1].page_idx:
            prev = deduped_txns[-1]
            exact_same = (
                cand.trade_date == prev.trade_date
                and _norm_desc(cand.description) == _norm_desc(prev.description)
                and cand.amount == prev.amount
                and cand.units in (prev.units, prev.raw_units)
                and cand.nav == prev.nav
                and cand.balance == prev.balance
            )
            if exact_same:
                if cand.units is not None and cand.units != Decimal("0"):
                    if (
                        cand.balance is not None
                        and abs(running - cand.balance) <= _BALANCE_TOLERANCE
                        and abs((running + cand.units) - cand.balance) > _BALANCE_TOLERANCE
                        and abs((running - cand.units) - cand.balance) > _BALANCE_TOLERANCE
                    ):
                        continue
                else:
                    # Repeated trailing zero-unit tax/admin row across a page break.
                    continue

        # Sign-fix ONLY when uniquely determined by printed balance.
        if (
            cand.units is not None
            and cand.units != Decimal("0")
            and cand.balance is not None
            and abs((running + cand.units) - cand.balance) > _BALANCE_TOLERANCE
            and abs((running - cand.units) - cand.balance) <= _BALANCE_TOLERANCE
        ):
            cand.units = -cand.units
            cand.txn_type = _reclassify_after_sign_flip(cand)

        if cand.units is not None:
            running += cand.units

        if cand.balance is not None and abs(running - cand.balance) > _RECONCILE_WARN_TOLERANCE:
            _warn(
                f"MFCentral balance check mismatch in folio {sb.folio} ({scheme_name or isin}): "
                f"computed {running} vs printed {cand.balance} on {cand.trade_date.isoformat()}."
            )

        deduped_txns.append(cand)

    close_calculated = running
    if sb.close is not None and abs(close_calculated - sb.close) > _RECONCILE_WARN_TOLERANCE:
        _warn(
            f"MFCentral closing unit balance mismatch in folio {sb.folio} ({scheme_name or isin}): "
            f"opening + transactions = {close_calculated}, closing = {sb.close}."
        )

    val_date = sb.val_date or sb.nav_date or cov_end
    return {
        "scheme": scheme_name or (isin or ""),
        "advisor": advisor,
        "rta_code": None,
        "rta": None,
        "type": None,
        "isin": isin,
        "amfi": None,
        "open": str(opening),
        "close": str(sb.close) if sb.close is not None else None,
        "close_calculated": str(close_calculated),
        "valuation": {
            "date": val_date.isoformat() if val_date is not None else None,
            "nav": str(sb.nav_value) if sb.nav_value is not None else None,
            "cost": None,
            "value": str(sb.val_value) if sb.val_value is not None else None,
        },
        "transactions": [
            {
                "date": t.trade_date.isoformat(),
                "description": t.description,
                "amount": str(t.amount) if t.amount is not None else None,
                "units": str(t.units) if t.units is not None else None,
                "nav": str(t.nav) if t.nav is not None else None,
                "balance": str(t.balance) if t.balance is not None else None,
                "type": t.txn_type,
                "dividend_rate": None,
            }
            for t in deduped_txns
        ],
    }


def parse_mfcentral_detailed_cas(doc: Any) -> dict[str, Any]:
    """Parse an already-opened MFCentral Detailed CAS PdfDocument into casparser-shaped dict."""
    n_pages = len(doc)
    if n_pages <= 0:
        raise IngestionError(MFCENTRAL_EMPTY_MESSAGE)
    if n_pages > MAX_PAGES:
        raise IngestionError(
            f"MFCentral CAS PDF has {n_pages} pages, exceeding the {MAX_PAGES}-page limit."
        )

    warnings: list[str] = []
    period_from: str | None = None
    period_to: str | None = None
    cov_end: date | None = None

    investor_name = ""
    investor_pan: str | None = None
    investor_email = ""
    seen_first_folio = False

    current_amc = "Mutual Fund"
    current_folio: str | None = None
    current_folio_pan: str | None = None
    current_folio_kyc: str | None = None
    current_scheme: _SchemeBuilder | None = None
    active_layout: _ColumnLayout | None = None

    # Preserve folio order; merge schemes under same (amc, folio).
    folios_order: list[tuple[str, str]] = []
    folios_map: dict[tuple[str, str], dict[str, Any]] = {}

    total_chars = 0
    total_txns = 0

    def _flush_scheme() -> None:
        nonlocal current_scheme
        if current_scheme is None:
            return
        scheme_dict = _finalize_scheme(current_scheme, warnings, cov_end)
        if scheme_dict is not None:
            key = (current_scheme.amc, current_scheme.folio)
            if key not in folios_map:
                folios_order.append(key)
                folios_map[key] = {
                    "folio": current_scheme.folio,
                    "amc": current_scheme.amc,
                    "PAN": current_scheme.pan or investor_pan,
                    "KYC": current_scheme.kyc,
                    "PANKYC": current_scheme.kyc,
                    "name": investor_name,
                    "schemes": [],
                }
            else:
                if not folios_map[key].get("PAN") and (current_scheme.pan or investor_pan):
                    folios_map[key]["PAN"] = current_scheme.pan or investor_pan
                if not folios_map[key].get("KYC") and current_scheme.kyc:
                    folios_map[key]["KYC"] = current_scheme.kyc
                    folios_map[key]["PANKYC"] = current_scheme.kyc
            folios_map[key]["schemes"].append(scheme_dict)
        current_scheme = None

    def _ensure_scheme() -> _SchemeBuilder:
        nonlocal current_scheme
        if current_scheme is None:
            assert current_folio is not None
            current_scheme = _SchemeBuilder(
                amc=current_amc,
                folio=current_folio,
                pan=current_folio_pan or investor_pan,
                kyc=current_folio_kyc,
            )
        return current_scheme

    def _parse_closing_nav_valuation(text: str, sb: _SchemeBuilder) -> bool:
        matched = False
        m_close = _CLOSING_RE.search(text)
        if m_close:
            sb.close = _parse_number(m_close.group(1), strict=True)
            matched = True
        m_nav = _NAV_AS_ON_RE.search(text)
        if m_nav:
            sb.nav_date = _parse_date_str(m_nav.group(1))
            sb.nav_value = _parse_number(m_nav.group(2), strict=True)
            matched = True
        m_val = _VALUATION_ON_RE.search(text)
        if m_val:
            sb.val_date = _parse_date_str(m_val.group(1))
            sb.val_value = _parse_number(m_val.group(2), strict=True)
            matched = True
        return matched

    for page_idx in range(n_pages):
        try:
            page = doc[page_idx]
            try:
                lines, total_chars = _extract_page_lines(page, page_idx, total_chars)
            finally:
                page.close()
        except pdfium.PdfiumError as exc:
            raise IngestionError(
                f"Could not read page {page_idx + 1} of this MFCentral CAS PDF. "
                "Download the statement again and import the new file."
            ) from exc

        seen_txn_on_page = False
        i = 0
        while i < len(lines):
            line = lines[i]
            text = line.text

            # 1. Statement period (unconditionally skipped on every page; captured on first match).
            m_per = _PERIOD_RE.search(text)
            if m_per:
                if period_from is None:
                    d_from = _parse_date_str(m_per.group(1))
                    d_to = _parse_date_str(m_per.group(2))
                    period_from = d_from.isoformat()
                    period_to = d_to.isoformat()
                    cov_end = d_to
                i += 1
                continue

            # 2. Skip page markers / section tabs / empty-section lines / footers.
            if _is_skippable_line(text):
                i += 1
                continue

            # 3. Table column header (single or multi-line with currency sub-headers).
            detected_layout, consumed = _detect_column_header(lines, i)
            if detected_layout is not None:
                active_layout = detected_layout
                i += consumed
                continue

            # 4. Investor header (before first folio).
            if not seen_first_folio and not _FOLIO_LINE_RE.match(text) and not _is_amc_line(text):
                m_pan_lbl = _PAN_LABEL_RE.search(text)
                if m_pan_lbl and not investor_pan:
                    investor_pan = m_pan_lbl.group(1).upper()
                m_name_lbl = _NAME_LABEL_RE.match(text)
                if m_name_lbl and not investor_name:
                    investor_name = m_name_lbl.group(1).strip()
                    i += 1
                    continue
                m_email_lbl = _EMAIL_LABEL_RE.match(text)
                if m_email_lbl and not investor_email:
                    m_em = _EMAIL_RE.search(m_email_lbl.group(1))
                    if m_em:
                        investor_email = m_em.group(1)
                    i += 1
                    continue

                m_pan = _PAN_RE.search(text)
                m_em = _EMAIL_RE.search(text)
                if m_pan or m_em:
                    if m_pan and not investor_pan:
                        investor_pan = m_pan.group(1).upper()
                    if m_em and not investor_email:
                        investor_email = m_em.group(1)
                    if not investor_name:
                        cut = m_pan.start() if m_pan else (m_em.start() if m_em else len(text))
                        cand_name = text[:cut].strip(" -:,|")
                        cand_name = re.sub(
                            r"\bPAN\s*[:\-]?\s*$",
                            "",
                            cand_name,
                            flags=re.IGNORECASE,
                        ).strip(" -:,|")
                        if cand_name and not _PAN_LABEL_RE.match(cand_name):
                            investor_name = cand_name
                    i += 1
                    continue

            # 5. Wrapped multi-line transaction description continuation (checked BEFORE _is_amc_line
            #    so wrapped narrations like "Switch to Axis MF" never split a folio).
            if (
                current_scheme is not None
                and current_scheme.txns
                and current_scheme.close is None
                and current_scheme.val_value is None
                and not _is_hard_structural_line(text)
            ):
                prev_txn = current_scheme.txns[-1]
                has_numeric_col = False
                if active_layout is not None:
                    for w in line.words:
                        if (
                            active_layout.classify_x(w.center) not in ("date", "transaction")
                            and _NUMERIC_TOKEN_RE.match(w.text)
                        ):
                            has_numeric_col = True
                            break
                if (
                    not has_numeric_col
                    and prev_txn.page_idx == line.page_idx
                    and 0.0 < prev_txn.baseline - line.baseline <= 14.0
                ):
                    combined_desc = f"{prev_txn.description} {text}".strip()
                    if len(combined_desc) > MAX_FIELD_LEN:
                        raise IngestionError(
                            f"MFCentral transaction description exceeds {MAX_FIELD_LEN} characters."
                        )
                    prev_txn.description = combined_desc
                    prev_txn.baseline = line.baseline
                    i += 1
                    continue

            # 6. AMC heading
            if _is_amc_line(text):
                _flush_scheme()
                current_amc = " ".join(text.split()).strip()
                current_folio = None
                current_folio_pan = None
                current_folio_kyc = None
                i += 1
                continue

            # 7. FOLIO NO line (stripping inline PAN, PANKYC, and KYC tokens).
            m_folio = _FOLIO_LINE_RE.match(text)
            if m_folio:
                _flush_scheme()
                seen_first_folio = True
                rest_folio = m_folio.group(1).strip()
                folio_pan: str | None = None
                folio_kyc: str | None = None

                m_fpan = _PAN_LABEL_RE.search(rest_folio)
                if m_fpan:
                    folio_pan = m_fpan.group(1).upper()
                    rest_folio = (
                        rest_folio[: m_fpan.start()].strip()
                        + " "
                        + rest_folio[m_fpan.end() :].strip()
                    )
                m_fpankyc = _PANKYC_RE.search(rest_folio)
                if m_fpankyc:
                    rest_folio = (
                        rest_folio[: m_fpankyc.start()].strip()
                        + " "
                        + rest_folio[m_fpankyc.end() :].strip()
                    )
                m_fkyc = _KYC_LINE_RE.search(rest_folio)
                if m_fkyc:
                    folio_kyc = " ".join(m_fkyc.group(1).upper().split())
                    rest_folio = (
                        rest_folio[: m_fkyc.start()].strip()
                        + " "
                        + rest_folio[m_fkyc.end() :].strip()
                    )

                current_folio = " ".join(rest_folio.split()).strip(" -:,")
                current_folio_pan = folio_pan or investor_pan
                current_folio_kyc = folio_kyc
                i += 1
                continue

            # Ignore stray pre-folio lines
            if current_folio is None:
                i += 1
                continue

            # 8. Standalone KYC / PANKYC / PAN lines after FOLIO NO
            if (
                (_KYC_LINE_RE.match(text) or _PANKYC_RE.match(text))
                and not _OPENING_RE.search(text)
                and not _ISIN_RE.search(text)
            ):
                m_k = _KYC_LINE_RE.search(text)
                if m_k:
                    current_folio_kyc = " ".join(m_k.group(1).upper().split())
                    if current_scheme is not None and not current_scheme.kyc:
                        current_scheme.kyc = current_folio_kyc
                i += 1
                continue
            if _PAN_LABEL_RE.match(text) and not _OPENING_RE.search(text) and not _ISIN_RE.search(text):
                m_p = _PAN_LABEL_RE.search(text)
                if m_p:
                    current_folio_pan = m_p.group(1).upper()
                    if current_scheme is not None:
                        current_scheme.pan = current_folio_pan
                i += 1
                continue

            # 9. Closing / NAV / Valuation lines (combined or split)
            if _CLOSING_RE.search(text) or _NAV_AS_ON_RE.search(text) or _VALUATION_ON_RE.search(text):
                sb = _ensure_scheme()
                _parse_closing_nav_valuation(text, sb)
                i += 1
                continue

            # 10. "No Transaction during this statement period"
            if _NO_TXN_RE.search(text):
                sb = _ensure_scheme()
                sb.no_transactions = True
                i += 1
                continue

            # 11. Dated transaction row
            if _DATE_TOKEN_RE.match(line.words[0].text):
                sb = _ensure_scheme()
                txn = _parse_transaction_line(
                    line,
                    active_layout,
                    is_first_on_page=not seen_txn_on_page,
                )
                if txn is not None:
                    seen_txn_on_page = True
                    total_txns += 1
                    if total_txns > MAX_TRANSACTIONS:
                        raise IngestionError(
                            f"MFCentral CAS PDF exceeds the {MAX_TRANSACTIONS:,}-transaction limit."
                        )
                    sb.txns.append(txn)
                i += 1
                continue

            # 12. Opening Unit Balance (standalone or inline with scheme header)
            m_open = _OPENING_RE.search(text)
            if m_open:
                if current_scheme is not None and (
                    current_scheme.close is not None
                    or current_scheme.val_value is not None
                    or current_scheme.txns
                    or current_scheme.no_transactions
                ):
                    _flush_scheme()
                sb = _ensure_scheme()
                sb.opening = _parse_number(m_open.group(1), strict=True)
                prefix = text[: m_open.start()].strip()
                if prefix:
                    sb.header_lines.append(prefix)
                i += 1
                continue

            # 13. Otherwise, buffer as scheme header line
            if current_scheme is not None and (
                current_scheme.close is not None
                or current_scheme.val_value is not None
                or current_scheme.txns
                or current_scheme.no_transactions
            ):
                _flush_scheme()
            sb = _ensure_scheme()
            sb.header_lines.append(text)
            i += 1

    _flush_scheme()

    folios_list = [folios_map[k] for k in folios_order if folios_map[k]["schemes"]]
    if not folios_list:
        raise IngestionError(MFCENTRAL_EMPTY_MESSAGE)

    # Ensure every folio has PAN populated (falling back to investor_pan).
    for f in folios_list:
        if not f.get("PAN") and investor_pan:
            f["PAN"] = investor_pan

    return {
        "statement_period": {"from": period_from, "to": period_to},
        "file_type": "MFCENTRAL",
        "cas_type": "DETAILED",
        "investor_info": {
            "name": investor_name,
            "email": investor_email,
            "address": "",
            "mobile": "",
        },
        "folios": folios_list,
        "parse_warnings": warnings,
    }


__all__ = [
    "MAX_CHARS_PER_PAGE",
    "MAX_FIELD_LEN",
    "MAX_PAGES",
    "MAX_TOTAL_CHARS",
    "MAX_TRANSACTIONS",
    "MAX_WARNINGS",
    "MFCENTRAL_EMPTY_MESSAGE",
    "MFCENTRAL_PARSER_VERSION",
    "MFCENTRAL_SUMMARY_MESSAGE",
    "MFCENTRAL_UNSUPPORTED_MESSAGE",
    "diagnose_mfcentral_failure",
    "parse_mfcentral_detailed_cas",
    "probe_mfcentral_document",
]
