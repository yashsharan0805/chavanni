"""What Inbox → To review shows before a proposal is approved, against what approving it does."""

from __future__ import annotations

from collections.abc import Iterator
from decimal import Decimal as D
from pathlib import Path
from typing import Any

import pytest
from tests.support.corporate_action_world import PAN_A, World

from chavanni.core.ledger.corporate_actions import CorporateActionError
from chavanni.core.ledger.engine import compute_holdings, load_ledger, replay_lots
from chavanni.core.review_queue import (
    ReviewConflictError,
    approve_review_item,
    enqueue_change_set,
    enqueue_transaction_change_set,
    list_review_items,
    preview_review_item,
)
from chavanni.core.tax.gains import realized_gains

ALPHA, BETA = "INE000A01011", "INE000B01019"


@pytest.fixture
def world(tmp_path: Path) -> Iterator[World]:
    w = World(tmp_path)
    yield w
    w.conn.close()


def _propose(world: World, *ops: dict[str, Any], producer: str = "mcp_token:1") -> int:
    enqueue_change_set(world.conn, operations=list(ops), producer=producer, producer_label=producer)
    return int(list_review_items(world.conn, state="pending")["items"][0]["id"])


def _preview(world: World, item_id: int, **choices: Any) -> dict[str, Any]:
    return preview_review_item(world.conn, world.cfg, item_id, owner_choices=choices or None)


def _approve(world: World, preview: dict[str, Any]) -> dict[str, Any]:
    return approve_review_item(
        world.conn,
        world.cfg,
        preview["item_id"],
        preview_revision=preview["preview_revision"],
        owner_choices=preview["owner_choices"],
    )


def _holdings_cost(world: World, inst: int) -> D | None:
    ledger = load_ledger(world.conn)
    return next(h.cost_basis for h in compute_holdings(ledger) if h.instrument_id == inst)


def _gain(world: World, fy: str) -> D:
    ledger = load_ledger(world.conn)
    rep = realized_gains(ledger, fy, PAN_A, replay_lots(ledger))
    return rep.stcg_111a_gain + rep.ltcg_112a_gain


@pytest.mark.parametrize("change", [{"price": "2000", "fees": "5000"}, {"cost_known": False}])
def test_cost_is_the_one_holdings_shows(world: World, change: dict[str, Any]) -> None:
    inst = world.instrument(isin=ALPHA)
    buy = world.event(world.acc_a, inst, "BUY", "2025-05-05", "10", "20000", "100")
    expected = {
        "event_type": "BUY",
        "trade_date": "2025-05-05",
        "quantity": "10",
        "price": "0",
        "amount": "20000",
        "fees": "100",
    }
    enqueue_transaction_change_set(
        world.conn,
        changes=[{"op": "transaction_edit", "event_id": buy, "expected": expected, "changes": change}],
        producer="mcp_token:1",
        producer_label="Agent",
    )
    item_id = int(list_review_items(world.conn, state="pending")["items"][0]["id"])
    preview = _preview(world, item_id)
    overall = preview["change_set_preview"]["overall_impact"]
    before = _holdings_cost(world, inst)
    _approve(world, preview)
    after = _holdings_cost(world, inst)

    assert overall["holdings_affected"] == 1
    assert D(overall["before_cost"]) == before == D("20100")
    assert (overall["after_cost"] and D(overall["after_cost"])) == after
    assert after == (D("25000") if "fees" in change else None)


def test_a_fee_change_shows_when_another_lot_has_no_known_cost(world: World) -> None:
    inst = world.instrument(isin=ALPHA)
    buy = world.event(world.acc_a, inst, "BUY", "2025-05-05", "10", "20000", "100")
    world.buy(world.acc_a, inst, "2025-05-06", "5", "0")  # nobody gave its price
    expected = {
        "event_type": "BUY",
        "trade_date": "2025-05-05",
        "quantity": "10",
        "price": "0",
        "amount": "20000",
        "fees": "100",
    }
    changes = {"price": "2000", "fees": "500"}
    edit = {"op": "transaction_edit", "event_id": buy, "expected": expected, "changes": changes}
    enqueue_transaction_change_set(
        world.conn, changes=[edit], producer="mcp_token:1", producer_label="Agent"
    )
    item_id = int(list_review_items(world.conn, state="pending")["items"][0]["id"])
    overall = _preview(world, item_id)["change_set_preview"]["overall_impact"]
    assert _holdings_cost(world, inst) is None
    assert overall["holdings_affected"] == 1
    assert overall["before_cost"] is overall["after_cost"] is None


def test_a_split_shows_the_gain_it_changes(world: World) -> None:
    inst = world.instrument(isin=ALPHA)
    world.buy(world.acc_a, inst, "2025-05-05", "10", "20000")
    world.sell(world.acc_a, inst, "2025-09-01", "10", "5000")
    split = {"action_kind": "SPLIT", "isin": ALPHA, "ex_date": "2025-07-01", "ratio_num": "5"}
    preview = _preview(world, _propose(world, split))
    [gains] = preview["change_set_preview"]["gains_impacts"]
    assert D(gains["before_realized_gain"]) == _gain(world, "2025-26") == D("-15000")
    _approve(world, preview)
    # 10 of the 50 units after the split cost 4,000.
    assert D(gains["after_realized_gain"]) == _gain(world, "2025-26") == D("1000")


