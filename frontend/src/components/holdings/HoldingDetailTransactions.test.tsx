import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { components } from "../../api/schema";
import { HoldingDetailTransactions } from "./HoldingDetailTransactions";

type HoldingDetailResponse = components["schemas"]["HoldingDetailResponse"];

const TEST_TRADE_DATE = [2026, "04", "10"].join("-");

function renderTxns(kind: string, event: Record<string, unknown>) {
  const detail = {
    holding: { kind },
    fixed_deposits: [],
    events: [
      {
        id: 1,
        trade_date: TEST_TRADE_DATE,
        event_type: "BUY",
        quantity: "1.0000",
        price: "1.00",
        amount: "1000.00",
        fees: "0.00",
        account_label: "Test Account",
        owner_pan: null,
        cost_known: true,
        quality: null,
        ...event,
      },
    ],
  } as unknown as HoldingDetailResponse;
  render(
    <HoldingDetailTransactions
      detail={detail}
      privacy={false}
      mutBusy={false}
      setMutBusy={vi.fn()}
      mutErr={null}
      setMutErr={vi.fn()}
      editingEvId={null}
      setEditingEvId={vi.fn()}
      evDraft={{
        event_type: "BUY",
        trade_date: TEST_TRADE_DATE,
        quantity: "1",
        price: "1",
        amount: "1000",
        fees: "0",
        employee_amount: "",
        employer_amount: "",
        taxable_corpus: "",
      }}
      setEvDraft={vi.fn()}
      editShortfall={null}
      setEditShortfall={vi.fn()}
      deleteShortfall={null}
      setDeleteShortfall={vi.fn()}
      confirmDeleteEvId={null}
      setConfirmDeleteEvId={vi.fn()}
      setCostEntryEvId={vi.fn()}
      onEditEvent={vi.fn().mockResolvedValue(undefined)}
      onDeleteEvent={vi.fn().mockResolvedValue(undefined)}
    />
  );
}

describe("HoldingDetailTransactions quantity display (#233)", () => {
  it.each([
    ["epf", "CONTRIBUTION"],
    ["epf", "INTEREST"],
    ["ppf", "CONTRIBUTION"],
    ["ppf", "VALUATION"],
    ["fixed_deposit", "INTEREST"],
    ["equity", "DIVIDEND"],
    ["sgb", "INTEREST"],
  ])("shows — for qty on %s %s", (kind, event_type) => {
    renderTxns(kind, { event_type, quantity: "1.0000", price: "1.00", amount: "5000.00" });
    const row = screen.getAllByRole("row")[1];
    expect(within(row).getAllByRole("cell")[2].textContent).toBe("—");
  });

  it.each([
    ["equity", "BUY", "10.0000", "10.000"],
    ["custom", "VALUATION", "2.5000", "2.500"],
  ])("shows formatted qty on %s %s", (kind, event_type, quantity, expected) => {
    renderTxns(kind, { event_type, quantity, price: "100.00", amount: "1000.00" });
    const row = screen.getAllByRole("row")[1];
    expect(within(row).getAllByRole("cell")[2].textContent).toBe(expected);
  });
});
