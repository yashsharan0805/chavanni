"""Strict JSON parser for `statement-v1` payloads (issue #212)."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from chavanni.core.ingest.models import ParsedStatement
from chavanni.core.ingest.parsers.interface import Detection, Parser
from chavanni.core.ingest.statement_schema import (
    ALLOWED_TOP_LEVEL_KEYS,
    STATEMENT_V1_FORMAT,
    STATEMENT_V1_PARSER_VERSION,
    STATEMENT_V1_SOURCE,
    StatementValidationError,
    build_parsed_statement,
)

NAME = STATEMENT_V1_SOURCE
PARSER_VERSION = STATEMENT_V1_PARSER_VERSION


def _reject_json_constant(token: str) -> Any:
    raise StatementValidationError(
        f"Invalid JSON number constant '{token}'. Use finite decimal strings instead."
    )


def parse_standard_statement_dict(
    payload: Mapping[str, Any],
    *,
    transcribed_by_agent: bool | None = None,
) -> ParsedStatement:
    """Validate and parse a decoded `statement-v1` JSON object."""
    if not isinstance(payload, Mapping):
        raise StatementValidationError("Statement payload must be a JSON object.")

    unknown_top = sorted(set(payload.keys()) - ALLOWED_TOP_LEVEL_KEYS)
    if unknown_top:
        raise StatementValidationError(
            f"Unknown top-level field(s): {', '.join(unknown_top)}.",
            path=unknown_top[0],
        )

    fmt = payload.get("format")
    if fmt != STATEMENT_V1_FORMAT:
        raise StatementValidationError(
            f"Unsupported statement format {fmt!r}; expected '{STATEMENT_V1_FORMAT}'.",
            path="format",
        )

    events_raw = payload.get("events")
    if not isinstance(events_raw, list):
        raise StatementValidationError("events must be a JSON array.", path="events")

    snapshots_raw = payload.get("snapshots", [])
    if snapshots_raw is None:
        snapshots_raw = []
    if not isinstance(snapshots_raw, list):
        raise StatementValidationError("snapshots must be a JSON array.", path="snapshots")

    if "transcribed_by_agent" in payload and not isinstance(payload["transcribed_by_agent"], bool):
        raise StatementValidationError(
            "transcribed_by_agent must be a boolean.",
            path="transcribed_by_agent",
        )
    if "title" in payload and payload["title"] is not None and not isinstance(payload["title"], str):
        raise StatementValidationError("title must be a string.", path="title")
    if "notes" in payload and payload["notes"] is not None and not isinstance(payload["notes"], str):
        raise StatementValidationError("notes must be a string.", path="notes")

    is_agent = (
        bool(transcribed_by_agent)
        if transcribed_by_agent is not None
        else bool(payload.get("transcribed_by_agent", False))
    )

    return build_parsed_statement(
        events_raw,
        source_kind=STATEMENT_V1_SOURCE,
        parser_version=STATEMENT_V1_PARSER_VERSION,
        strict_decimal_strings=True,
        snapshots_raw=snapshots_raw,
        transcribed_by_agent=is_agent,
        reject_unknown_keys=True,
        empty_warning="Statement contained no transaction rows or snapshots.",
        description_prefix="Statement",
    )


def parse_standard_statement(
    data: bytes,
    *,
    transcribed_by_agent: bool | None = None,
) -> ParsedStatement:
    """Parse UTF-8 JSON bytes containing a `statement-v1` payload."""
    try:
        text = data.decode("utf-8-sig", errors="strict")
    except UnicodeDecodeError as exc:
        raise StatementValidationError("Statement JSON is not valid UTF-8 text.") from exc
    try:
        decoded = json.loads(text, parse_constant=_reject_json_constant)
    except StatementValidationError:
        raise
    except json.JSONDecodeError as exc:
        raise StatementValidationError(f"Statement is not valid JSON: {exc.msg}.") from exc
    return parse_standard_statement_dict(decoded, transcribed_by_agent=transcribed_by_agent)


def detect(data: bytes, filename: str, source_kind: str | None = None) -> Detection | None:
    if source_kind is not None:
        if source_kind == NAME:
            return Detection(NAME, f"source_kind is '{source_kind}'", 1.0)
        return None
    head = data[:4096].lstrip()
    if head.startswith(b"{") and b'"statement-v1"' in head:
        return Detection(NAME, "JSON statement-v1 format header", 0.95)
    if filename.lower().endswith(".json") and head.startswith(b"{"):
        try:
            decoded = json.loads(data.decode("utf-8-sig", errors="strict"))
        except Exception:  # noqa: BLE001
            return None
        if isinstance(decoded, dict) and decoded.get("format") == STATEMENT_V1_FORMAT:
            return Detection(NAME, "JSON statement-v1 format", 0.95)
    return None


def parse(
    data: bytes,
    filename: str | None = None,
    password: str | None = None,
    source_kind: str | None = None,
) -> ParsedStatement:
    return parse_standard_statement(data)


PARSER = Parser(NAME, detect, parse)
