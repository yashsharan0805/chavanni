/**
 * Pure helpers for the event edit forms (issue #74).
 *
 * Validation messages for amounts and dates come from the API so the forms and other API clients
 * see the same words. The Edit Transaction live hint uses the same strict plain-decimal rules and
 * the same fixed BUY/SELL rounding tolerance as the API:
 * |quantity x price - amount| <= quantity x 0.00005 + price x 0.0005 + 0.01.
 * CostEntryForm normalizes valid Indian/Western digit grouping before submitting, so its hint may
 * accept those grouped values too.
 */

import { manualFieldPlan } from "./manualEntry.ts";

/** PATCH /api/events/{id}. Fields left out keep their current value. */
export interface EventEditPayload {
  event_type?: string;
  trade_date?: string;
  quantity?: string;
  price?: string;
  amount?: string;
  fees?: string;
  /** True: amount + fees are what was paid (the cost is known). */
  cost_known?: boolean;
  /** Real purchase date of an opening balance or transfer in; "" clears it. */
  acquired_on?: string;
  /** Employee share of an EPF CONTRIBUTION; "" clears it. */
  employee_amount?: string;
  /** Employer share of an EPF CONTRIBUTION; "" clears it. */
  employer_amount?: string;
  /** Part of an EPF OPENING_LOT balance in the taxable account; "" clears it (unknown). */
  taxable_corpus?: string;
  /** True confirms a 409 shortfall (a sale or back-dated edit leaving unmatched units). */
  confirm_shortfall?: boolean;
  /** Random key of this edit attempt; a retry returns the same answer and adds nothing. */
  save_key?: string;
}

/** The fields shown in the edit transaction form. */
export interface EventFormValues {
  event_type: string;
  trade_date: string;
  quantity: string;
  price: string;
  amount: string;
  fees: string;
  employee_amount: string;
  employer_amount: string;
  taxable_corpus: string;
}

/** An event DTO as loaded by the forms; EPF fields may be absent on non-EPF events. */
export interface EventFormSource {
  event_type: string;
  trade_date: string;
  quantity: string;
  price: string;
  amount: string;
  fees: string;
  employee_amount?: string | null;
  employer_amount?: string | null;
  taxable_corpus?: string | null;
}


/** Whether an ISO date is before 1 April 2021, when EPF opening balances become split. */
export function beforeEpfTaxableStart(dateText: string): boolean {
  if (!dateText) return false;
  const year = Number(dateText.slice(0, 4));
  const month = Number(dateText.slice(5, 7));
  const day = Number(dateText.slice(8, 10));
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return false;
  return year < 2021 || (year === 2021 && (month < 4 || (month === 4 && day < 1)));
}

/** Snapshot the editable fields of an event for change detection. */
export function eventFormValues(ev: EventFormSource): EventFormValues {
  return {
    event_type: ev.event_type,
    trade_date: ev.trade_date,
    quantity: ev.quantity,
    price: ev.price,
    amount: ev.amount,
    fees: ev.fees,
    employee_amount: ev.employee_amount ?? "",
    employer_amount: ev.employer_amount ?? "",
    taxable_corpus: ev.taxable_corpus ?? "",
  };
}

type NumberCheck =
  | { ok: true; value: number; canonical: string }
  | { ok: false; error: string };

const PLAIN_DECIMAL = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/;
const EXPONENT_INPUT = /^[+-]?[0-9_.]+[eE][+-]?[0-9_]+$/;
const NON_FINITE = /^[+-]?(?:s?nan[0-9]*|inf(?:inity)?)$/i;
const MAX_INTEGER_DIGITS = 15;
const MAX_DECIMAL_PLACES = 8;

function canonicalDecimal(text: string): string {
  const negative = text.startsWith("-");
  const unsigned = text.replace(/^[+-]/, "");
  const [rawInt, rawFrac = ""] = unsigned.split(".");
  const intPart = rawInt.replace(/^0+(?=\d)/, "") || "0";
  const fracPart = rawFrac.replace(/0+$/, "");
  const isZero = intPart === "0" && fracPart === "";
  const sign = negative && !isZero ? "-" : "";
  return `${sign}${intPart}${fracPart ? `.${fracPart}` : ""}`;
}

