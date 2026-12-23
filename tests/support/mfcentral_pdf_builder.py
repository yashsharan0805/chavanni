"""Pure-stdlib synthetic PDF 1.4 builder with RC4-128 encryption for MFCentral CAS tests."""

from __future__ import annotations

import hashlib
import struct
from collections.abc import Sequence
from dataclasses import dataclass

# Standard PDF 1.4 password padding string (Algorithm 3.2).
_PDF_PADDING = bytes(
    [
        0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41,
        0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
        0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80,
        0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
    ]
)

# Column x-positions on a standard Letter/A4-width page (612 x 792 pt).
COL_DATE_X = 36.0
COL_TXN_X = 112.0
COL_AMT_X = 330.0
COL_UNITS_X = 408.0
COL_NAV_X = 478.0
COL_BAL_X = 538.0


def _rc4(key: bytes, data: bytes) -> bytes:
    s = list(range(256))
    j = 0
    klen = len(key)
    for i in range(256):
        j = (j + s[i] + key[i % klen]) & 0xFF
        s[i], s[j] = s[j], s[i]
    i = 0
    j = 0
    out = bytearray(len(data))
    for idx, b in enumerate(data):
        i = (i + 1) & 0xFF
        j = (j + s[i]) & 0xFF
        s[i], s[j] = s[j], s[i]
        out[idx] = b ^ s[(s[i] + s[j]) & 0xFF]
    return bytes(out)


def _pad_password(pw: str) -> bytes:
    raw = pw.encode("latin-1", errors="replace")[:32]
    return raw + _PDF_PADDING[: 32 - len(raw)]


def _compute_o_entry(owner_pw: str, user_pw: str) -> bytes:
    # Algorithm 3.3 (Revision 3, 128-bit key = 16 bytes).
    key = hashlib.md5(_pad_password(owner_pw or user_pw)).digest()
    for _ in range(50):
        key = hashlib.md5(key).digest()
    enc = _rc4(key[:16], _pad_password(user_pw))
    for i in range(1, 20):
        step_key = bytes(b ^ i for b in key[:16])
        enc = _rc4(step_key, enc)
    return enc


def _compute_encryption_key(user_pw: str, o_entry: bytes, p_val: int, file_id: bytes) -> bytes:
    # Algorithm 3.2 (Revision 3, 128-bit key = 16 bytes).
    h = hashlib.md5()
    h.update(_pad_password(user_pw))
    h.update(o_entry)
    h.update(struct.pack("<i", p_val))
    h.update(file_id)
    digest = h.digest()
    for _ in range(50):
        digest = hashlib.md5(digest[:16]).digest()
    return digest[:16]


def _compute_u_entry(enc_key: bytes, file_id: bytes) -> bytes:
    # Algorithm 3.5 (Revision 3).
    h = hashlib.md5()
    h.update(_PDF_PADDING)
    h.update(file_id)
    enc = _rc4(enc_key, h.digest())
    for i in range(1, 20):
        step_key = bytes(b ^ i for b in enc_key)
        enc = _rc4(step_key, enc)
    return enc + (b"\x00" * 16)


def _encrypt_object_bytes(enc_key: bytes, obj_num: int, gen_num: int, data: bytes) -> bytes:
    # Algorithm 3.1.
    obj_key_input = enc_key + obj_num.to_bytes(3, "little") + gen_num.to_bytes(2, "little")
    obj_key = hashlib.md5(obj_key_input).digest()
    return _rc4(obj_key[: min(len(enc_key) + 5, 16)], data)


def _pdf_escape(text: str) -> bytes:
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    return escaped.encode("latin-1", errors="replace")


def _pdf_hex(data: bytes) -> bytes:
    return b"<" + data.hex().upper().encode("ascii") + b">"


