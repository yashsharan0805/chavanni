"""Loading, storing, enabling/disabling, and matching broker recipes (issue #211)."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Sequence
from datetime import UTC, datetime
from functools import lru_cache
from importlib import resources

from chavanni.core.db.connect import write_tx
from chavanni.core.ingest.models import IngestionError
from chavanni.core.ingest.recipes.schema import (
    BrokerRecipe,
    RecipeValidationError,
    parse_recipe_toml,
    recipe_signature,
)
from chavanni.core.settings import (
    DISABLED_BROKER_RECIPES_KEY,
    get_app_settings,
    set_app_settings,
)


class RecipeNotFoundError(IngestionError):
    """Raised when a requested recipe ID does not exist."""


class RecipeAlreadyExistsError(RecipeValidationError):
    """Raised when uploading a user recipe whose ID already exists as a user recipe."""


class RecipeBundledCollisionError(RecipeValidationError):
    """Raised when a user recipe attempts to shadow a bundled recipe ID."""


@lru_cache(maxsize=1)
def load_bundled_recipes() -> tuple[BrokerRecipe, ...]:
    """Load and validate all bundled .toml recipes from package resources."""
    pkg = resources.files("chavanni.core.ingest.recipes.bundled")
    entries = sorted(
        (entry for entry in pkg.iterdir() if entry.is_file() and entry.name.endswith(".toml")),
        key=lambda e: e.name,
    )
    loaded: list[BrokerRecipe] = []
    seen_ids: set[str] = set()
    for entry in entries:
        raw = entry.read_bytes()
        recipe = parse_recipe_toml(raw, source="bundled")
        if recipe.id in seen_ids:
            raise RecipeValidationError(f"Duplicate bundled recipe id '{recipe.id}'.")
        seen_ids.add(recipe.id)
        loaded.append(recipe)
    return tuple(loaded)


def bundled_recipe_ids() -> frozenset[str]:
    return frozenset(r.id for r in load_bundled_recipes())


def get_disabled_recipe_ids(conn: sqlite3.Connection) -> set[str]:
    settings = get_app_settings(conn)
    raw = settings.get(DISABLED_BROKER_RECIPES_KEY, "[]")
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return set()
    if not isinstance(parsed, list):
        return set()
    return {str(x) for x in parsed if isinstance(x, str)}


def list_user_recipes(conn: sqlite3.Connection) -> list[BrokerRecipe]:
    bundled_ids = bundled_recipe_ids()
    try:
        rows = conn.execute(
            "SELECT id, toml_text, created_at FROM broker_recipes ORDER BY id ASC"
        ).fetchall()
    except sqlite3.Error:
        return []
    out: list[BrokerRecipe] = []
    for row in rows:
        rid = str(row["id"])
        if rid in bundled_ids:
            continue
        try:
            recipe = parse_recipe_toml(
                str(row["toml_text"]),
                source="user",
                created_at=str(row["created_at"]),
            )
        except RecipeValidationError:
            continue
        if recipe.id != rid:
            continue
        out.append(recipe)
    return out


def list_all_recipes(conn: sqlite3.Connection) -> list[tuple[BrokerRecipe, bool]]:
    """Return all bundled and user recipes with their enabled state."""
    disabled = get_disabled_recipe_ids(conn)
    combined = [*load_bundled_recipes(), *list_user_recipes(conn)]
    combined.sort(
        key=lambda r: (
            0 if r.source == "bundled" else 1,
            r.broker.casefold(),
            r.name.casefold(),
            r.id,
        )
    )
    return [(r, r.id not in disabled) for r in combined]


def get_recipe(conn: sqlite3.Connection, recipe_id: str) -> tuple[BrokerRecipe, bool] | None:
    disabled = get_disabled_recipe_ids(conn)
    for r in load_bundled_recipes():
        if r.id == recipe_id:
            return r, r.id not in disabled
    for r in list_user_recipes(conn):
        if r.id == recipe_id:
            return r, r.id not in disabled
    return None


def enabled_recipes(conn: sqlite3.Connection) -> list[BrokerRecipe]:
    return [r for r, enabled in list_all_recipes(conn) if enabled]


def matching_enabled_recipes(
    conn: sqlite3.Connection,
    file_kind: str,
    raw_columns: Sequence[str],
) -> list[BrokerRecipe]:
    sig = recipe_signature(file_kind, raw_columns)
    return [r for r in enabled_recipes(conn) if r.signature == sig]


def install_user_recipe(
    conn: sqlite3.Connection,
    toml_bytes: bytes,
) -> tuple[BrokerRecipe, bool]:
    """Validate and store a user-uploaded .toml recipe (always status='unverified')."""
    now = datetime.now(UTC).isoformat()
    recipe = parse_recipe_toml(toml_bytes, source="user", created_at=now)
    if recipe.id in bundled_recipe_ids():
        raise RecipeBundledCollisionError(
            f"Recipe id '{recipe.id}' belongs to a bundled recipe and cannot be overwritten."
        )
    clean_text = toml_bytes.decode("utf-8-sig")
    with write_tx(conn):
        existing = conn.execute(
            "SELECT 1 FROM broker_recipes WHERE id = ?", (recipe.id,)
        ).fetchone()
        if existing is not None:
            raise RecipeAlreadyExistsError(
                f"A user recipe with id '{recipe.id}' is already installed. Remove it first to replace it."
            )
        conn.execute(
            "INSERT INTO broker_recipes (id, toml_text, created_at) VALUES (?, ?, ?)",
            (recipe.id, clean_text, now),
        )
    disabled = get_disabled_recipe_ids(conn)
    return recipe, recipe.id not in disabled


def set_recipe_enabled(
    conn: sqlite3.Connection,
    recipe_id: str,
    enabled: bool,
) -> tuple[BrokerRecipe, bool]:
    found = get_recipe(conn, recipe_id)
    if found is None:
        raise RecipeNotFoundError(f"Broker recipe '{recipe_id}' not found.")
    recipe, _ = found
    disabled = get_disabled_recipe_ids(conn)
    if enabled:
        disabled.discard(recipe.id)
    else:
        disabled.add(recipe.id)
    set_app_settings(conn, {DISABLED_BROKER_RECIPES_KEY: json.dumps(sorted(disabled))})
    return recipe, enabled


def delete_user_recipe(conn: sqlite3.Connection, recipe_id: str) -> None:
    if recipe_id in bundled_recipe_ids():
        raise RecipeValidationError(
            "Bundled broker recipes cannot be removed; disable the recipe instead."
        )
    with write_tx(conn):
        cur = conn.execute("DELETE FROM broker_recipes WHERE id = ?", (recipe_id,))
        if (cur.rowcount or 0) == 0:
            raise RecipeNotFoundError(f"Broker recipe '{recipe_id}' not found.")
        disabled = get_disabled_recipe_ids(conn)
        if recipe_id in disabled:
            disabled.discard(recipe_id)
            set_app_settings(conn, {DISABLED_BROKER_RECIPES_KEY: json.dumps(sorted(disabled))})
