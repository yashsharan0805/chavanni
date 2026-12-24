"""Single-cycle and polling runner for chavanni-imap-cas."""

from __future__ import annotations

import logging
import time
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import httpx

from chavanni_imap_cas.config import ImapCasConfig
from chavanni_imap_cas.dkim_verify import (
    AMBIGUOUS_MESSAGE_REASONS,
    DnsLookupFn,
    verify_message_dkim,
)
from chavanni_imap_cas.imap_client import ImapFetchError, fetch_matching_messages
from chavanni_imap_cas.submitter import ChavanniSubmitter, SubmitError

log = logging.getLogger("chavanni_imap_cas")


@dataclass(frozen=True, slots=True)
class CycleSummary:
    messages_checked: int
    attachments_found: int
    submitted: int
    deduplicated: int
    skipped_dkim_failed: int
    skipped_too_large: int
    errors: tuple[str, ...]


def run_once(
    config: ImapCasConfig,
    *,
    imap_factory: Callable[..., Any] | None = None,
    dnsfunc: DnsLookupFn | None = None,
    transport: httpx.BaseTransport | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    now: datetime | None = None,
) -> CycleSummary:
    """Execute one IMAP scan + DKIM verification + Chavanni submission + run summary cycle."""
    coverage = (
        f"{config.imap_folder} · last {config.lookback_days}d · "
        f"{len(config.allowed_senders)} sender rule(s)"
    )
    errors: list[str] = []
    messages_checked = 0
    attachments_found = 0
    submitted = 0
    submitted_for_review = 0
    deduplicated = 0
    skipped_dkim_failed = 0
    dkim_skip_reasons: Counter[str] = Counter()
    skipped_too_large = 0

    with ChavanniSubmitter(config, transport=transport, sleep_fn=sleep_fn) as submitter:
        try:
            scan = fetch_matching_messages(config, imap_factory=imap_factory, now=now)
            messages_checked = scan.messages_checked
            skipped_too_large = scan.skipped_too_large + scan.skipped_attachments_too_large
            if scan.skipped_too_large:
                errors.append("message_too_large")
            if scan.skipped_attachments_too_large:
                errors.append("attachment_too_large")

            for msg in scan.messages:
                attachments_found += len(msg.attachments)
                dkim_res = verify_message_dkim(
                    msg.raw_bytes,
                    allowed_senders=config.allowed_senders,
                    dnsfunc=dnsfunc,
                )
                reasons = dkim_res.signature_failures or (dkim_res.reason,)
                if "dkim_dns_error" in reasons and "dkim_dns_error" not in errors:
                    errors.append("dkim_dns_error")
                if dkim_res.reason in AMBIGUOUS_MESSAGE_REASONS or not (
                    dkim_res.passed or dkim_res.review_only or config.submit_on_dkim_failure
                ):
                    skipped_dkim_failed += len(msg.attachments)
                    dkim_skip_reasons.update(reasons)
                    continue

                for att in msg.attachments:
                    media_type = att.media_type
                    if dkim_res.review_only and not config.submit_on_dkim_failure:
                        if not (
                            att.filename.lower().endswith(".pdf")
                            and att.content.lstrip().startswith(b"%PDF-")
                        ):
                            skipped_dkim_failed += 1
                            dkim_skip_reasons["review_only_requires_pdf"] += 1
                            continue
                        media_type = "application/pdf"
                    try:
                        receipt = submitter.submit_attachment(
                            filename=att.filename,
                            media_type=media_type,
                            content=att.content,
                            email_dkim_passed=dkim_res.passed,
                            email_from_domain=dkim_res.from_domain,
                            email_sender_domain=dkim_res.signing_domain,
                        )
                        if receipt.deduplicated:
                            deduplicated += 1
                        else:
                            submitted += 1
                            submitted_for_review += int(dkim_res.review_only)
                    except SubmitError as exc:
                        if exc.code not in errors:
                            errors.append(exc.code)
                        if exc.code == "submit_auth_failed":
                            raise
        except ImapFetchError as exc:
            if exc.code not in errors:
                errors.append(exc.code)
        except SubmitError as exc:
            if exc.code not in errors:
                errors.append(exc.code)

        if submitted_for_review:
            log.info(
                "Queued %d attachment(s) for manual review because MIME headers were not fully signed.",
                submitted_for_review,
            )

        if dkim_skip_reasons:
            log.warning(
                "DKIM skipped messages by reason: %s",
                ", ".join(f"{reason}={count}" for reason, count in sorted(dkim_skip_reasons.items())),
            )

        stats = {
            "messages_checked": messages_checked,
            "attachments_found": attachments_found,
            "submitted": submitted,
            "deduplicated": deduplicated,
            "skipped_dkim_failed": skipped_dkim_failed,
            "skipped_too_large": skipped_too_large,
        }
        try:
            submitter.report_app_run(coverage=coverage, stats=stats, errors=errors)
        except SubmitError:
            log.warning("Could not report run summary to Chavanni.")

    return CycleSummary(
        messages_checked=messages_checked,
        attachments_found=attachments_found,
        submitted=submitted,
        deduplicated=deduplicated,
        skipped_dkim_failed=skipped_dkim_failed,
        skipped_too_large=skipped_too_large,
        errors=tuple(errors),
    )


def run_watch(
    config: ImapCasConfig,
    *,
    poll_seconds: int,
    max_cycles: int | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> None:
    """Run `run_once` in a loop every `poll_seconds`."""
    cycle = 0
    while max_cycles is None or cycle < max_cycles:
        run_once(config, sleep_fn=sleep_fn)
        cycle += 1
        if max_cycles is not None and cycle >= max_cycles:
            break
        sleep_fn(float(poll_seconds))
