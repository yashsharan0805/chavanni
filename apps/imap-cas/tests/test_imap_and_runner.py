"""Mock IMAP read-only safety and end-to-end runner/submitter tests."""

from __future__ import annotations

import json
import logging
from dataclasses import replace
from typing import Any

import dkim
import httpx
import pytest
from chavanni_imap_cas.config import ImapCasConfig
from chavanni_imap_cas.dkim_verify import DkimDnsLookupError
from chavanni_imap_cas.runner import CycleSummary, run_once
from chavanni_imap_cas.submitter import deterministic_retry_key
from pytest import LogCaptureFixture
from test_dkim import _GMAIL_TWO_DKIM_PASSES, _build_mime_email, _generate_rsa_pair, _sign_email


class FakeImapClient:
    """Mock IMAP4_SSL verifying readonly=True, UID commands, RFC822.SIZE, and BODY.PEEK[]."""

    def __init__(self, messages: dict[str, bytes], *, oversized_uid: str | None = None) -> None:
        self.messages = messages
        self.oversized_uid = oversized_uid
        self.calls: list[tuple[Any, ...]] = []

    def login(self, user: str, password: str):
        self.calls.append(("login", user))
        return "OK", [b"Logged in"]

    def select(self, folder: str, readonly: bool = False):
        self.calls.append(("select", folder, readonly))
        assert readonly is True, "IMAP folder MUST be opened read-only (EXAMINE)"
        return "OK", [b"1"]

    def uid(self, command: str, *args: Any):
        self.calls.append(("uid", command, *args))
        cmd = command.upper()
        if cmd == "SEARCH":
            return "OK", [" ".join(self.messages.keys()).encode("ascii")]
        if cmd == "FETCH":
            uid = str(args[0])
            spec = str(args[1])
            assert "BODY.PEEK" in spec, "Must use BODY.PEEK so \\Seen is never modified"
            raw = self.messages[uid]
            if "HEADER.FIELDS" in spec:
                size = 30 * 1024 * 1024 if uid == self.oversized_uid else len(raw)
                head = raw.split(b"\r\n\r\n", 1)[0] + b"\r\n\r\n"
                meta = f"{uid} (UID {uid} RFC822.SIZE {size} BODY[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)] {{{len(head)}}}".encode("ascii")
                return "OK", [(meta, head), b")"]
            assert uid != self.oversized_uid, "Oversized message body must never be downloaded"
            return "OK", [(f"{uid} (BODY[] {{{len(raw)}}}".encode("ascii"), raw), b")"]
        raise AssertionError(f"Unexpected mutating IMAP command: {command}")

    def logout(self):
        self.calls.append(("logout",))
        return "BYE", [b"Logged out"]


def _cfg() -> ImapCasConfig:
    return ImapCasConfig(
        chavanni_url="http://127.0.0.1:8787",
        chavanni_token="chv_submit_only_token_12345",
        imap_host="imap.example.com",
        imap_port=993,
        imap_username="investor@example.com",
        imap_password="app-password",
        allowed_senders=("@camsonline.com",),
    )


