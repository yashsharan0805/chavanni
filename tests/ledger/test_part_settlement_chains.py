"""Issue #200: part-settled units go after several bonuses and splits, and across a merger.

A broker purchase of 10 Jan is only partly in the demat on the 11 Jan statement. The next statement,
after the corporate actions, proves how many of those units were the broker's own.
All PANs, names and statements are made up. The totals of the first two tests are worked out by hand;
the random families work out theirs the way a company does: one rounding of the whole holding.
"""

from __future__ import annotations

import random
from datetime import date
from decimal import Decimal as D
from itertools import permutations
from pathlib import Path

import pytest

from chavanni.core.ledger.account_links import set_account_link
from chavanni.core.ledger.corporate_actions import create_action, parse_draft
from chavanni.core.ledger.engine import compute_reconcile, replay_checkpoints, replay_lots
from tests.ledger.test_demat_statement_balances import (
    _add_demat,
    _import,
    _ledger,
    _lot_units,
    _statement_spec,
    _total_units,
)
from tests.support.corporate_action_world import PAN_A, World
from tests.support.statement_import_helpers import chavanni_file

DEMAT = "1208160011111111"
OLD = ("INE000A01011", "OLD Ltd")
NEW = ("INE000B01019", "NEW Ltd")


def _family(path: Path, *, buy: int, statements, actions, order=None, sale=None, also_bought=None):
    """Import the purchase and the statements, then record the actions; `MERGER` leads to NEW Ltd.

    A statement after the merger lists NEW Ltd. Dates are (month, day) of 2025.
    """
    w = World(path)
    _add_demat(w, DEMAT)
    ids = {share: w.instrument("equity", share[1], share[0]) for share in (OLD, NEW)}
    merged_on = next((day for kind, day, *_ in actions if kind == "MERGER"), None)

    def share_on(day: tuple[int, int]) -> tuple[str, str]:
        return NEW if merged_on is not None and day >= (1, merged_on) else OLD

    trades = [("BUY", (1, 10), buy)] + ([("SELL", (1, sale[0]), sale[1])] if sale else [])
    if also_bought:
        trades.append(("BUY", (1, also_bought[0]), also_bought[1]))
    rows = []
    for side, day, units in trades:
        isin, name = share_on(day)
        rows.append(
            ("Broker", PAN_A, "equity", isin, "", name, side, f"2025-01-{day[1]}", units, 100, 100 * units, 0)
        )
    files = [(chavanni_file(rows), "broker.csv", None)]
    for (month, day), units in statements:
        isin, name = share_on((month, day))
        spec, model = _statement_spec(
            f"s{month}-{day}", f"{day:02d}-{month:02d}-2025", "11111111", isin, name, units
        )
        files.append((spec["raw"], spec["name"], model))
    for i in order or range(len(files)):
        _import(w, *files[i])
    accounts = {r[0]: int(r[1]) for r in w.conn.execute("SELECT external_id, id FROM accounts")}
    set_account_link(w.conn, accounts["Broker"], accounts[DEMAT])
    for kind, day, num, den, *allotted in actions:
        target = {"new_isin": NEW[0], "new_instrument_id": ids[NEW]} if kind == "MERGER" else {}
        merged = merged_on is not None and day > merged_on
        create_action(
            w.conn,
            parse_draft(
                instrument_id=ids[NEW if merged else OLD],
                action_kind=kind,
                ex_date=f"2025-01-{day}",
                ratio_num=str(num),
                ratio_den=str(den),
                allotment_date=allotted[0] if allotted else None,
                **target,
            ),
        )
    return w, *_ledger(w)


def _check(ledger, rep, *, total: int, buy: int | None = None, at_broker: int | None = None) -> None:
    assert _total_units(ledger, rep) == D(total)
    if at_broker is not None:
        assert _lot_units(ledger, rep, "Broker") == D(at_broker)
        # What is left in the demat is the holding from before: no part-settled unit stays.
        assert _lot_units(ledger, rep, DEMAT) == D(total - at_broker)
    if buy is not None:
        known = sum((lot.remaining_cost for lot in rep.open_lots if lot.cost_known), D("0"))
        assert abs(known - D(100 * buy)) < D("1e-9")
    assert all(row.status == "match" for row in compute_reconcile(ledger)), compute_reconcile(ledger)