/** Validate one numeric field with exactly the API's plain-decimal rules. */
function checkPlainDecimal(text: string, field: string): NumberCheck {
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: false, error: `The ${field} must be a number, e.g. 120000.50.` };
  }
  if (trimmed.includes(",")) {
    return { ok: false, error: `Write the ${field} without commas, e.g. 120000.50.` };
  }
  if (NON_FINITE.test(trimmed)) {
    return { ok: false, error: `The ${field} must be a finite number.` };
  }
  if (/\s/.test(trimmed)) {
    return { ok: false, error: `Write the ${field} without spaces, e.g. 120000.50.` };
  }
  if (EXPONENT_INPUT.test(trimmed)) {
    return {
      ok: false,
      error: `Write the ${field} in plain decimal notation, e.g. 120000.50, not an exponent.`,
    };
  }
  if (trimmed.includes("_")) {
    return { ok: false, error: `Write the ${field} without underscores, e.g. 120000.50.` };
  }
  if (/[^\x00-\x7F]/.test(trimmed)) {
    return { ok: false, error: `Write the ${field} using ASCII digits 0-9, e.g. 120000.50.` };
  }
  if (!PLAIN_DECIMAL.test(trimmed)) {
    return { ok: false, error: `The ${field} must be a number, e.g. 120000.50.` };
  }
  const unsigned = trimmed.replace(/^[+-]/, "");
  const [intPart, fracPart = ""] = unsigned.split(".");
  if (intPart.length > MAX_INTEGER_DIGITS) {
    return {
      ok: false,
      error: `The ${field} can have at most ${MAX_INTEGER_DIGITS} digits before the decimal point.`,
    };
  }
  if (trimmed.startsWith("-") && /[1-9]/.test(unsigned)) {
    return { ok: false, error: `The ${field} can't be negative.` };
  }
  if (fracPart.length > MAX_DECIMAL_PLACES) {
    return {
      ok: false,
      error: `The ${field} can have at most ${MAX_DECIMAL_PLACES} decimal places.`,
    };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { ok: false, error: `The ${field} must be a finite number.` };
  }
  return {
    ok: true,
    value: value === 0 ? 0 : value,
    canonical: canonicalDecimal(trimmed),
  };
}

/**
 * Canonical numeric form for comparing a draft field with the stored value. The API compares a
 * numerically equal value before its 8-decimal-place bound, so a CAS price stored with many
 * decimals is unchanged when re-sent in an equivalent form (even with trailing zeros).
 */
function comparableDecimal(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.includes(",")) return null;
  if (NON_FINITE.test(trimmed)) return null;
  if (/\s/.test(trimmed)) return null;
  if (EXPONENT_INPUT.test(trimmed)) return null;
  if (trimmed.includes("_")) return null;
  if (/[^\x00-\x7F]/.test(trimmed)) return null;
  if (!PLAIN_DECIMAL.test(trimmed)) return null;
  const unsigned = trimmed.replace(/^[+-]/, "");
  const [intPart] = unsigned.split(".");
  if (intPart.length > MAX_INTEGER_DIGITS) return null;
  if (trimmed.startsWith("-") && /[1-9]/.test(unsigned)) return null;
  return canonicalDecimal(trimmed);
}

/**
 * Fields that differ from the original event. Sending only changed fields keeps a quantity-only
 * edit a quantity-only PATCH, so the API recomputes the price from the existing amount. Numeric
 * values equal under the API's Decimal comparison (57.20 == 57.2000, or a long stored price sent
 * with extra trailing zeros) count as unchanged; invalid input stays in the payload so the API
 * returns its own error message.
 */