def test_runner_end_to_end_readonly_imap_idempotent_and_app_runs() -> None:
    priv, txt = _generate_rsa_pair()
    pdf = b"%PDF-1.4\n%monthly-cas\n"
    second = _sign_email(
        _build_mime_email("donotreply@camsonline.com", pdf_bytes=pdf),
        priv_pem=priv,
        domain=b"camsonline.com",
        selector=b"s2",
    )
    signed = _sign_email(
        second,
        priv_pem=priv,
        domain=b"camsonline.com",
    )
    signed = _GMAIL_TWO_DKIM_PASSES + signed
    dns_map = {b"s2._domainkey.camsonline.com.": txt}

    seen_retry_keys: set[str] = set()
    app_run_payloads: list[dict[str, Any]] = []
    submitted_bodies: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["Authorization"] == "Bearer chv_submit_only_token_12345"
        if request.url.path == "/api/ext/submit/file":
            body = request.read()
            submitted_bodies.append(body)
            expected_key = deterministic_retry_key(pdf)
            assert expected_key.encode("ascii") in body
            assert b"camsonline.com" in body
            assert b'name="email_dkim_passed"\r\n\r\ntrue\r\n' in body
            dedup = expected_key in seen_retry_keys
            seen_retry_keys.add(expected_key)
            return httpx.Response(
                200,
                json={"submission_id": 1, "state": "queued", "deduplicated": dedup},
            )
        if request.url.path == "/api/ext/app-runs":
            app_run_payloads.append(json.loads(request.read().decode("utf-8")))
            return httpx.Response(200, json={"recorded": True})
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    fake_imap = FakeImapClient({"101": signed, "102": signed}, oversized_uid="102")

    # First run: submits 101, skips oversized 102 before downloading body!
    res1 = run_once(
        _cfg(),
        imap_factory=lambda *a, **kw: fake_imap,
        dnsfunc=lambda name, timeout=5.0: dns_map.get(name),
        transport=transport,
        sleep_fn=lambda _: None,
    )
    assert res1.messages_checked == 2
    assert res1.attachments_found == 1
    assert res1.submitted == 1
    assert res1.deduplicated == 0
    assert res1.skipped_dkim_failed == 0
    assert res1.skipped_too_large == 1
    assert "message_too_large" in res1.errors

    # Second run: exact same attachment deduplicates cleanly!
    fake_imap2 = FakeImapClient({"101": signed})
    res2 = run_once(
        _cfg(),
        imap_factory=lambda *a, **kw: fake_imap2,
        dnsfunc=lambda name, timeout=5.0: dns_map.get(name),
        transport=transport,
        sleep_fn=lambda _: None,
    )
    assert res2.submitted == 0
    assert res2.deduplicated == 1
    assert res2.errors == ()
    assert len(app_run_payloads) == 2
    assert app_run_payloads[-1]["stats"]["deduplicated"] == 1
    assert app_run_payloads[-1]["errors"] == []


def test_runner_refuses_redirects_and_does_not_retry_401() -> None:
    priv, txt = _generate_rsa_pair()
    signed = _sign_email(
        _build_mime_email("donotreply@camsonline.com"),
        priv_pem=priv,
        domain=b"camsonline.com",
    )
    dns_map = {b"s1._domainkey.camsonline.com.": txt}

    submit_attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal submit_attempts
        if request.url.path == "/api/ext/submit/file":
            submit_attempts += 1
            return httpx.Response(401, json={"detail": "Unauthorized"})
        if request.url.path == "/api/ext/app-runs":
            return httpx.Response(401, json={"detail": "Unauthorized"})
        return httpx.Response(404)

    res = run_once(
        _cfg(),
        imap_factory=lambda *a, **kw: FakeImapClient({"1": signed}),
        dnsfunc=lambda name, timeout=5.0: dns_map.get(name),
        transport=httpx.MockTransport(handler),
        sleep_fn=lambda _: None,
    )
    assert submit_attempts == 1  # Never retries 401!
    assert "submit_auth_failed" in res.errors


@pytest.mark.parametrize("pdf", [b"%PDF-1.4\n%monthly-cas\n", b"This is not a PDF"])
def test_runner_submits_verified_mail_with_unsigned_mime_headers_for_review_only(pdf: bytes) -> None:
    priv, txt = _generate_rsa_pair()
    raw = _build_mime_email("donotreply@camsonline.com", pdf_bytes=pdf)
    second = _sign_email(
        raw,
        priv_pem=priv,
        domain=b"camsonline.com",
        selector=b"s2",
        include_headers=[b"from", b"subject"],
    )
    signed = _sign_email(
        second,
        priv_pem=priv,
        domain=b"camsonline.com",
        include_headers=[b"from", b"to"],
    )
    dns_records = {b"s1._domainkey.camsonline.com.": txt, b"s2._domainkey.camsonline.com.": txt}
    valid_pdf = pdf.startswith(b"%PDF-")
    submitted_bodies: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/ext/submit/file":
            submitted_bodies.append(request.read())
            return httpx.Response(200, json={"submission_id": 1, "state": "queued"})
        assert request.url.path == "/api/ext/app-runs"
        return httpx.Response(200, json={"recorded": True})

    result = run_once(
        _cfg(),
        imap_factory=lambda *a, **kw: FakeImapClient({"1": _GMAIL_TWO_DKIM_PASSES + signed}),
        dnsfunc=lambda name, timeout=5.0: dns_records.get(name),
        transport=httpx.MockTransport(handler),
    )

    assert result.attachments_found == 1
    assert result.submitted == int(valid_pdf)
    assert result.skipped_dkim_failed == int(not valid_pdf)
    assert result.errors == ()
    if valid_pdf:
        [body] = submitted_bodies
        assert b'name="channel"\r\n\r\nemail\r\n' in body
        assert b'name="email_dkim_passed"\r\n\r\nfalse\r\n' in body
        assert b'name="email_sender_domain"\r\n\r\ncamsonline.com\r\n' in body
        assert pdf in body
    else:
        assert not submitted_bodies