@pytest.mark.parametrize("order", list(permutations(range(4))))
def test_rounded_bonus_then_two_more_in_any_import_order(tmp_path: Path, order):
    """4 old units and 2 bought: 6 earn 2 (2:5) = 8, 8 more (1:1) = 16, and 32 more (2:1) = 48.

    The broker's 2 earn nothing at first, then 2 = 4, and 8 more = 12.
    """
    w, ledger, rep = _family(
        tmp_path,
        buy=2,
        statements=[((1, 1), 4), ((1, 11), 6), ((1, 31), 48)],
        actions=[("BONUS", 16, 2, 5), ("BONUS", 23, 1, 1), ("BONUS", 25, 2, 1)],
        order=order,
    )
    _check(ledger, rep, buy=2, total=48, at_broker=12)
    assert all(lot.remaining_units == lot.remaining_units.to_integral_value() for lot in rep.open_lots)
    w.conn.close()


@pytest.mark.parametrize(
    ("old", "buy", "part", "actions", "total", "at_broker"),
    [
        # 15 earn 22 = 37, 55 = 92, 30 = 122. Broker: 8 + 12 = 20, + 30 = 50, + 16 = 66.
        (7, 8, 5, [("BONUS", 13, 3, 2), ("BONUS", 19, 3, 2), ("BONUS", 24, 1, 3)], 122, 66),
        # 17 earn 25 = 42, x3 = 126, x3 = 378. Broker: 12 + 18 = 30, x9 = 270.
        (5, 12, 3, [("BONUS", 27, 3, 2), ("BONUS", 28, 2, 1), ("BONUS", 29, 2, 1)], 378, 270),
        # 6 earn 2 = 8, x2 = 16, x3 = 48. Broker: 2 earn 0, x6 = 12.
        (4, 2, 2, [("BONUS", 16, 2, 5), ("BONUS", 23, 1, 1), ("BONUS", 25, 2, 1)], 48, 12),
        # 7 earn 3 = 10, x5 = 50, x3 = 150. Broker: 2 + 1 = 3, x15 = 45.
        (5, 2, 1, [("BONUS", 18, 1, 2), ("SPLIT", 20, 5, 1), ("BONUS", 21, 2, 1)], 150, 45),
        # A merger alone, one new share for two: 10 become 5, all the broker's.
        (0, 10, 6, [("MERGER", 20, 1, 2)], 5, 5),
        # 1:1 bonus first: 20 become 10.
        (0, 10, 6, [("BONUS", 15, 1, 1), ("MERGER", 20, 1, 2)], 10, 10),
        # 9 become 15.75, so 15; the broker's 8 become 14.
        (1, 8, 5, [("MERGER", 13, 7, 4)], 15, 14),
        # 13 become 7.8, so 7, x3 = 21. Broker: 10 become 6, x3 = 18.
        (3, 10, 9, [("MERGER", 24, 3, 5), ("BONUS", 28, 2, 1)], 21, 18),
        # 12 earn 4 = 16, become 10.67, so 10, x2 = 20. Broker: 5 + 2 = 7, 4.67 so 4, x2 = 8.
        (7, 5, 5, [("BONUS", 13, 2, 5), ("MERGER", 17, 2, 3), ("SPLIT", 25, 2, 1)], 20, 8),
        # All 6 of the 11 Jan statement were older units: (6 + 10) / 2 = 8, and nothing goes.
        (6, 10, 0, [("MERGER", 20, 1, 2)], 8, 5),
    ],
)
def test_chains_worked_by_hand(tmp_path: Path, old, buy, part, actions, total, at_broker):
    first = [((1, 1), old)] if old else []
    w, ledger, rep = _family(
        tmp_path,
        buy=buy,
        statements=[*first, ((1, 11), old + part), ((1, 31), total)],
        actions=actions,
    )
    _check(ledger, rep, buy=buy, total=total, at_broker=at_broker)
    w.conn.close()