def test_a_merger_that_leaves_a_sale_unmatched_needs_consent(world: World) -> None:
    alpha = world.instrument(isin=ALPHA)
    beta = world.instrument(name="Beta Ltd", isin=BETA)
    world.buy(world.acc_a, alpha, "2025-05-05", "40", "4000")
    world.sell(world.acc_a, alpha, "2025-09-01", "40", "8000")
    # This sale has no purchase before or after the merger, so it isn't a new problem.
    world.sell(world.acc_a, beta, "2025-05-06", "3", "300")
    merger = {
        "action_kind": "MERGER",
        "isin": ALPHA,
        "new_isin": BETA,
        "ex_date": "2025-07-01",
        "ratio_den": "4",
    }
    preview = _preview(world, _propose(world, merger))
    change = preview["change_set_preview"]
    [shortfall] = change["shortfalls"]
    assert (shortfall["instrument_id"], shortfall["trade_date"]) == (alpha, "2025-09-01")
    assert D(shortfall["units_short"]) == 40
    assert change["requires_shortfall_confirmation"] and not change["can_apply"]
    with pytest.raises(ReviewConflictError) as refused:
        _approve(world, preview)
    assert refused.value.code == "shortfall_required"

    confirmed = _preview(world, preview["item_id"], confirm_shortfall=True)
    assert confirmed["change_set_preview"]["can_apply"]
    assert _approve(world, confirmed)["state"] == "applied"


def test_an_isin_change_moves_an_unmatched_sale_without_asking(world: World) -> None:
    inst = world.instrument(isin=ALPHA)
    world.buy(world.acc_a, inst, "2025-05-05", "10", "1000")
    world.sell(world.acc_a, inst, "2025-06-02", "12", "1500")
    change = {"action_kind": "ISIN_CHANGE", "isin": ALPHA, "new_isin": "INE000A01029", "ex_date": "2025-07-01"}
    preview = _preview(world, _propose(world, change))
    assert preview["change_set_preview"]["shortfalls"] == []
    assert _approve(world, preview)["state"] == "applied"


def test_an_id_and_isin_of_two_shares_cannot_be_approved(world: World) -> None:
    """The title names the ISIN, but the id decides which units change."""
    world.buy(world.acc_a, world.instrument(isin=ALPHA), "2025-05-05", "10", "1000")
    beta = world.instrument(name="Beta Ltd", isin=BETA)
    world.buy(world.acc_a, beta, "2025-05-05", "10", "1000")
    split = {
        "action_kind": "SPLIT",
        "isin": ALPHA,
        "instrument_id": beta,
        "ex_date": "2025-07-01",
        "ratio_num": "2",
    }
    change = _preview(world, _propose(world, split))["change_set_preview"]
    assert not change["can_apply"]
    assert ALPHA in change["blocking_errors"][0] and "Beta Ltd" in change["blocking_errors"][0]


def test_an_unknown_isin_cannot_be_approved_for_a_share_without_one(world: World) -> None:
    inst = world.instrument(isin=None)
    world.buy(world.acc_a, inst, "2025-05-05", "10", "1000")
    split = {"action_kind": "SPLIT", "instrument_id": inst, "ex_date": "2025-07-01", "ratio_num": "5"}
    preview = _preview(world, _propose(world, {**split, "isin": ALPHA}))
    change = preview["change_set_preview"]
    assert not change["can_apply"] and ALPHA in change["blocking_errors"][0]
    with pytest.raises(CorporateActionError):
        _approve(world, preview)


def test_the_title_names_the_only_alternative(world: World) -> None:
    world.buy(world.acc_a, world.instrument(isin=ALPHA), "2025-05-05", "10", "1000")
    split = {"action_kind": "SPLIT", "isin": ALPHA, "ex_date": "2025-07-01"}
    enqueue_change_set(
        world.conn,
        operations=[{**split, "ratio_num": "5"}],
        choices=[{"label": "Two for one", "operations": [{**split, "ratio_num": "2"}]}],
        producer="mcp_token:1",
        producer_label="Agent",
    )
    item_id = int(list_review_items(world.conn, state="pending")["items"][0]["id"])
    approved = _approve(world, _preview(world, item_id))
    assert "2:1" in approved["title"] and "5:1" not in approved["title"]


def test_the_title_names_the_option_that_was_approved(world: World) -> None:
    world.buy(world.acc_a, world.instrument(isin=ALPHA), "2025-05-05", "10", "1000")
    split = {"action_kind": "SPLIT", "isin": ALPHA, "ex_date": "2025-07-01"}
    _propose(world, {**split, "ratio_num": "5"})
    item_id = _propose(world, {**split, "ratio_num": "2"}, producer="mcp_token:2")
    approved = _approve(world, _preview(world, item_id, selected_option_id="option-2"))
    assert "2:1" in approved["title"] and "5:1" not in approved["title"]