export function changedEventFields(
  original: EventFormValues,
  draft: EventFormValues
): Partial<EventFormValues> {
  const out: Partial<EventFormValues> = {};
  for (const key of Object.keys(original) as (keyof EventFormValues)[]) {
    if (draft[key] === original[key]) continue;
    if (key !== "event_type" && key !== "trade_date") {
      const a = comparableDecimal(original[key]);
      const b = comparableDecimal(draft[key]);
      if (a !== null && b !== null && a === b) continue;
    }
    out[key] = draft[key];
  }
  return out;
}

/**
 * Changed fields for PATCH /api/events/{id}, omitting fields hidden by the shared per-kind/event
 * field plan so amount-only and custom-valuation edits never submit stale price/quantity/fee edits.
 */
export function editEventChanges(
  original: EventFormValues,
  draft: EventFormValues,
  instrumentKind?: string | null
): Partial<EventFormValues> {
  const out = changedEventFields(original, draft);
  const evType = (draft.event_type || original.event_type).trim().toUpperCase();
  const kind = (instrumentKind ?? "").trim().toLowerCase();
  const plan = manualFieldPlan(kind, evType);
  if (!plan.showQuantity) delete out.quantity;
  if (!plan.showPrice) delete out.price;
  if (plan.mode !== "units") delete out.fees;
  if (!(kind === "epf" && evType === "CONTRIBUTION")) {
    delete out.employee_amount;
    delete out.employer_amount;
  }
  if (!(kind === "epf" && evType === "OPENING_LOT")) {
    delete out.taxable_corpus;
  }
  return out;
}

/**
 * Strip a leading rupee sign and valid digit grouping ("1,20,000.50", "120,000.50") into the
 * plain decimal the API takes. Anything else is returned unchanged so the API's error message is
 * shown exactly as an API client would get it.
 */
export function rupeesInput(text: string): string {
  const t = text.trim().replace(/^₹\s*/, "");
  const plain = /^\d+(\.\d+)?$/;
  const indian = /^\d{1,2}(,\d{2})*,\d{3}(\.\d+)?$/; // 1,20,000.50
  const western = /^\d{1,3}(,\d{3})+(\.\d+)?$/; // 120,000.50
  if (plain.test(t)) return t;
  if (indian.test(t) || western.test(t)) return t.replace(/,/g, "");
  return t;
}

function parseNumber(text: string, field: string, allowGrouped: boolean): number | null {
  const plain = allowGrouped ? rupeesInput(text) : text;
  const checked = checkPlainDecimal(plain, field);
  return checked.ok ? checked.value : null;
}