def test_merger_page_leaves_out_released_units(tmp_path: Path):
    """The demat had nothing of its own, so the merger only turned the broker's 10 into 5."""
    w, ledger, rep = _family(
        tmp_path,
        buy=10,
        statements=[((1, 11), 6), ((1, 31), 5)],
        actions=[("MERGER", 20, 1, 2)],
    )
    effects = [e for e in rep.share_action_effects if e.action_kind == "MERGER"]
    assert [(e.units_before, e.units_after, e.cost_before) for e in effects] == [(D(10), D(5), D(1000))]
    w.conn.close()


def _held(rep) -> list[tuple]:
    """(type, bought on, units, cost or None) of every open lot, oldest first."""
    return sorted(
        (lot.acq_date.isoformat(), lot.event_type, lot.remaining_units,
         lot.remaining_cost if lot.cost_known else None)
        for lot in rep.open_lots
    )


def _sold(rep) -> list[tuple]:
    return sorted(
        (m.acq_date.isoformat(), m.lot_event_type, m.units, m.cost_amount if m.cost_known else None)
        for m in rep.closed_matches
    )


def test_sale_uses_the_shares_really_held(tmp_path: Path):
    """2 old + 11 bought earn 5 (2:5) = 18; 14 sold leave 4.

    First in, first out: the 2 old ones, the 11 bought and one bonus share. The 7 bought shares
    on the 11 Jan statement are the same 11, so none of them is sold as a share of its own.
    """
    w, ledger, rep = _family(
        tmp_path,
        buy=11,
        statements=[((1, 1), 2), ((1, 11), 9), ((1, 31), 4)],
        actions=[("BONUS", 17, 2, 5)],
        sale=(21, 14),
    )
    _check(ledger, rep, total=4)
    assert _sold(rep) == [
        ("2025-01-01", "OPENING_LOT", D(2), None),
        ("2025-01-10", "BUY", D(11), D(1100)),
        ("2025-01-17", "BONUS", D(1), D(0)),
    ]
    assert {(day, kind) for day, kind, _units, _cost in _held(rep)} == {("2025-01-17", "BONUS")}
    # The 2 old shares have no known cost, so a bonus-stripping loss on their sale isn't known.
    assert all("bonus-stripping loss" in lot.quality_note for lot in rep.open_lots)
    assert sum(e.credited_units for e in rep.corporate_action_effects) == D(5)
    w.conn.close()


def test_sale_after_a_merger(tmp_path: Path):
    """13 old shares become 8 (2:3, 8.67 down); one is sold, so 7 stay."""
    w, ledger, rep = _family(
        tmp_path,
        buy=10,
        statements=[((1, 1), 3), ((1, 11), 5), ((1, 31), 7)],
        actions=[("MERGER", 20, 2, 3)],
        sale=(25, 1),
    )
    _check(ledger, rep, total=7)
    # The oldest go first: half of the 2 new shares that the 3 old ones became.
    assert _sold(rep) == [("2025-01-01", "OPENING_LOT", D(1), None)]
    assert _held(rep) == [
        ("2025-01-01", "OPENING_LOT", D(1), None),
        ("2025-01-10", "BUY", D(6), D(1000)),
    ]
    w.conn.close()


def test_every_unit_sold_before_the_second_statement(tmp_path: Path):
    """2 bought earn 4 (2:1) = 6; 5 sold leave 1, though the part-settled unit was sold first."""
    w, ledger, rep = _family(
        tmp_path,
        buy=2,
        statements=[((1, 11), 1), ((1, 31), 1)],
        actions=[("BONUS", 24, 2, 1)],
        sale=(27, 5),
    )
    _check(ledger, rep, total=1)
    assert _sold(rep) == [
        ("2025-01-10", "BUY", D(2), D(200)),
        ("2025-01-24", "BONUS", D(3), D(0)),
    ]
    assert _held(rep) == [("2025-01-24", "BONUS", D(1), D(0))]
    w.conn.close()