def build_positioned_pdf(
    pages: Sequence[Sequence[tuple[float, float, str, float]]],
    *,
    user_password: str | None = None,
    owner_password: str | None = None,
    producer: str | None = None,
    page_size: tuple[float, float] = (612.0, 792.0),
) -> bytes:
    """Build a valid PDF 1.4 with positioned Helvetica text and optional RC4-128 encryption.

    Each page is a sequence of `(x, y, text, font_size)` tuples in PDF points (612x792 page).
    """
    if not pages:
        pages = [[]]

    file_id = hashlib.md5(b"chavanni-synthetic-mfcentral-pdf-id").digest()
    encrypted = user_password is not None or owner_password is not None
    enc_key: bytes | None = None
    o_entry = b""
    u_entry = b""
    p_val = -4  # Print + copy permitted, standard Revision 3 flags.

    if encrypted:
        u_pw = user_password or ""
        o_pw = owner_password or u_pw
        o_entry = _compute_o_entry(o_pw, u_pw)
        enc_key = _compute_encryption_key(u_pw, o_entry, p_val, file_id)
        u_entry = _compute_u_entry(enc_key, file_id)

    # Object numbering:
    # 1: Catalog
    # 2: Pages
    # 3: Font (/F1 Helvetica)
    # 4..: For each page: content stream obj, page dict obj
    # Optional: Info dict, Encrypt dict
    objects: dict[int, bytes] = {}
    page_ids: list[int] = []
    next_id = 4

    for page_items in pages:
        content_id = next_id
        page_id = next_id + 1
        next_id += 2
        page_ids.append(page_id)

        ops: list[bytes] = []
        for x, y, text, size in page_items:
            if not text:
                continue
            ops.append(
                b"BT /F1 "
                + f"{size:.1f}".encode("ascii")
                + b" Tf 1 0 0 1 "
                + f"{x:.2f} {y:.2f}".encode("ascii")
                + b" Tm ("
                + _pdf_escape(text)
                + b") Tj ET"
            )
        stream_bytes = b"\n".join(ops)
        if enc_key is not None:
            stream_bytes = _encrypt_object_bytes(enc_key, content_id, 0, stream_bytes)
        objects[content_id] = (
            f"<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
            + stream_bytes
            + b"\nendstream"
        )
        pw, ph = page_size
        objects[page_id] = (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {pw:.0f} {ph:.0f}] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >>"
        ).encode("ascii")

    kids_str = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects[1] = b"<< /Type /Catalog /Pages 2 0 R >>"
    objects[2] = f"<< /Type /Pages /Kids [{kids_str}] /Count {len(page_ids)} >>".encode("ascii")
    objects[3] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"

    info_id: int | None = None
    if producer:
        info_id = next_id
        next_id += 1
        prod_raw = producer.encode("latin-1", errors="replace")
        if enc_key is not None:
            prod_enc = _encrypt_object_bytes(enc_key, info_id, 0, prod_raw)
            prod_token = _pdf_hex(prod_enc)
        else:
            prod_token = b"(" + _pdf_escape(producer) + b")"
        objects[info_id] = b"<< /Producer " + prod_token + b" >>"

    encrypt_id: int | None = None
    if encrypted:
        encrypt_id = next_id
        next_id += 1
        objects[encrypt_id] = (
            b"<< /Filter /Standard /V 2 /R 3 /Length 128 "
            + f"/P {p_val} ".encode("ascii")
            + b"/O "
            + _pdf_hex(o_entry)
            + b" /U "
            + _pdf_hex(u_entry)
            + b" >>"
        )

    buf = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: dict[int, int] = {}
    for obj_num in range(1, next_id):
        offsets[obj_num] = len(buf)
        buf.extend(f"{obj_num} 0 obj\n".encode("ascii"))
        buf.extend(objects[obj_num])
        buf.extend(b"\nendobj\n")

    xref_pos = len(buf)
    buf.extend(f"xref\n0 {next_id}\n".encode("ascii"))
    buf.extend(b"0000000000 65535 f \n")
    for obj_num in range(1, next_id):
        buf.extend(f"{offsets[obj_num]:010d} 00000 n \n".encode("ascii"))

    trailer_parts = [
        f"/Size {next_id}".encode("ascii"),
        b"/Root 1 0 R",
        b"/ID [" + _pdf_hex(file_id) + b" " + _pdf_hex(file_id) + b"]",
    ]
    if info_id is not None:
        trailer_parts.append(f"/Info {info_id} 0 R".encode("ascii"))
    if encrypt_id is not None:
        trailer_parts.append(f"/Encrypt {encrypt_id} 0 R".encode("ascii"))

    buf.extend(b"trailer\n<< " + b" ".join(trailer_parts) + b" >>\n")
    buf.extend(f"startxref\n{xref_pos}\n%%EOF\n".encode("ascii"))
    return bytes(buf)


@dataclass(slots=True)
class SyntheticTxn:
    date: str
    description: str
    amount: str | None = None
    units: str | None = None
    nav: str | None = None
    balance: str | None = None
    continuation_lines: Sequence[str] = ()


