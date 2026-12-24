import { render, renderHook } from "@testing-library/react";
import type { CellContext } from "@tanstack/react-table";
import { describe, expect, it, vi } from "vitest";
import type { components } from "../api/schema";
import { useHoldingsEvents } from "./useHoldingsEvents";

type RecentEventDto = components["schemas"]["RecentEventDto"];

function cellText(kind: string, eventType: string, columnId: "quantity" | "price", extra = {}) {
  const row = {
    id: 1,
    trade_date: [2026, "04", "10"].join("-"),
    event_type: eventType,
    instrument_name: "Test Holding",
    instrument_kind: kind,
    account_label: "Test Account",
    owner_pan: null,
    quantity: "1.0000",
    price: "1.00",
    amount: "5000.00",
    fees: "0.00",
    source_kind: "manual",
    cost_known: true,
    quality: null,
    ...extra,
  } as unknown as RecentEventDto;
  const { result } = renderHook(() =>
    useHoldingsEvents({
      events: [row],
      subTab: "events",
      privacy: false,
      scopeKey: "all",
      onDeleteEvent: vi.fn().mockResolvedValue(undefined),
    })
  );
  const col = result.current.eventColumns.find((c) => c.id === columnId);
  if (!col || typeof col.cell !== "function") {
    throw new Error(`Column ${columnId} missing cell renderer`);
  }
  const rendered = col.cell({ row: { original: row } } as CellContext<RecentEventDto, unknown>);
  const { container } = render(<>{rendered}</>);
  return container.textContent?.trim();
}

describe("useHoldingsEvents units and price display (#233)", () => {
  it.each([
    ["epf", "CONTRIBUTION"],
    ["epf", "OPENING_LOT"],
    ["ppf", "INTEREST"],
    ["fixed_deposit", "CONTRIBUTION"],
    ["equity", "DIVIDEND"],
    ["sgb", "INTEREST"],
  ])("shows — for Units and Price on %s %s", (kind, eventType) => {
    expect(cellText(kind, eventType, "quantity")).toBe("—");
    expect(cellText(kind, eventType, "price")).toBe("—");
  });

  it("shows formatted Units and Price for unit-based and custom valuation rows", () => {
    expect(cellText("equity", "BUY", "quantity", { quantity: "10.0000", price: "250.00" })).toBe("10.0000");
    expect(cellText("equity", "BUY", "price", { quantity: "10.0000", price: "250.00" })).toContain("250.00");
    expect(cellText("custom", "VALUATION", "quantity", { quantity: "2.0000", price: "1500.00" })).toBe("2.0000");
    expect(cellText("custom", "VALUATION", "price", { quantity: "2.0000", price: "1500.00" })).toContain("1,500.00");
  });
});