def test_runner_reports_dns_error_for_a_pdf_queued_for_review() -> None:
    priv, txt = _generate_rsa_pair()
    raw = _build_mime_email("donotreply@camsonline.com")
    second = _sign_email(
        raw,
        priv_pem=priv,
        domain=b"camsonline.com",
        selector=b"s2",
        include_headers=[b"from", b"to"],
    )
    signed = _sign_email(
        second, priv_pem=priv, domain=b"camsonline.com", include_headers=[b"from", b"subject"]
    )

    def lookup(name: bytes, timeout: float = 5.0) -> bytes | None:
        if name == b"s2._domainkey.camsonline.com.":
            raise DkimDnsLookupError("Synthetic DNS timeout")
        assert name == b"s1._domainkey.camsonline.com."
        return txt

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/ext/submit/file":
            assert b'name="email_dkim_passed"\r\n\r\nfalse\r\n' in request.read()
            return httpx.Response(200, json={"submission_id": 1, "state": "queued"})
        assert request.url.path == "/api/ext/app-runs"
        report = json.loads(request.read())
        assert report["stats"]["submitted"] == 1
        assert report["errors"] == ["dkim_dns_error"]
        return httpx.Response(200, json={"recorded": True})

    result = run_once(
        _cfg(),
        imap_factory=lambda *a, **kw: FakeImapClient({"1": signed}),
        dnsfunc=lookup,
        transport=httpx.MockTransport(handler),
    )

    assert result.submitted == 1
    assert result.skipped_dkim_failed == 0
    assert result.errors == ("dkim_dns_error",)


def test_runner_retries_after_dns_error_on_the_signature_covering_mime_headers() -> None:
    priv, txt = _generate_rsa_pair()
    raw = _build_mime_email("donotreply@camsonline.com")
    second = _sign_email(raw, priv_pem=priv, domain=b"camsonline.com", selector=b"s2")
    signed = _sign_email(
        second, priv_pem=priv, domain=b"camsonline.com", include_headers=[b"from", b"subject"]
    )
    dns_down = True
    submitted_bodies: list[bytes] = []

    def lookup(name: bytes, timeout: float = 5.0) -> bytes | None:
        if dns_down and name == b"s2._domainkey.camsonline.com.":
            raise DkimDnsLookupError("Synthetic DNS timeout")
        return txt

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/ext/submit/file":
            submitted_bodies.append(request.read())
            return httpx.Response(200, json={"submission_id": 1, "state": "queued"})
        return httpx.Response(200, json={"recorded": True})

    def scan() -> CycleSummary:
        return run_once(
            _cfg(),
            imap_factory=lambda *a, **kw: FakeImapClient({"1": signed}),
            dnsfunc=lookup,
            transport=httpx.MockTransport(handler),
        )

    first = scan()
    assert first.submitted == 0
    assert first.skipped_dkim_failed == 1
    assert first.errors == ("dkim_dns_error",)

    dns_down = False
    assert scan().submitted == 1
    [body] = submitted_bodies
    assert b'name="email_dkim_passed"\r\n\r\ntrue\r\n' in body


