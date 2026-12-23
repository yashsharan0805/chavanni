"""CI validation for all bundled broker recipes and zero-collision guarantees (issue #211)."""

from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path

import pytest

from chavanni.core.config import Config
from chavanni.core.db.connect import connect_rw
from chavanni.core.db.migrate import migrate
from chavanni.core.ingest.file_guidance import UnknownFileError
from chavanni.core.ingest.pipeline.preview import preview_import
from chavanni.core.ingest.recipes import load_bundled_recipes

FIXTURES_DIR = Path(__file__).resolve().parents[1] / "fixtures"
RECIPES_FIXTURES_DIR = FIXTURES_DIR / "recipes"

# Same Groww fixture used by test_import_guidance.py — must NOT collide with bundled recipes.
GUIDANCE_GROWW_CSV = (
    b"Order Date,Order ID,Stock Name,Order Type,Quantity,Price,Exchange\n"
    b"2026-01-05,GRW-ONE,Made Up Motors Ltd,BUY,10,250.00,NSE\n"
)


def _setup_db(tmp_path: Path):
    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "cfg")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    return connect_rw(cfg.db_path)


def test_all_bundled_recipes_valid_and_unique_signatures() -> None:
    recipes = load_bundled_recipes()
    assert len(recipes) >= 3
    sigs: dict[str, str] = {}
    for recipe in recipes:
        assert recipe.source == "bundled"
        assert recipe.status in ("community", "confirmed")
        assert recipe.signature not in sigs, (
            f"Bundled recipe '{recipe.id}' collides with '{sigs[recipe.signature]}'"
        )
        sigs[recipe.signature] = recipe.id


@pytest.mark.parametrize("recipe", load_bundled_recipes(), ids=lambda r: r.id)
def test_bundled_recipe_dispatches_via_preview_import_and_matches_expected(
    tmp_path: Path, recipe
) -> None:
    conn = _setup_db(tmp_path)
    try:
        fixture_dir = RECIPES_FIXTURES_DIR / recipe.id
        ext = "xlsx" if recipe.file_kind == "xlsx" else "csv"
        sample_path = fixture_dir / f"sample.{ext}"
        expected_path = fixture_dir / "expected.json"
        assert sample_path.is_file(), f"Missing companion sample {sample_path}"
        assert expected_path.is_file(), f"Missing companion expected.json {expected_path}"

        expected = json.loads(expected_path.read_text(encoding="utf-8"))
        assert expected["recipe_id"] == recipe.id

        preview = preview_import(conn, sample_path.read_bytes(), sample_path.name)
        assert preview.recipe is not None
        assert preview.recipe.id == recipe.id
        assert preview.recipe.status == recipe.status
        assert preview.recipe.source == "bundled"
        assert preview.used_saved_mapping is False

        actual_rows = [
            {
                "event_type": d.event_type,
                "isin": d.isin,
                "trade_date": d.trade_date.isoformat(),
                "quantity": str(d.quantity.normalize()),
                "amount": format(d.amount.quantize(Decimal("0.01")), "f"),
            }
            for d in preview.diff_events
        ]
        expected_rows = [
            {
                "event_type": e["event_type"],
                "isin": e["isin"],
                "trade_date": e["trade_date"],
                "quantity": str(Decimal(e["quantity"]).normalize()),
                "amount": format(Decimal(e["amount"]).quantize(Decimal("0.01")), "f"),
            }
            for e in expected["events"]
        ]
        assert actual_rows == expected_rows
    finally:
        conn.close()


def test_existing_builtin_fixtures_and_guidance_groww_unaffected(tmp_path: Path) -> None:
    conn = _setup_db(tmp_path)
    try:
        # Built-in CSV/XLSX fixtures must continue to use their built-in parser, never a recipe.
        for path in sorted(FIXTURES_DIR.iterdir()):
            if not path.is_file() or path.suffix.lower() not in (".csv", ".xlsx"):
                continue
            raw = path.read_bytes()
            try:
                prev = preview_import(conn, raw, path.name)
            except Exception:
                continue
            assert prev.recipe is None, f"Built-in fixture {path.name} was intercepted by {prev.recipe}"

        # Guidance GROWW_CSV must still raise UnknownFileError (no collision with Groww recipe).
        with pytest.raises(UnknownFileError):
            preview_import(conn, GUIDANCE_GROWW_CSV, "groww_order_history.csv")
    finally:
        conn.close()
