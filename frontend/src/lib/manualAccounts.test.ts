import { describe, expect, it } from "vitest";
import {
  chosenAccountId,
  editEventTypesForKind,
  eventTypeForKind,
  eventTypesForKind,
  manualAccountChoices,
} from "./manualAccounts";

const A = "ABCDE1234F";
const B = "QQQQQ1111Q";
const account = (id: number, kind: string, owner_pan: string | null) => ({
  id,
  kind,
  institution: "Broker",
  external_id: `ACC-${id}`,
  owner_pan,
  status: "active",
});
const accounts = [
  account(1, "demat", A),
  account(2, "demat", B),
  account(3, "fixed_income", A),
  account(4, "mf_folio", A),
  account(5, "nps", A),
  account(6, "demat", null),
];
const ids = (pan: string, kind: string) =>
  manualAccountChoices(accounts, pan, kind).map((a) => a.id);

describe("accounts offered in the manual entry form", () => {
  it("lists only this person's accounts that can hold the asset", () => {
    expect(ids(A, "equity")).toEqual([1]);
    expect(ids(A, "mutual_fund")).toEqual([1, 4]);
    expect(ids(A, "epf")).toEqual([3]);
    expect(ids(A, "nps")).toEqual([]);
    expect(ids(B, "equity")).toEqual([2]);
  });

  it("drops the picked account when the person or the asset changes", () => {
    expect(chosenAccountId(accounts, { pan: A, kind: "equity", account_id: "1" })).toBe("1");
    expect(chosenAccountId(accounts, { pan: B, kind: "equity", account_id: "1" })).toBe("");
    expect(chosenAccountId(accounts, { pan: A, kind: "ppf", account_id: "1" })).toBe("");
  });
});


describe("event types offered in the manual entry form", () => {
  it("offers only accepted types for each kind, including withdrawals, stated values and transfers", () => {
    expect(eventTypesForKind("epf")).toEqual([
      "CONTRIBUTION",
      "INTEREST",
      "VALUATION",
      "OPENING_LOT",
      "WITHDRAWAL",
    ]);
    expect(eventTypesForKind("ppf")).toContain("WITHDRAWAL");
    expect(eventTypesForKind("ppf")).toContain("VALUATION");
    expect(eventTypesForKind("ppf")).not.toContain("TRANSFER_IN");
    expect(eventTypesForKind("custom")).toEqual([
      "BUY",
      "SELL",
      "OPENING_LOT",
      "DIVIDEND",
      "VALUATION",
    ]);
    expect(editEventTypesForKind("equity", "BUY")).toEqual([
      "BUY",
      "SELL",
      "OPENING_LOT",
      "DIVIDEND",
      "TRANSFER_IN",
      "TRANSFER_OUT",
      "RSU_VEST",
    ]);
    expect(editEventTypesForKind("etf", "BUY")).toEqual([
      "BUY",
      "SELL",
      "OPENING_LOT",
      "DIVIDEND",
      "TRANSFER_IN",
      "TRANSFER_OUT",
    ]);
    expect(editEventTypesForKind("mutual_fund", "BUY")).toEqual([
      "BUY",
      "SELL",
      "OPENING_LOT",
      "DIVIDEND",
      "TRANSFER_IN",
      "TRANSFER_OUT",
      "SWITCH_IN",
      "SWITCH_IN_MERGER",
      "SWITCH_OUT",
      "REDEMPTION",
      "DIVIDEND_REINVEST",
      "SEGREGATION",
    ]);
    expect(editEventTypesForKind("sgb", "SGB_ISSUE")).toEqual([
      "SGB_ISSUE",
      "BUY",
      "SELL",
      "OPENING_LOT",
      "INTEREST",
      "TRANSFER_IN",
      "TRANSFER_OUT",
      "REDEMPTION",
    ]);
    expect(editEventTypesForKind("epf", "CONTRIBUTION")).toEqual([
      "CONTRIBUTION",
      "INTEREST",
      "VALUATION",
      "OPENING_LOT",
      "WITHDRAWAL",
    ]);
    expect(editEventTypesForKind("ppf", "CONTRIBUTION")).toEqual([
      "CONTRIBUTION",
      "INTEREST",
      "VALUATION",
      "OPENING_LOT",
      "WITHDRAWAL",
    ]);
    expect(editEventTypesForKind("fixed_deposit", "CONTRIBUTION")).toEqual([
      "CONTRIBUTION",
      "INTEREST",
      "WITHDRAWAL",
    ]);
    // Fixed deposit keeps a legacy or summary row's currentType visible instead of dropping it.
    expect(editEventTypesForKind("fixed_deposit", "VALUATION")).toEqual([
      "CONTRIBUTION",
      "INTEREST",
      "WITHDRAWAL",
      "VALUATION",
    ]);
    expect(editEventTypesForKind("custom", "BUY")).toEqual([
      "BUY",
      "SELL",
      "OPENING_LOT",
      "DIVIDEND",
      "VALUATION",
      "TRANSFER_IN",
      "TRANSFER_OUT",
    ]);
    expect(editEventTypesForKind("nps", "BUY")).toEqual(["BUY"]);
    // Existing NPS transfer rows still keep their own currentType via fallback.
    expect(editEventTypesForKind("nps", "TRANSFER_OUT")).toEqual(["BUY", "TRANSFER_OUT"]);
    expect(editEventTypesForKind("equity", "BUY")).not.toContain("VALUATION");
    expect(editEventTypesForKind("epf", "VALUATION")).toContain("VALUATION");
    expect(editEventTypesForKind("equity", "OPENING_LOT", undefined, true)).toEqual(["OPENING_LOT"]);
    expect(editEventTypesForKind("epf", "BUY")).not.toContain("DIVIDEND");
    expect(editEventTypesForKind("epf", "BUY")).toContain("BUY");
    expect(editEventTypesForKind("custom", "BUY")).toContain("TRANSFER_IN");
    expect(editEventTypesForKind("custom", "BUY")).toContain("TRANSFER_OUT");
    expect(editEventTypesForKind("epf", "TRANSFER_OUT")).toContain("TRANSFER_OUT");
    expect(eventTypesForKind("equity")).toContain("TRANSFER_IN");
    expect(eventTypesForKind("equity")).toContain("TRANSFER_OUT");
    expect(eventTypesForKind("equity")).not.toContain("VALUATION");
    expect(eventTypeForKind("custom", "BUY")).toBe("BUY");
    expect(eventTypeForKind("custom", "VALUATION")).toBe("VALUATION");
    expect(eventTypeForKind("custom", "DIVIDEND")).toBe("DIVIDEND");
  });
});
