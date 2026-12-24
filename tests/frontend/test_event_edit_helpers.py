"""Frontend event-edit helpers stay aligned with the API validation (issue #74).

Node 24 strips TypeScript types, so the pure helpers in frontend/src/lib can be exercised directly.
"""

from __future__ import annotations

import json
import random
import re
import shutil
import subprocess
from decimal import Decimal
from pathlib import Path

from chavanni.core.config import Config
from chavanni.core.db.connect import connect_rw, write_tx
from chavanni.core.db.migrate import migrate
from chavanni.core.ledger.mutations import edit_event

ROOT = Path(__file__).resolve().parents[2]

SCRIPT = r"""
import assert from "node:assert/strict";
import {
  changedEventFields,
  derivedPriceHint,
  editEventChanges,
  eventEditHint,
  eventEditSavedMessage,
  eventFormValues,
  rupeesInput,
} from "./frontend/src/lib/eventEdit.ts";

// Valid grouping is normalized to the plain decimal the API expects.
assert.equal(rupeesInput("1,20,000.50"), "120000.50");
assert.equal(rupeesInput("₹ 1,20,000.50"), "120000.50");
assert.equal(rupeesInput(" ₹120000.50 "), "120000.50");
assert.equal(rupeesInput("120000.50"), "120000.50");
assert.equal(rupeesInput("120,000.50"), "120000.50");

// Anything else is sent as typed so the API returns the exact message the form shows.
for (const raw of ["NaN", "nan", "Infinity", "-Infinity", "-5", "1e5", "1E+5", "12,34", "abc", "", "₹"]) {
  const expected = raw.trim().replace(/^₹\s*/, "");
  assert.equal(rupeesInput(raw), expected, raw);
}

const original = eventFormValues({
  event_type: "BUY",
  trade_date: "2026-04-10",
  quantity: "10.0000",
  price: "1800.00",
  amount: "18000.00",
  fees: "0.00",
});
assert.deepEqual(changedEventFields(original, original), {});
// A quantity-only edit sends only quantity, so the API recomputes the price from the amount.
assert.deepEqual(changedEventFields(original, { ...original, quantity: "15" }), { quantity: "15" });
assert.deepEqual(changedEventFields(original, { ...original, amount: "27000.00" }), {
  amount: "27000.00",
});
assert.deepEqual(
  changedEventFields(original, { ...original, trade_date: "2026-04-11", fees: "25.00" }),
  { trade_date: "2026-04-11", fees: "25.00" }
);

// Quantity-only edit previews the derived price (and price-only previews the derived amount).
const lt = eventFormValues({
  event_type: "BUY",
  trade_date: "2025-01-10",
  quantity: "300.0000",
  price: "2790.00",
  amount: "837000.00",
  fees: "418.00",
});
assert.equal(
  eventEditHint(lt, { ...lt, quantity: "150" }),
  "Price will become ₹5,580.00"
);
assert.equal(
  eventEditHint(lt, { ...lt, price: "3000" }),
  "Amount will become ₹9,00,000.00"
);
assert.equal(
  eventEditHint(lt, { ...lt, quantity: "100", price: "3000" }),
  "Amount will become ₹3,00,000.00"
);
assert.equal(eventEditHint(lt, lt), null);
assert.equal(derivedPriceHint("1,20,000", "10"), "Price will become ₹12,000.00");
assert.equal(derivedPriceHint("1e5", "10"), null);
assert.equal(derivedPriceHint("1000", "0"), null);

// Numerically equal edits are no-ops, matching the API's Decimal comparison.
assert.deepEqual(changedEventFields(lt, { ...lt, price: "2790.0000" }), {});
assert.deepEqual(changedEventFields(lt, { ...lt, quantity: "300.0000" }), {});
assert.deepEqual(changedEventFields(lt, { ...lt, price: "2790.00001" }), {
  price: "2790.00001",
});
// A numerically equal value is a no-op even with extra trailing zeros past 8 decimals (the
// API compares to the stored value before its decimal-place bound).
assert.deepEqual(changedEventFields(lt, { ...lt, amount: "837000.000000000" }), {});
// An actually different value with more than 8 decimals is still sent and validated.
assert.deepEqual(changedEventFields(lt, { ...lt, amount: "837000.000000001" }), {
  amount: "837000.000000001",
});

// The Edit Transaction live hint uses the API's strict plain-decimal rules.
assert.equal(
  eventEditHint(lt, { ...lt, amount: "1,20,000" }),
  "Write the amount without commas, e.g. 120000.50."
);
assert.equal(
  eventEditHint(lt, { ...lt, price: "1e5" }),
  "Write the price in plain decimal notation, e.g. 120000.50, not an exponent."
);
assert.equal(
  eventEditHint(lt, { ...lt, quantity: "NaN" }),
  "The quantity must be a finite number."
);
assert.equal(
  eventEditHint(lt, { ...lt, amount: "1000000000000000" }),
  "The amount can have at most 15 digits before the decimal point."
);
assert.equal(
  eventEditHint(lt, { ...lt, amount: "1.123456789" }),
  "The amount can have at most 8 decimal places."
);
assert.equal(
  eventEditHint(lt, { ...lt, amount: "1000.01" }),
  "Price will become ₹3.33"
);

// BUY/SELL all-three tolerance uses the same fixed rule as the API.
const lt102 = eventFormValues({
  event_type: "BUY",
  trade_date: "2023-11-14",
  quantity: "70",
  price: "6180.00",
  amount: "432600.00",
  fees: "216.00",
});
const mismatch =
  "The amount doesn't match quantity × price. Change the quantity, price or amount so they agree.";
assert.equal(
  eventEditHint(lt102, { ...lt102, price: "6200.00", amount: "431000.00" }),
  mismatch
);
assert.equal(
  eventEditHint(lt102, { ...lt102, quantity: "1", price: "100000", amount: "50000" }),
  mismatch
);
assert.equal(
  eventEditHint(lt102, { ...lt102, quantity: "3", price: "0.00", amount: "1" }),
  "The price must be greater than zero when the amount is not zero."
);
assert.equal(
  eventEditHint(lt102, { ...lt102, quantity: "593.1520", price: "185.45", amount: "110000.00" }),
  null
);
assert.equal(
  eventEditHint(lt102, { ...lt102, quantity: "10", price: "100", amount: "1000.07" }),
  mismatch
);

// A CAS price stored with more than 8 decimals re-sent in an equivalent form is a no-op.
const cas = eventFormValues({
  event_type: "OPENING_LOT",
  trade_date: "2025-03-31",
  quantity: "3.0000",
  price: "3333.333333333333333333333333",
  amount: "10000.00",
  fees: "0.00",
});
assert.deepEqual(
  changedEventFields(cas, { ...cas, price: "3333.33333333333333333333333300" }),
  {}
);
assert.equal(
  eventEditHint(cas, { ...cas, price: "3333.33333333333333333333333300" }),
  null
);
assert.equal(
  eventEditSavedMessage(cas, { ...cas, price: "3333.33333333333333333333333300" }, 3, "Fund"),
  "No changes"
);
// A different long price is still sent and the hint shows the API's bound error.
assert.equal(
  eventEditHint(cas, { ...cas, price: "3333.333333333333333333333334" }),
  "The price can have at most 8 decimal places."
);

// A worked-out value with more than 15 digits before the decimal point shows the API's error.
const bigBuy = eventFormValues({
  event_type: "BUY",
  trade_date: "2025-01-10",
  quantity: "100000000000000",
  price: "1",
  amount: "100000000000000",
  fees: "0",
});
assert.equal(
  eventEditHint(bigBuy, { ...bigBuy, price: "100000000000000" }),
  "The amount can have at most 15 digits before the decimal point."
);
const bigPrice = eventFormValues({
  event_type: "BUY",
  trade_date: "2025-01-10",
  quantity: "0.00000001",
  price: "1000000",
  amount: "0.01",
  fees: "0",
});
assert.equal(
  eventEditHint(bigPrice, { ...bigPrice, amount: "100000000000000" }),
  "The price can have at most 15 digits before the decimal point."
);

// When several fields are wrong, the hint reports errors in the API's order: quantity, amount,
// fees, price.
assert.equal(
  eventEditHint(lt, { ...lt, price: "1e5", amount: "1,000" }),
  "Write the amount without commas, e.g. 120000.50."
);
assert.equal(
  eventEditHint(lt, { ...lt, price: "1e5", fees: "1,000" }),
  "Write the fees without commas, e.g. 120000.50."
);
assert.equal(
  eventEditHint(lt, { ...lt, quantity: "1e5", amount: "1,000" }),
  "Write the quantity in plain decimal notation, e.g. 120000.50, not an exponent."
);

// A price-only edit on a priced cash-value event derives amount = quantity x price.
const redemption = eventFormValues({
  event_type: "REDEMPTION",
  trade_date: "2025-01-10",
  quantity: "10",
  price: "100",
  amount: "1000",
  fees: "0",
});
assert.equal(
  eventEditHint(redemption, { ...redemption, price: "120" }),
  "Amount will become ₹1,200.00"
);

// Derived price/amount rounding to zero is refused with the API's message.
const lt85 = eventFormValues({
  event_type: "BUY",
  trade_date: "2017-11-20",
  quantity: "400",
  price: "975.00",
  amount: "390000.00",
  fees: "195.00",
});
assert.equal(
  eventEditHint(lt85, { ...lt85, quantity: "999999999999999" }),
  "The price would round to zero. Increase the amount or decrease the quantity."
);
const tiny = eventFormValues({
  event_type: "BUY",
  trade_date: "2025-01-10",
  quantity: "0.00000001",
  price: "100000000000",
  amount: "1000",
  fees: "0",
});
assert.equal(
  eventEditHint(tiny, { ...tiny, price: "0.00000001" }),
  "The amount would round to zero. Increase the quantity or price."
);

// A save that changes nothing says so instead of claiming an update.
assert.equal(eventEditSavedMessage(lt, lt, 7, "Larsen & Toubro Ltd"), "No changes");
assert.equal(
  eventEditSavedMessage(lt, { ...lt, price: "2790.0000" }, 7, "Larsen & Toubro Ltd"),
  "No changes"
);
assert.equal(
  eventEditSavedMessage(lt, { ...lt, fees: "10" }, 7, "Larsen & Toubro Ltd"),
  "Updated transaction #7 (Larsen & Toubro Ltd)."
);

// Amount-only events and custom valuations never emit a synthetic "Price will become" hint.
for (const [kind, event_type] of [
  ["epf", "CONTRIBUTION"],
  ["epf", "INTEREST"],
  ["epf", "WITHDRAWAL"],
  ["epf", "VALUATION"],
  ["epf", "OPENING_LOT"],
  ["ppf", "CONTRIBUTION"],
  ["ppf", "OPENING_LOT"],
  ["fixed_deposit", "CONTRIBUTION"],
  ["equity", "DIVIDEND"],
  ["sgb", "INTEREST"],
]) {
  const row = eventFormValues({
    event_type,
    trade_date: "2025-04-01",
    quantity: "1",
    price: "1",
    amount: "1000",
    fees: "0",
  });
  assert.equal(eventEditHint(row, { ...row, amount: "2500" }, kind), null, `${kind} ${event_type}`);
}
const customVal = eventFormValues({
  event_type: "VALUATION",
  trade_date: "2025-04-01",
  quantity: "2",
  price: "500",
  amount: "1000",
  fees: "0",
});
assert.equal(eventEditHint(customVal, { ...customVal, amount: "1800" }, "custom"), null);
assert.equal(
  eventEditHint(customVal, { ...customVal, quantity: "3", amount: "1800" }, "custom"),
  null
);
assert.equal(
  eventEditHint(customVal, { ...customVal, quantity: "0" }, "custom"),
  "Enter the number of units this stated value is for. A custom asset is counted in units; for a one-off asset such as a plot, enter 1."
);
assert.equal(
  eventEditHint(customVal, { ...customVal, price: "750" }, "custom"),
  null
);
assert.deepEqual(
  editEventChanges(customVal, { ...customVal, price: "750", fees: "10" }, "custom"),
  {}
);

// Hidden draft fields are filtered identically in editEventChanges and eventEditHint.
const epfContrib = eventFormValues({
  event_type: "CONTRIBUTION",
  trade_date: "2025-04-01",
  quantity: "1",
  price: "1",
  amount: "10000",
  fees: "0",
  employee_amount: "6000",
  employer_amount: "4000",
});
assert.deepEqual(
  editEventChanges(
    epfContrib,
    {
      ...epfContrib,
      event_type: "INTEREST",
      employee_amount: "not-a-number",
      employer_amount: "99999",
      taxable_corpus: "bad",
    },
    "epf"
  ),
  { event_type: "INTEREST" }
);
assert.equal(
  eventEditHint(
    epfContrib,
    {
      ...epfContrib,
      event_type: "INTEREST",
      employee_amount: "not-a-number",
      employer_amount: "99999",
      taxable_corpus: "bad",
    },
    "epf"
  ),
  null
);
assert.deepEqual(
  editEventChanges(lt, { ...lt, event_type: "DIVIDEND", price: "", quantity: "bad", fees: "bad" }, "equity"),
  { event_type: "DIVIDEND" }
);
assert.equal(
  eventEditHint(lt, { ...lt, event_type: "DIVIDEND", price: "", quantity: "bad", fees: "bad" }, "equity"),
  null
);
"""