def test_a_missing_sale_is_not_hidden_by_an_earlier_release(tmp_path: Path):
    """The 28 of 31 Jan proves 4 old shares: (4 + 10) x 2. A later 25 needs a sale we don't have.

    Even with nothing but the 3 shares of 1 Jan there would be 26, so 25 is a real difference.
    """
    w, ledger, rep = _family(
        tmp_path,
        buy=10,
        statements=[((1, 1), 3), ((1, 11), 8), ((1, 31), 28), ((2, 28), 25)],
        actions=[("BONUS", 20, 1, 1)],
    )
    assert _total_units(ledger, rep) == D(28)
    assert [row.status for row in compute_reconcile(ledger)] == ["mismatch"]
    assert sum(units for _day, kind, units, _cost in _held(rep) if kind == "BONUS") == D(14)
    w.conn.close()


@pytest.mark.parametrize("allotted", [None, "2025-01-22"])
def test_share_completed_by_the_brokers_fraction_is_a_bonus_share(tmp_path: Path, allotted):
    """1 old + 3 bought earn 1 (1:4): 0.25 in the demat and 0.75 at the broker make one share.

    It is a bonus share of the bonus's own day that cost nothing, not a new unit of 31 Jan.
    """
    w, ledger, rep = _family(
        tmp_path,
        buy=3,
        statements=[((1, 1), 1), ((1, 11), 3), ((1, 31), 5)],
        actions=[("BONUS", 17, 1, 4, allotted)],
    )
    _check(ledger, rep, total=5, at_broker=3)
    assert _held(rep) == [
        ("2025-01-01", "OPENING_LOT", D(1), None),
        ("2025-01-10", "BUY", D(3), D(300)),
        (allotted or "2025-01-17", "BONUS", D(1), D(0)),
    ]
    accounts = {aid: acc.external_id for aid, acc in ledger.accounts.items()}
    assert {
        accounts[e.account_id]: (e.units_held, e.exact_units, e.credited_units)
        for e in rep.corporate_action_effects
    } == {"Broker": (D(3), D("0.75"), D(0)), DEMAT: (D(1), D("0.25"), D(1))}
    w.conn.close()


def test_merger_rounding_that_hides_the_repeated_unit(tmp_path: Path):
    """7 old + 2 bought: 9 become 5 (3:5), earn 2 (2:5) = 7, and 3 (1:2) = 10.

    With the unit counted twice the demat alone also has 4 after the merger, so only the bonus
    shares are missing. They belong to the two bonuses.
    """
    w, ledger, rep = _family(
        tmp_path,
        buy=2,
        statements=[((1, 11), 8), ((1, 31), 10)],
        actions=[("MERGER", 19, 3, 5), ("BONUS", 23, 2, 5), ("BONUS", 26, 1, 2)],
    )
    _check(ledger, rep, total=10)
    assert [(day, kind, units) for day, kind, units, _cost in _held(rep)] == [
        ("2025-01-10", "BUY", D(1)),
        ("2025-01-11", "OPENING_LOT", D(4)),
        ("2025-01-23", "BONUS", D(2)),
        ("2025-01-26", "BONUS", D(3)),
    ]
    w.conn.close()


def test_second_purchase_settling_in_between(tmp_path: Path):
    """10 bought, 3 of them settled on 11 Jan; 4 more bought, 2 of them settled on 21 Jan.

    The 21 Jan balance of 12 is explained by the first 10 and 2 of the second 4: all 14 are the
    broker's, and neither statement adds a unit.
    """
    w, ledger, rep = _family(
        tmp_path,
        buy=10,
        statements=[((1, 11), 3), ((1, 21), 12), ((1, 31), 14)],
        actions=[],
        also_bought=(20, 4),
    )
    _check(ledger, rep, total=14, at_broker=14, buy=14)
    w.conn.close()


def test_exact_looking_total_with_a_repeated_unit(tmp_path: Path):
    """1 old + 3 bought earn 1 (1:4) = 5. The 11 Jan statement had 1 of the 3.

    Rounded one by one, 2 in the demat and 3 at the broker earn nothing and also give 5. But a
    company would give 2 + 3 a share, so 6: only 1 old share explains the 5.
    """
    for number, first in enumerate(([], [((1, 1), 1)])):
        folder = tmp_path / str(number)
        folder.mkdir()
        w, ledger, rep = _family(
            folder,
            buy=3,
            statements=[*first, ((1, 11), 2), ((1, 31), 5)],
            actions=[("BONUS", 17, 1, 4)],
        )
        _check(ledger, rep, total=5, at_broker=3)
        assert _held(rep) == sorted([
            ("2025-01-01" if first else "2025-01-11", "OPENING_LOT", D(1), None),
            ("2025-01-10", "BUY", D(3), D(300)),
            ("2025-01-17", "BONUS", D(1), D(0)),
        ], key=lambda row: row[0])
        assert sum(e.credited_units for e in rep.corporate_action_effects) == D(1)
        w.conn.close()


