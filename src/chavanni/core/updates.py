"""Optional GitHub release update check with 24-hour local cache."""

from __future__ import annotations

import contextlib
import json
import os
import re
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from chavanni import __version__
from chavanni.core.clock import now_utc
from chavanni.core.config import Config
from chavanni.core.data_mode import read_active_mode
from chavanni.core.permissions import PRIVATE_FILE_MODE, ensure_private_dir

GITHUB_REPO = "shantanugoel/chavanni"
LATEST_RELEASE_API_URL = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
UPDATE_CACHE_FILENAME = "update-check.json"
UPDATE_CACHE_TTL_SECONDS = 24 * 3600

_SEMVER_RE = re.compile(r"\Av?([0-9]+)\.([0-9]+)\.([0-9]+)\Z")


def parse_semver(tag: str) -> tuple[int, int, int] | None:
    """Strictly parse `vMAJOR.MINOR.PATCH` or `MAJOR.MINOR.PATCH` (ASCII digits only)."""
    if not isinstance(tag, str):
        return None
    match = _SEMVER_RE.fullmatch(tag.strip())
    if match is None:
        return None
    return (int(match.group(1)), int(match.group(2)), int(match.group(3)))


def release_url_for_tag(tag: str) -> str | None:
    """Build a trusted GitHub release URL from a validated semver tag."""
    parsed = parse_semver(tag)
    if parsed is None:
        return None
    maj, min_, pat = parsed
    return f"https://github.com/{GITHUB_REPO}/releases/tag/v{maj}.{min_}.{pat}"


def _is_disabled() -> bool:
    return os.environ.get("CHAVANNI_NO_UPDATE_CHECK", "").strip().lower() in (
        "1",
        "true",
        "yes",
    )


def _read_cache(cache_path: Path) -> dict[str, Any] | None:
    if not cache_path.is_file():
        return None
    try:
        raw = json.loads(cache_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(raw, dict):
        return None
    return raw


def _write_cache_atomic(cache_path: Path, payload: dict[str, Any]) -> None:
    ensure_private_dir(cache_path.parent)
    fd, tmp_name = tempfile.mkstemp(
        dir=cache_path.parent,
        prefix=f".{cache_path.name}.",
        suffix=".tmp",
    )
    tmp_path = Path(tmp_name)
    encoded = (json.dumps(payload, separators=(",", ":"), sort_keys=True) + "\n").encode("utf-8")
    try:
        try:
            os.fchmod(fd, PRIVATE_FILE_MODE)
            view = memoryview(encoded)
            written = 0
            while written < len(encoded):
                written += os.write(fd, view[written:])
            os.fsync(fd)
        finally:
            os.close(fd)
        tmp_path.replace(cache_path)
    except BaseException:
        with contextlib.suppress(OSError):
            tmp_path.unlink(missing_ok=True)
        raise


def _result_from_cached(
    cached: dict[str, Any],
    *,
    current_version: str,
    error: str | None = None,
) -> dict[str, Any] | None:
    latest_raw = cached.get("latest_version")
    checked_at = cached.get("checked_at")
    if not isinstance(latest_raw, str) or not isinstance(checked_at, str):
        return None
    latest_tuple = parse_semver(latest_raw)
    if latest_tuple is None:
        return None
    latest_version = f"{latest_tuple[0]}.{latest_tuple[1]}.{latest_tuple[2]}"
    current_tuple = parse_semver(current_version)
    update_available = bool(current_tuple is not None and latest_tuple > current_tuple)
    return {
        "current_version": current_version,
        "latest_version": latest_version,
        "update_available": update_available,
        "release_url": release_url_for_tag(latest_version),
        "checked_at": checked_at,
        "disabled": False,
        "error": error,
    }


def _cache_age_seconds(checked_at: object, now: datetime) -> float | None:
    if not isinstance(checked_at, str):
        return None
    try:
        dt = datetime.fromisoformat(checked_at.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return (now - dt.astimezone(UTC)).total_seconds()


def check_for_update(
    cfg: Config,
    *,
    force: bool = False,
    timeout: float = 8.0,
    current_version: str = __version__,
) -> dict[str, Any]:
    """Check GitHub Releases for a newer Chavanni version, caching results for 24 hours."""
    if read_active_mode(cfg) == "sample":
        return {
            "current_version": current_version,
            "latest_version": None,
            "update_available": False,
            "release_url": None,
            "checked_at": None,
            "disabled": True,
            "error": "Update checks are disabled while Sample data mode is active.",
        }
    if _is_disabled():
        return {
            "current_version": current_version,
            "latest_version": None,
            "update_available": False,
            "release_url": None,
            "checked_at": None,
            "disabled": True,
            "error": None,
        }

    now = now_utc()
    cache_path = cfg.locks_dir / UPDATE_CACHE_FILENAME
    cached = _read_cache(cache_path)

    if not force and cached is not None:
        age = _cache_age_seconds(cached.get("checked_at"), now)
        if (
            age is not None
            and 0 <= age <= UPDATE_CACHE_TTL_SECONDS
            and cached.get("cached_for_version") == current_version
        ):
            rebuilt = _result_from_cached(cached, current_version=current_version)
            if rebuilt is not None:
                return rebuilt

    checked_at = now.isoformat()
    try:
        resp = httpx.get(
            LATEST_RELEASE_API_URL,
            headers={
                "Accept": "application/vnd.github+json",
                "User-Agent": f"Chavanni/{current_version}",
            },
            timeout=timeout,
            follow_redirects=False,
        )
        resp.raise_for_status()
        payload = resp.json()
        if not isinstance(payload, dict):
            raise ValueError("Unexpected release payload shape")
        tag_name = payload.get("tag_name")
        if not isinstance(tag_name, str):
            raise ValueError("Missing tag_name in release payload")
        latest_tuple = parse_semver(tag_name)
        if latest_tuple is None:
            raise ValueError(f"Unsupported release tag format: {tag_name!r}")
        latest_version = f"{latest_tuple[0]}.{latest_tuple[1]}.{latest_tuple[2]}"
        current_tuple = parse_semver(current_version)
        update_available = bool(current_tuple is not None and latest_tuple > current_tuple)
        release_url = release_url_for_tag(latest_version)
        result: dict[str, Any] = {
            "current_version": current_version,
            "latest_version": latest_version,
            "update_available": update_available,
            "release_url": release_url,
            "checked_at": checked_at,
            "disabled": False,
            "error": None,
        }
        cache_entry = {**result, "cached_for_version": current_version}
        with contextlib.suppress(OSError):
            _write_cache_atomic(cache_path, cache_entry)
        return result
    except Exception as exc:  # noqa: BLE001 - update checks must never fail app startup
        if not force and cached is not None:
            stale = _result_from_cached(cached, current_version=current_version, error=str(exc))
            if stale is not None:
                return stale
        return {
            "current_version": current_version,
            "latest_version": None,
            "update_available": False,
            "release_url": None,
            "checked_at": checked_at,
            "disabled": False,
            "error": str(exc),
        }
