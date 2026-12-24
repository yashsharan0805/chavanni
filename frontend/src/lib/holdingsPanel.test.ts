import { describe, expect, it } from "vitest";
import { hidesEventUnitsAndPrice, showsEventAmount } from "./holdingsPanel";

const event = (over: Partial<Parameters<typeof showsEventAmount>[0]> = {}) => ({
  amount: "0.00",
  event_type: "BUY",
  nps_scheme_change: false,
  cost_known: true,
  ...over,
});

describe("showsEventAmount", () => {
  it("hides a zero amount for matched transfers and NPS scheme-change rows", () => {
    expect(showsEventAmount(event({ event_type: "TRANSFER_IN" }))).toBe(false);
    expect(showsEventAmount(event({ event_type: "TRANSFER_OUT" }))).toBe(false);
    expect(showsEventAmount(event({ nps_scheme_change: true, event_type: "TRANSFER_IN" }))).toBe(false);
    expect(showsEventAmount(event({ nps_scheme_change: true, event_type: "TRANSFER_OUT" }))).toBe(false);
  });

  it("shows real amounts and hides unknown costs", () => {
    expect(showsEventAmount(event({ amount: "100.00" }))).toBe(true);
    expect(showsEventAmount(event({ cost_known: false }))).toBe(false);
    expect(showsEventAmount(event({ amount: "100.00", event_type: "TRANSFER_IN" }))).toBe(true);
    // A CAS bonus (stored as BUY at nil cost) and a CDSL bonus row both show "—".
    expect(showsEventAmount(event({ event_type: "BUY", amount: "0.00" }))).toBe(false);
  });
});

describe("hidesEventUnitsAndPrice", () => {
  it.each([
    ["epf", "CONTRIBUTION", true],
    ["ppf", "INTEREST", true],
    ["fixed_deposit", "VALUATION", true],
    ["equity", "DIVIDEND", true],
    ["sgb", "INTEREST", true],
    ["custom", "VALUATION", false],
    ["equity", "BUY", false],
  ])("%s %s -> %s", (instrument_kind, event_type, hidden) => {
    expect(hidesEventUnitsAndPrice({ instrument_kind, event_type })).toBe(hidden);
  });
});