@pytest.mark.parametrize(
    ("statements", "sale", "held", "status"),
    [
        # 1, then 11: 2 of the 10 new units can be the purchase, so 9 are older. 3 needs a sale.
        ([((1, 1), 1), ((1, 11), 11), ((1, 31), 3)], None, 13, "mismatch"),
        # Exactly the 2 bought: 9 older ones stay.
        ([((1, 1), 1), ((1, 11), 11), ((1, 31), 11)], None, 11, "match"),
        # Both bought shares were sold the same day, so they never came to the demat.
        ([((1, 1), 1), ((1, 11), 3), ((1, 31), 1)], (10, 2), 3, "mismatch"),
    ],
)
def test_no_more_than_the_purchase_is_left_out(tmp_path: Path, statements, sale, held, status):
    w, ledger, rep = _family(tmp_path, buy=2, statements=statements, actions=[], sale=sale)
    assert _total_units(ledger, rep) == D(held)
    assert [row.status for row in compute_reconcile(ledger)] == [status]
    w.conn.close()


def test_purchase_part_below_one_share_is_merged_not_sold(tmp_path: Path):
    """1 old + 2 bought: 3 become 1 (1:3). A third of it is the old share, the rest cost Rs 200."""
    w, ledger, rep = _family(
        tmp_path,
        buy=2,
        statements=[((1, 11), 2), ((1, 15), 3), ((1, 31), 1)],
        actions=[("MERGER", 20, 1, 3)],
    )
    _check(ledger, rep, total=1, buy=2)
    assert _sold(rep) == []
    assert [(day, kind, round(units, 6), cost) for day, kind, units, cost in _held(rep)] == [
        ("2025-01-10", "BUY", D("0.666667"), D(200)),
        ("2025-01-11", "OPENING_LOT", D("0.333333"), None),
    ]
    effects = [(e.units_before, e.units_after, e.dropped_units) for e in rep.share_action_effects]
    assert effects == [(D(3), D(1), D(0))]
    w.conn.close()


def test_old_share_below_one_share_joins_the_brokers_part(tmp_path: Path):
    """1 old + 4 bought: 5 become 1 (1:3, 1.67 down). The old share's part is in it, not sold."""
    w, ledger, rep = _family(
        tmp_path,
        buy=4,
        statements=[((1, 1), 1), ((1, 11), 3), ((1, 15), 5), ((1, 31), 1)],
        actions=[("MERGER", 20, 1, 3)],
    )
    _check(ledger, rep, total=1, buy=4)
    assert _sold(rep) == []
    assert [(day, kind, units) for day, kind, units, _cost in _held(rep)] == [
        ("2025-01-01", "OPENING_LOT", D("0.2")),
        ("2025-01-10", "BUY", D("0.8")),
    ]
    w.conn.close()


@pytest.mark.parametrize(
    "days",
    [
        ((1, 10), (1, 13)),  # the day of the purchase and its settlement day
        ((1, 11), (1, 13)),  # the weekend and the settlement day
        ((1, 10), (1, 11)),
    ],
)
@pytest.mark.parametrize("order", [(0, 1, 2, 3), (3, 2, 1, 0), (2, 0, 1, 3)])
@pytest.mark.parametrize("buy", range(2, 8))
def test_two_statements_while_a_purchase_settles(tmp_path: Path, buy, order, days):
    """Both statements already list the shares bought on Friday 10 Jan; the 28 Feb one proves it.

    The number bought changes the rows' keys, which decided which statement was read as the first.
    """
    w, ledger, rep = _family(
        tmp_path,
        buy=buy,
        statements=[(days[0], buy), (days[1], buy), ((2, 28), buy)],
        actions=[],
        order=order,
    )
    _check(ledger, rep, buy=buy, total=buy, at_broker=buy)
    w.conn.close()


