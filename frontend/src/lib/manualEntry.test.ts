import { describe, expect, it } from "vitest";
import {
  manualFieldPlan,
  showsInstrumentIdentifiers,
  submittedPrice,
  submittedQuantity,
  supportsCatalogSearch,
} from "./manualEntry";

describe("manualEntry field rules", () => {
  it("limits catalog search to market kinds", () => {
    for (const kind of ["equity", "etf", "mutual_fund", "sgb"]) {
      expect(supportsCatalogSearch(kind)).toBe(true);
    }
    for (const kind of ["epf", "ppf", "fixed_deposit", "custom"]) {
      expect(supportsCatalogSearch(kind)).toBe(false);
    }
  });

  it("hides identifiers for balance-based holdings", () => {
    expect(showsInstrumentIdentifiers("epf")).toBe(false);
    expect(showsInstrumentIdentifiers("ppf")).toBe(false);
    expect(showsInstrumentIdentifiers("fixed_deposit")).toBe(false);
    expect(showsInstrumentIdentifiers("custom")).toBe(true);
    expect(showsInstrumentIdentifiers("equity")).toBe(true);
  });

  it("uses amount-only fields for EPF/PPF and cash events", () => {
    expect(manualFieldPlan("epf", "CONTRIBUTION")).toMatchObject({
      mode: "amount",
      showQuantity: false,
      showPrice: false,
      amountLabel: "Contribution amount (₹)",
      amountRequired: true,
    });
    expect(manualFieldPlan("epf", "OPENING_LOT")).toMatchObject({
      mode: "amount",
      amountLabel: "Opening balance (₹)",
    });
    expect(manualFieldPlan("ppf", "VALUATION")).toMatchObject({
      mode: "amount",
      amountLabel: "Current value / balance (₹)",
    });
    expect(manualFieldPlan("fixed_deposit", "INTEREST")).toMatchObject({
      mode: "amount",
      showQuantity: false,
      showPrice: false,
      amountLabel: "Interest credited to the deposit (₹)",
    });
    expect(manualFieldPlan("sgb", "INTEREST")).toMatchObject({
      mode: "amount",
      amountLabel: "Interest amount (₹)",
    });
    expect(manualFieldPlan("equity", "DIVIDEND")).toMatchObject({
      mode: "amount",
      amountLabel: "Dividend amount (₹)",
    });
  });

  it("keeps units and a stated value for custom valuations", () => {
    expect(manualFieldPlan("custom", "VALUATION")).toMatchObject({
      mode: "custom_valuation",
      showQuantity: true,
      showPrice: false,
      quantityLabel: "Units",
      amountLabel: "Stated value (₹)",
      amountRequired: true,
      showComputedTotal: false,
    });
  });

  it("requires an explicit amount for custom unit events and defaults hidden fields", () => {
    const customBuy = manualFieldPlan("custom", "BUY");
    expect(customBuy).toMatchObject({
      mode: "units",
      showQuantity: true,
      showPrice: true,
      amountRequired: true,
      showComputedTotal: false,
    });
    const equityBuy = manualFieldPlan("equity", "BUY");
    expect(equityBuy).toMatchObject({
      mode: "units",
      amountRequired: false,
      showComputedTotal: true,
    });
    expect(submittedQuantity(manualFieldPlan("epf", "CONTRIBUTION"), "7")).toBe("1");
    expect(submittedPrice(manualFieldPlan("epf", "CONTRIBUTION"), "epf", "CONTRIBUTION", "500", "")).toBe("1");
    expect(
      submittedPrice(manualFieldPlan("epf", "OPENING_LOT"), "epf", "OPENING_LOT", "300000", "")
    ).toBe("300000");
    expect(
      submittedPrice(manualFieldPlan("ppf", "OPENING_LOT"), "ppf", "OPENING_LOT", "250000", "")
    ).toBe("250000");
  });
});