@dataclass(slots=True)
class SyntheticScheme:
    amc: str
    folio: str
    header_lines: Sequence[str]
    opening: str | None = "0.000"
    opening_inline: bool = False
    kyc_line: str | None = "KYC : OK"
    folio_pan: str | None = None
    no_transactions: bool = False
    txns: Sequence[SyntheticTxn] = ()
    closing: str | None = None
    nav_date: str | None = None
    nav_value: str | None = None
    val_date: str | None = None
    val_value: str | None = None
    split_closing_lines: bool = False


def _add_table_header(items: list[tuple[float, float, str, float]], y: float) -> float:
    items.append((COL_DATE_X, y, "Date", 8.5))
    items.append((COL_TXN_X, y, "Transaction", 8.5))
    items.append((COL_AMT_X, y, "Amount", 8.5))
    items.append((COL_UNITS_X, y, "Units", 8.5))
    items.append((COL_NAV_X, y, "Price", 8.5))
    items.append((COL_BAL_X, y, "Unit Balance", 8.5))
    return y - 16.0


def build_mfcentral_detailed_pdf(
    schemes: Sequence[SyntheticScheme],
    *,
    period_from: str | None = "01-Jan-2024",
    period_to: str | None = "31-Dec-2024",
    investor_name: str = "AARAV SHARMA",
    investor_pan: str = "ABCDE1234F",
    investor_email: str = "aarav@example.test",
    one_line_investor: bool = True,
    marker: str = "MFCentralDetailCAS_v1.0",
    password: str | None = None,
    producer: str | None = "Stimulsoft Reports",
    page_break_before_txn_index: int | None = None,
    duplicate_last_txn_on_break: bool = False,
    extra_pages_after_first_txn: bool = False,
) -> bytes:
    """Build a synthetic MFCentral Detailed CAS PDF with realistic positioned columns."""
    pages: list[list[tuple[float, float, str, float]]] = []
    cur: list[tuple[float, float, str, float]] = []
    y = 760.0

    def start_new_page(repeat_header: bool = True) -> None:
        nonlocal cur, y
        if cur:
            pages.append(cur)
        cur = []
        y = 760.0
        if marker:
            cur.append((36.0, y, marker, 7.5))
            y -= 14.0
        cur.append((200.0, y, "Consolidated Account Statement", 11.0))
        y -= 16.0
        if repeat_header:
            y = _add_table_header(cur, y)

    # Page 1 header
    if marker:
        cur.append((36.0, y, marker, 7.5))
        y -= 14.0
    cur.append((200.0, y, "Consolidated Account Statement", 11.0))
    y -= 15.0
    if period_from and period_to:
        cur.append((170.0, y, f"( From Date : {period_from} To Date : {period_to} )", 9.0))
        y -= 16.0
    if one_line_investor:
        cur.append((36.0, y, f"{investor_name}   {investor_pan}   {investor_email}", 9.0))
        y -= 16.0
    else:
        cur.append((36.0, y, f"Name : {investor_name}", 9.0))
        y -= 13.0
        cur.append((36.0, y, f"PAN : {investor_pan}", 9.0))
        y -= 13.0
        cur.append((36.0, y, f"Email : {investor_email}", 9.0))
        y -= 16.0

    y = _add_table_header(cur, y)

    def ensure_space(needed: float = 40.0) -> None:
        if y < needed:
            start_new_page(repeat_header=True)

    last_amc: str | None = None
    last_folio: str | None = None
    global_txn_idx = 0

    for sc in schemes:
        ensure_space(90.0)
        if sc.amc != last_amc:
            cur.append((36.0, y, sc.amc, 9.5))
            y -= 14.0
            last_amc = sc.amc
            last_folio = None

        if sc.folio != last_folio:
            folio_line = f"FOLIO NO: {sc.folio}"
            if sc.folio_pan:
                folio_line += f"  PAN : {sc.folio_pan}"
            cur.append((36.0, y, folio_line, 9.0))
            y -= 13.0
            if sc.kyc_line:
                cur.append((36.0, y, sc.kyc_line, 8.5))
                y -= 12.0
            last_folio = sc.folio

        for h_idx, hline in enumerate(sc.header_lines):
            text = hline
            if sc.opening_inline and sc.opening is not None and h_idx == len(sc.header_lines) - 1:
                text = f"{text} Opening Unit Balance: {sc.opening}"
            cur.append((36.0, y, text, 8.5))
            y -= 12.0

        if not sc.opening_inline and sc.opening is not None:
            cur.append((36.0, y, f"Opening Unit Balance: {sc.opening}", 8.5))
            y -= 13.0

        if sc.no_transactions:
            cur.append((36.0, y, "No Transaction during this statement period", 8.5))
            y -= 13.0

        prev_txn: SyntheticTxn | None = None
        for t in sc.txns:
            if (
                page_break_before_txn_index is not None
                and global_txn_idx == page_break_before_txn_index
            ) or (extra_pages_after_first_txn and global_txn_idx == 1):
                start_new_page(repeat_header=True)
                if duplicate_last_txn_on_break and prev_txn is not None:
                    cur.append((COL_DATE_X, y, prev_txn.date, 8.5))
                    cur.append((COL_TXN_X, y, prev_txn.description, 8.5))
                    if prev_txn.amount is not None:
                        cur.append((COL_AMT_X, y, prev_txn.amount, 8.5))
                    if prev_txn.units is not None:
                        cur.append((COL_UNITS_X, y, prev_txn.units, 8.5))
                    if prev_txn.nav is not None:
                        cur.append((COL_NAV_X, y, prev_txn.nav, 8.5))
                    if prev_txn.balance is not None:
                        cur.append((COL_BAL_X, y, prev_txn.balance, 8.5))
                    y -= 12.0
                    for cl in prev_txn.continuation_lines:
                        cur.append((COL_TXN_X, y, cl, 8.5))
                        y -= 10.0

            ensure_space(50.0)
            cur.append((COL_DATE_X, y, t.date, 8.5))
            cur.append((COL_TXN_X, y, t.description, 8.5))
            if t.amount is not None:
                cur.append((COL_AMT_X, y, t.amount, 8.5))
            if t.units is not None:
                cur.append((COL_UNITS_X, y, t.units, 8.5))
            if t.nav is not None:
                cur.append((COL_NAV_X, y, t.nav, 8.5))
            if t.balance is not None:
                cur.append((COL_BAL_X, y, t.balance, 8.5))
            y -= 11.0
            for cl in t.continuation_lines:
                cur.append((COL_TXN_X, y, cl, 8.5))
                y -= 10.0
            y -= 2.0
            prev_txn = t
            global_txn_idx += 1

        ensure_space(45.0)
        if sc.split_closing_lines:
            if sc.closing is not None:
                cur.append((36.0, y, f"Closing Unit Balance: {sc.closing}", 8.5))
                y -= 12.0
            if sc.nav_date and sc.nav_value is not None:
                cur.append((36.0, y, f"Nav as on {sc.nav_date}: INR {sc.nav_value}", 8.5))
                y -= 12.0
            if sc.val_date and sc.val_value is not None:
                cur.append((36.0, y, f"Valuation on {sc.val_date} : INR {sc.val_value}", 8.5))
                y -= 14.0
        else:
            parts: list[str] = []
            if sc.closing is not None:
                parts.append(f"Closing Unit Balance: {sc.closing}")
            if sc.nav_date and sc.nav_value is not None:
                parts.append(f"Nav as on {sc.nav_date}: INR {sc.nav_value}")
            if sc.val_date and sc.val_value is not None:
                parts.append(f"Valuation on {sc.val_date} : INR {sc.val_value}")
            if parts:
                cur.append((36.0, y, "   ".join(parts), 8.5))
                y -= 16.0

    if cur:
        pages.append(cur)

    # Add Page X of Y footer to each page.
    total_pages = len(pages)
    for idx, p in enumerate(pages, start=1):
        p.append((260.0, 24.0, f"Page {idx} of {total_pages}", 7.5))
        p.append((36.0, 12.0, "This is a system generated statement.", 7.0))

    return build_positioned_pdf(pages, user_password=password, producer=producer)


def build_mfcentral_summary_pdf(
    *,
    as_on_date: str = "31-Dec-2024",
    marker: str = "MFCentralCASSummary_v1.0",
    password: str | None = None,
    producer: str | None = "Stimulsoft Reports",
) -> bytes:
    """Build a synthetic MFCentral Summary CAS PDF (unsupported format)."""
    page1 = [
        (36.0, 760.0, marker, 7.5),
        (180.0, 742.0, "MFCentral Consolidated Account Summary", 11.0),
        (200.0, 724.0, f"As on Date: {as_on_date}", 9.0),
        (36.0, 700.0, "AARAV SHARMA   ABCDE1234F   aarav@example.test", 9.0),
        (36.0, 675.0, "PPFAS Mutual Fund   Folio 10293847/01   Closing Units: 100.000", 8.5),
    ]
    return build_positioned_pdf([page1], user_password=password, producer=producer)