def test_earlier_day_uses_what_the_later_statement_proved(tmp_path: Path):
    """On 25 Jan the holding was already 20, not 32 until the 31 Jan statement."""
    w, ledger, rep = _family(
        tmp_path,
        buy=10,
        statements=[((1, 11), 6), ((1, 31), 20)],
        actions=[("BONUS", 20, 1, 1)],
    )
    _check(ledger, rep, total=20, at_broker=20)
    day = date(2025, 1, 25)
    assert _total_units(ledger, replay_lots(ledger, day)) == D(20)
    points = replay_checkpoints(ledger, [day, date(2025, 2, 1)])
    assert [sum(p[i][0] for p in points.values()) for i in range(2)] == [D(20), D(20)]
    w.conn.close()


_RATIOS = {
    "BONUS": [(1, 1), (1, 2), (1, 3), (2, 1), (3, 2), (2, 5)],
    "SPLIT": [(2, 1), (5, 1)],
    "MERGER": [(1, 1), (1, 2), (2, 1), (2, 3), (3, 5), (7, 4)],
}


def _facts(rep) -> tuple:
    """Everything the tax and portfolio pages read: lots, sales and credited bonus shares."""
    return (
        sorted((lot.account_id, *row) for lot, row in zip(rep.open_lots, map(_lot_row, rep.open_lots), strict=True)),
        sorted((m.sell_date, m.acq_date, m.lot_event_type, m.units, m.cost_known, m.cost_amount if m.cost_known else D(0)) for m in rep.closed_matches),
        sorted((e.action_id, e.account_id, e.units_held, e.credited_units) for e in rep.corporate_action_effects),
    )


def _lot_row(lot) -> tuple:
    return (
        lot.acq_date, lot.event_type, lot.remaining_units, lot.cost_known,
        lot.remaining_cost if lot.cost_known else D(0),
    )


@pytest.mark.parametrize("merger", [False, True])
@pytest.mark.parametrize("chunk", range(4))
def test_random_chains(tmp_path: Path, chunk: int, merger: bool):
    compared = 0
    for number in range(8):
        rng = random.Random(f"{chunk}-{number}-{merger}")
        old, buy = rng.randint(0, 7), rng.randint(2, 12)
        part = rng.randint(1, buy)
        days = sorted(rng.sample(range(13, 31), 4))
        sale_day = days.pop(rng.randrange(4)) if rng.random() < 0.5 else None
        merged = rng.randrange(3) if merger else None
        total, at_broker, actions, sale = old + buy, buy, [], None
        for day in sorted([*days, *([sale_day] if sale_day else [])]):
            if day == sale_day:
                if at_broker > 1:
                    sale = (day, rng.randint(1, at_broker - 1))
                    total, at_broker = total - sale[1], at_broker - sale[1]
                continue
            kind = "MERGER" if len(actions) == merged else rng.choice(["BONUS", "BONUS", "SPLIT"])
            num, den = rng.choice(_RATIOS[kind])
            actions.append((kind, day, num, den))
            kept = 1 if kind == "BONUS" else 0
            total = kept * total + total * num // den
            at_broker = kept * at_broker + at_broker * num // den
        if not total:
            continue
        first = [((1, 1), old)] if old else []
        folder = tmp_path / str(number)
        folder.mkdir()
        w, ledger, rep = _family(
            folder,
            buy=buy,
            statements=[*first, ((1, 11), old + part), ((1, 31), total)],
            actions=actions,
            sale=sale,
        )
        _check(ledger, rep, total=total)
        # Nothing is a new unit of the last statement: each share is a purchase or a bonus.
        assert all(lot.acq_date < date(2025, 1, 12) for lot in rep.open_lots if lot.event_type != "BONUS")
        w.conn.close()
        if merger:
            continue
        # The same family, had the 11 Jan statement come before the purchase settled at all.
        (folder / "plain").mkdir()
        w, plain_ledger, plain = _family(
            folder / "plain", buy=buy, statements=first, actions=actions, sale=sale
        )
        if _total_units(plain_ledger, plain) == D(total):
            compared += 1
            assert _facts(rep) == _facts(plain)
        w.conn.close()
    assert merger or compared >= 3