def test_frontend_event_edit_helpers() -> None:
    node = shutil.which("node")
    assert node is not None, "node is required to test the frontend helpers"
    version = subprocess.run(
        [node, "--version"], cwd=ROOT, capture_output=True, text=True, check=False
    ).stdout.strip()
    match = re.match(r"v?(\d+)\.(\d+)", version)
    assert match is not None, f"could not parse node version from {version!r}"
    major, minor = int(match.group(1)), int(match.group(2))
    assert (major, minor) >= (22, 6), (
        f"Node 22.6 or newer is required to strip TypeScript types from the frontend helpers; "
        f"found {version}"
    )
    result = subprocess.run(
        [node, "--input-type=module", "-e", SCRIPT],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr


_PARITY_SCRIPT = r"""
import { readFileSync } from "node:fs";
import { editEventChanges, eventEditHint } from "./frontend/src/lib/eventEdit.ts";
const cases = JSON.parse(readFileSync(0, "utf8"));
console.log(JSON.stringify(cases.map(([original, draft, kind]) => ({
  sent: editEventChanges(original, draft, kind),
  hint: eventEditHint(original, draft, kind),
}))));
"""
_EDIT_TYPES = (
    "BUY", "SELL", "REDEMPTION", "SWITCH_IN", "SWITCH_OUT", "DIVIDEND_REINVEST", "SGB_ISSUE",
    "RSU_VEST", "OPENING_LOT", "TRANSFER_IN", "TRANSFER_OUT", "DIVIDEND",
)
_KIND_EDIT_TYPES = {
    "equity": ("BUY", "SELL", "OPENING_LOT", "DIVIDEND", "TRANSFER_IN", "TRANSFER_OUT", "RSU_VEST"),
    "mutual_fund": (
        "BUY", "SELL", "OPENING_LOT", "DIVIDEND", "TRANSFER_IN", "TRANSFER_OUT",
        "SWITCH_IN", "SWITCH_OUT", "REDEMPTION", "DIVIDEND_REINVEST",
    ),
    "sgb": ("SGB_ISSUE", "BUY", "SELL", "OPENING_LOT", "TRANSFER_IN", "TRANSFER_OUT", "REDEMPTION"),
}
_LONG_PRICE = "3333.333333333333333333333333"


def _kind_for_type(ev_type: str) -> str:
    if ev_type in ("REDEMPTION", "SWITCH_IN", "SWITCH_OUT", "DIVIDEND_REINVEST"):
        return "mutual_fund"
    if ev_type == "SGB_ISSUE":
        return "sgb"
    return "equity"


def _random_edits(rng: random.Random, count: int) -> list[tuple[dict[str, str], dict[str, str], str]]:
    cases = []
    for _ in range(count):
        ev_type = rng.choice(_EDIT_TYPES)
        kind = _kind_for_type(ev_type)
        qty = rng.choice(["10.0000", "3", "0.00000001", "1000000000", "593.152"])
        price = rng.choice(["50.00", "185.45", "12.3456789012", _LONG_PRICE, "0.00", "1"])
        exact = Decimal(qty) * Decimal(price)
        amount = rng.choice([f"{exact:.2f}", f"{exact:.8f}", "0.00", "500.00", "0.01"])
        original = {
            "event_type": ev_type,
            "trade_date": "2024-06-03",
            "quantity": qty,
            "price": price,
            "amount": amount,
            "fees": "0.00",
        }
        draft = dict(original)
        for key in rng.sample(["quantity", "price", "amount", "fees"], rng.choice([1, 1, 1, 2, 3])):
            draft[key] = rng.choice(
                ["0", "0.01", "0.00000001", "20", "51", "185.5", "1000000000", "999999999999999",
                 "1e5", "1,000", "-1", "1.123456789", "", original[key], original[key] + "0",
                 f"{Decimal(draft['quantity']) * Decimal('50.6'):.4f}"
                 if re.fullmatch(r"[0-9.]+", draft["quantity"]) else "506"]
            )
        if rng.random() < 0.25:
            draft["event_type"] = rng.choice(_KIND_EDIT_TYPES[kind])
        cases.append((original, draft, kind))
    return cases


def test_edit_hint_matches_the_api_on_random_edits(tmp_path: Path) -> None:
    """The live hint says exactly what the API does: the same error, or the price/amount stored."""
    cases = _random_edits(random.Random(107), 600)
    node = shutil.which("node")
    assert node is not None, "node is required to test the frontend helpers"
    out = subprocess.run(
        [node, "--input-type=module", "-e", _PARITY_SCRIPT],
        cwd=ROOT,
        input=json.dumps(cases),
        capture_output=True,
        text=True,
        check=False,
    )
    assert out.returncode == 0, out.stderr
    results = json.loads(out.stdout)

    cfg = Config.load(data_dir=tmp_path / "data", config_dir=tmp_path / "cfg")
    cfg.ensure_dirs()
    migrate(cfg.db_path)
    conn = connect_rw(cfg.db_path)
    ids = []
    with write_tx(conn):
        acc = conn.execute(
            "INSERT INTO accounts (kind, institution, external_id, created_at) "
            "VALUES ('demat', 'TestBroker', 'ACC-1', '2026-01-01')"
        ).lastrowid
        for i, (original, _draft, kind) in enumerate(cases):
            inst = conn.execute(
                "INSERT INTO instruments (kind, name) VALUES (?, ?)", (kind, f"Company {i}")
            ).lastrowid
            ids.append(
                conn.execute(
                    """
                    INSERT INTO ledger_events (
                        event_type, account_id, instrument_id, trade_date, quantity, price, amount,
                        fees, source_kind, dedup_key, occurrence_index, detail, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, 0, '{}', '2026-01-01')
                    """,
                    (
                        original["event_type"], acc, inst, original["trade_date"],
                        original["quantity"], original["price"], original["amount"],
                        original["fees"], f"parity-{i}",
                    ),
                ).lastrowid
            )

    problems = []
    seen = {"error": 0, "price": 0, "amount": 0, "none": 0}
    for (original, draft, _kind), result, event_id in zip(cases, results, ids, strict=True):
        hint = result["hint"]
        try:
            stored = edit_event(conn, event_id, **result["sent"], confirm_shortfall=True)
        except ValueError as exc:
            seen["error"] += 1
            if hint != str(exc):
                problems.append((original, draft, f"API: {exc}", f"hint: {hint}"))
            continue
        match = re.fullmatch(r"(Price|Amount) will become \u20b9([0-9,.]+)", hint or "")
        if hint is None:
            seen["none"] += 1
            # No hint means nothing was worked out: every visible field sent matches what is stored.
            if draft["event_type"] == "DIVIDEND":
                agrees = Decimal(str(stored["amount"])) == Decimal(draft["amount"])
                if original["event_type"] != "DIVIDEND":
                    agrees = agrees and (
                        Decimal(str(stored["quantity"])) == Decimal("1")
                        and Decimal(str(stored["price"])) == Decimal("1")
                        and Decimal(str(stored["fees"])) == Decimal("0")
                    )
            else:
                agrees = all(
                    Decimal(str(stored[k])) == Decimal(draft[k]) for k in ("price", "amount")
                )
        elif match:
            field = match.group(1).lower()
            seen[field] += 1
            shown = Decimal(match.group(2).replace(",", ""))
            actual = Decimal(str(stored[field]))
            agrees = abs(shown - actual) <= max(Decimal("0.005"), actual * Decimal("1e-14"))
        else:
            agrees = False
        if not agrees:
            problems.append((original, draft, f"API stored: {stored}", f"hint: {hint}"))
    conn.close()
    assert problems == [], f"{len(problems)} mismatches, first: {problems[0]}"
    assert min(seen.values()) >= 20, seen