function formatRupees(value: number): string {
  return `₹${value.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** "Price will become ₹5,580.00" from an amount (total) and quantity. */
export function derivedPriceHint(amountText: string, quantityText: string): string | null {
  const amount = parseNumber(amountText, "amount", true);
  const qty = parseNumber(quantityText, "quantity", true);
  if (amount === null || qty === null || amount < 0 || qty <= 0) return null;
  const price = amount / qty;
  if (!Number.isFinite(price)) return null;
  return `Price will become ${formatRupees(price)}`;
}

// Keep these messages and the tolerance in sync with src/chavanni/core/ledger/mutations.py.
const BUY_SELL_MISMATCH =
  "The amount doesn't match quantity × price. Change the quantity, price or amount so they agree.";
const PRICE_ZERO_FOR_AMOUNT = "The price must be greater than zero when the amount is not zero.";
const DERIVED_PRICE_ZERO =
  "The price would round to zero. Increase the amount or decrease the quantity.";
const DERIVED_AMOUNT_ZERO = "The amount would round to zero. Increase the quantity or price.";

const AMOUNT_MISSING = "Enter the amount, or leave the price empty.";

/** An exact decimal: digits / 10^scale. Stored values can have more than 8 decimal places. */
interface Dec {
  digits: bigint;
  scale: number;
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);

function toDec(text: string): Dec {
  const canonical = canonicalDecimal(text.trim());
  const [intPart, fracPart = ""] = canonical.split(".");
  return { digits: BigInt(intPart + fracPart), scale: fracPart.length };
}

const times = (a: Dec, b: Dec): Dec => ({
  digits: a.digits * b.digits,
  scale: a.scale + b.scale,
});

function minus(a: Dec, b: Dec): Dec {
  const scale = Math.max(a.scale, b.scale);
  return {
    digits: a.digits * pow10(scale - a.scale) - b.digits * pow10(scale - b.scale),
    scale,
  };
}

const plus = (a: Dec, b: Dec): Dec => minus(a, { digits: -b.digits, scale: b.scale });
const max = (a: Dec, b: Dec): Dec => (minus(a, b).digits >= 0n ? a : b);
const isPositive = (a: Dec): boolean => a.digits > 0n;

/** a / b rounded half-even to 8 decimal places, like the API's quantize. */
function divideTo8(a: Dec, b: Dec): Dec {
  const n = a.digits * pow10(b.scale + MAX_DECIMAL_PLACES);
  const d = b.digits * pow10(a.scale);
  const quotient = n / d;
  const twice = (n % d) * 2n;
  const up = twice > d || (twice === d && quotient % 2n !== 0n);
  return { digits: up ? quotient + 1n : quotient, scale: MAX_DECIMAL_PLACES };
}

const ONE: Dec = { digits: 1n, scale: 0 };
const PRICE_ROUNDING_ALLOWANCE = toDec("0.00005");
const UNIT_ROUNDING_ALLOWANCE = toDec("0.0005");
const MIN_TOLERANCE = toDec("0.01");
const OTHER_EVENT_PERCENT_TOLERANCE = toDec("0.02");

/** |q x p - a| <= q x 0.00005 + p x 0.0005 + 0.01, plus 2% of the larger side when loose. */
function amountsAgree(q: Dec, p: Dec, a: Dec, loose: boolean): boolean {
  const expected = times(q, p);
  const diff = minus(expected, a);
  const size: Dec = { digits: diff.digits < 0n ? -diff.digits : diff.digits, scale: diff.scale };
  let tolerance = plus(
    plus(times(q, PRICE_ROUNDING_ALLOWANCE), times(p, UNIT_ROUNDING_ALLOWANCE)),
    MIN_TOLERANCE
  );
  if (loose) {
    tolerance = plus(tolerance, times(OTHER_EVENT_PERCENT_TOLERANCE, max(expected, a)));
  }
  return minus(tolerance, size).digits >= 0n;
}

const PRICED_CASH_VALUE_TYPES = new Set([
  "REDEMPTION",
  "SWITCH_IN",
  "SWITCH_OUT",
  "DIVIDEND_REINVEST",
  "SGB_ISSUE",
  "RSU_VEST",
]);
const UNIT_BASED_TYPES = new Set([
  ...PRICED_CASH_VALUE_TYPES,
  "OPENING_LOT",
  "BUY",
  "SELL",
  "TRANSFER_IN",
  "TRANSFER_OUT",
  "SWITCH_IN_MERGER",
  "SEGREGATION",
]);

/**
 * Live hint for the edit form: the API's own error for this edit, or the price or amount it will
 * work out. It follows `edit_event()` and `validate_event_values()` in
 * src/chavanni/core/ledger/mutations.py step by step; tests/test_frontend_event_edit_helpers.py
 * compares the two on random edits.
 */
export function eventEditHint(
  original: EventFormValues,
  draft: EventFormValues,
  instrumentKind?: string | null
): string | null {
  const changed = editEventChanges(original, draft, instrumentKind);
  if (Object.keys(changed).length === 0) return null;
  // Same order as the API parses numeric fields: quantity, amount, fees, price.
  for (const field of ["quantity", "amount", "fees", "price"] as const) {
    const text = changed[field];
    if (text === undefined) continue;
    const checked = checkPlainDecimal(text, field);
    if (!checked.ok) return checked.error;
  }
  const evType = (draft.event_type || original.event_type).trim().toUpperCase();
  const typeChanged = evType !== original.event_type.trim().toUpperCase();
  const kind = (instrumentKind ?? "").trim().toLowerCase();
  const plan = manualFieldPlan(kind, evType);
  if (kind === "fixed_deposit" || kind === "savings_account") {
    return isPositive(toDec(changed.amount ?? original.amount))
      ? null
      : `Enter a ${instrumentKind === "fixed_deposit" ? "fixed-deposit" : "savings-account"} amount greater than zero.`;
  }
  if (plan.mode === "amount") {
    return null;
  }
  if (plan.mode === "custom_valuation") {
    const qty = toDec(changed.quantity ?? original.quantity);
    if (!isPositive(qty)) {
      return "Enter the number of units this stated value is for. A custom asset is counted in units; for a one-off asset such as a plot, enter 1.";
    }
    return null;
  }
  const isBuySell = evType === "BUY" || evType === "SELL";
  const isCashValue = PRICED_CASH_VALUE_TYPES.has(evType);
  const changedQty = changed.quantity !== undefined;
  const changedPrice = changed.price !== undefined;
  const changedAmount = changed.amount !== undefined;
  const valuesChanged = changedQty || changedPrice || changedAmount;

  const qty = toDec(changed.quantity ?? original.quantity);
  let price = toDec(changed.price ?? original.price);
  let amount = toDec(changed.amount ?? original.amount);
  if (UNIT_BASED_TYPES.has(evType) && !isPositive(qty)) {
    return `The quantity must be greater than zero for ${isBuySell ? "a buy or sell" : evType}.`;
  }

  let derived: "price" | "amount" | null = null;
  if (changedPrice && !changedAmount && (isBuySell || isCashValue)) {
    derived = "amount";
    amount = divideTo8(times(qty, price), ONE);
  } else if (!changedPrice && (changedQty || changedAmount) && isPositive(qty)) {
    // A stored price with a zero amount is refused below, never turned into a zero price.
    if (!(isCashValue && !isPositive(amount) && isPositive(price))) {
      derived = "price";
      price = divideTo8(amount, qty);
    }
  }
  const result = derived === "price" ? price : amount;
  if (derived && result.digits >= pow10(MAX_INTEGER_DIGITS + result.scale)) {
    return `The ${derived} can have at most ${MAX_INTEGER_DIGITS} digits before the decimal point.`;
  }

  if (derived === "amount" && !isPositive(amount) && isPositive(price)) return DERIVED_AMOUNT_ZERO;
  if (isCashValue && (valuesChanged || typeChanged) && isPositive(price) && !isPositive(amount)) {
    return AMOUNT_MISSING;
  }
  if (derived === "price" && !isPositive(price) && isPositive(amount)) return DERIVED_PRICE_ZERO;
  if (isBuySell) {
    if (isPositive(amount) && !isPositive(price)) return PRICE_ZERO_FOR_AMOUNT;
    if (!amountsAgree(qty, price, amount, false)) {
      return typeChanged && !valuesChanged
        ? `Give the amount (or price) too when changing to ${evType}.`
        : BUY_SELL_MISMATCH;
    }
  } else if (
    UNIT_BASED_TYPES.has(evType) &&
    (valuesChanged || typeChanged) &&
    isPositive(price) &&
    isPositive(amount) &&
    !amountsAgree(qty, price, amount, true)
  ) {
    return (
      `The amount doesn't match quantity × price for ${evType} (more than 2% apart). Check the ` +
      "quantity, price and amount so they match the statement; a small difference for stamp " +
      "duty, exit load or rounding is fine."
    );
  }
  if (!derived) return null;
  const value = Number(result.digits) / 10 ** result.scale;
  return `${derived === "price" ? "Price" : "Amount"} will become ${formatRupees(value)}`;
}

/** Confirmation text after saving an edit; a no-op save says "No changes". */
export function eventEditSavedMessage(
  original: EventFormValues,
  draft: EventFormValues,
  eventId: number,
  instrumentName: string,
  instrumentKind?: string | null
): string {
  if (Object.keys(editEventChanges(original, draft, instrumentKind)).length === 0) {
    return "No changes";
  }
  return `Updated transaction #${eventId} (${instrumentName}).`;
}