@pytest.mark.parametrize("submit_on_dkim_failure", [False, True])
def test_runner_review_only_non_pdf_follows_dkim_failure_setting(
    submit_on_dkim_failure: bool,
) -> None:
    priv, txt = _generate_rsa_pair()
    raw = _build_mime_email("donotreply@camsonline.com", pdf_bytes=b"date,amount\n").replace(
        b".pdf", b".csv"
    )
    signed = _sign_email(
        raw, priv_pem=priv, domain=b"camsonline.com", include_headers=[b"from", b"subject"]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/ext/submit/file":
            assert b'name="email_dkim_passed"\r\n\r\nfalse\r\n' in request.read()
            return httpx.Response(200, json={"submission_id": 1, "state": "queued"})
        return httpx.Response(200, json={"recorded": True})

    result = run_once(
        replace(
            _cfg(),
            allowed_extensions=(".pdf", ".csv"),
            submit_on_dkim_failure=submit_on_dkim_failure,
        ),
        imap_factory=lambda *a, **kw: FakeImapClient({"1": signed}),
        dnsfunc=lambda name, timeout=5.0: txt,
        transport=httpx.MockTransport(handler),
    )

    assert result.attachments_found == 1
    assert result.submitted == int(submit_on_dkim_failure)
    assert result.skipped_dkim_failed == int(not submit_on_dkim_failure)


@pytest.mark.parametrize("submit_on_dkim_failure", [False, True])
def test_runner_rejects_attachment_smuggled_with_bare_cr_in_unsigned_header(
    submit_on_dkim_failure: bool,
) -> None:
    priv, txt = _generate_rsa_pair()
    signed = _sign_email(
        _build_mime_email("donotreply@camsonline.com"), priv_pem=priv, domain=b"camsonline.com"
    )
    from_line = b"From: donotreply@camsonline.com\r\n"
    assert signed.count(from_line) == 1
    # dkimpy reads X-Pad as one unsigned header; Python's parser sees the end of the headers and a PDF.
    crafted = (
        from_line
        + b"MIME-Version: 1.0\r\n"
        + b'Content-Type: multipart/mixed; boundary="b"\r\n'
        + b"X-Pad: x\r\r--b\rContent-Type: application/pdf\r"
        + b'Content-Disposition: attachment; filename="cas.pdf"\r\r%PDF-1.4 injected\r--b--\r\n'
        + signed.replace(from_line, b"")
    )
    assert dkim.verify(crafted, dnsfunc=lambda name, timeout=5.0: txt)

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/ext/app-runs"
        return httpx.Response(200, json={"recorded": True})

    result = run_once(
        replace(_cfg(), submit_on_dkim_failure=submit_on_dkim_failure),
        imap_factory=lambda *a, **kw: FakeImapClient({"1": crafted}),
        dnsfunc=lambda name, timeout=5.0: txt,
        transport=httpx.MockTransport(handler),
    )

    assert result.attachments_found == 1
    assert result.submitted == 0
    assert result.skipped_dkim_failed == 1


def test_runner_rejects_ambiguous_mime_with_dkim_failure_submissions_enabled() -> None:
    raw = b"MIME-Version: 1.0\r\n" + _build_mime_email("donotreply@camsonline.com")

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/ext/app-runs"
        return httpx.Response(200, json={"recorded": True})

    result = run_once(
        replace(_cfg(), submit_on_dkim_failure=True),
        imap_factory=lambda *a, **kw: FakeImapClient({"1": raw}),
        transport=httpx.MockTransport(handler),
    )

    assert result.attachments_found == 1
    assert result.submitted == 0
    assert result.skipped_dkim_failed == 1


def test_runner_preserves_dns_error_and_reports_dkim_rejections(
    caplog: LogCaptureFixture,
) -> None:
    priv, _txt = _generate_rsa_pair()
    raw = _build_mime_email("donotreply@camsonline.com")
    second = _sign_email(
        raw,
        priv_pem=priv,
        domain=b"example.invalid",
        selector=b"s2",
    )
    signed = _sign_email(second, priv_pem=priv, domain=b"camsonline.com")

    def lookup(name: bytes, timeout: float = 5.0) -> bytes | None:
        assert name == b"s1._domainkey.camsonline.com."
        raise DkimDnsLookupError("Synthetic DNS timeout")

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/ext/app-runs"
        report = json.loads(request.read())
        assert report["stats"]["skipped_dkim_failed"] == 1
        assert report["errors"] == ["dkim_dns_error"]
        return httpx.Response(200, json={"recorded": True})

    with caplog.at_level(logging.WARNING, logger="chavanni_imap_cas"):
        result = run_once(
            _cfg(),
            imap_factory=lambda *a, **kw: FakeImapClient({"1": _GMAIL_TWO_DKIM_PASSES + signed}),
            dnsfunc=lookup,
            transport=httpx.MockTransport(handler),
        )

    assert result.attachments_found == 1
    assert result.submitted == 0
    assert result.skipped_dkim_failed == 1
    assert result.errors == ("dkim_dns_error",)
    assert caplog.messages == [
        "DKIM skipped messages by reason: dkim_dns_error=1, dkim_domain_unaligned=1"
    ]
