import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { HoldingsEventsState } from "../../hooks/useHoldingsEvents";
import { HoldingsEventEditForm } from "./HoldingsEventEditForm";

function makeState(
  kind: string,
  event: Record<string, unknown>,
  draftOverrides: Partial<HoldingsEventsState["editDraft"]> = {}
) {
  const editingEv = {
    id: 12,
    instrument_name: "Test Holding",
    instrument_kind: kind,
    event_type: "BUY",
    trade_date: [2026, "04", "10"].join("-"),
    quantity: "1",
    price: "1",
    amount: "1000",
    fees: "0",
    statement_units: null,
    employee_amount: null,
    employer_amount: null,
    taxable_corpus: null,
    quality: null,
    ...event,
  };
  const editDraft: HoldingsEventsState["editDraft"] = {
    event_type: String(editingEv.event_type),
    trade_date: String(editingEv.trade_date),
    quantity: String(editingEv.quantity),
    price: String(editingEv.price),
    amount: String(editingEv.amount),
    fees: String(editingEv.fees),
    employee_amount: "",
    employer_amount: "",
    taxable_corpus: "",
    ...draftOverrides,
  };
  return {
    editingEv,
    editDraft,
    setEditDraft: vi.fn(),
    editHint: null,
    editShortfall: null,
    setEditShortfall: vi.fn(),
    actionBusy: false,
    setActionBusy: vi.fn(),
    setActionErr: vi.fn(),
    setActionMsg: vi.fn(),
    setEditingEv: vi.fn(),
  } as unknown as HoldingsEventsState;
}

describe("HoldingsEventEditForm field plan and event types (#233)", () => {
  it.each([
    { kind: "epf", event_type: "CONTRIBUTION", units: false, price: false, fees: false, amountLabel: "Contribution amount (₹)" },
    { kind: "ppf", event_type: "INTEREST", units: false, price: false, fees: false, amountLabel: "Interest amount (₹)" },
    { kind: "fixed_deposit", event_type: "WITHDRAWAL", units: false, price: false, fees: false, amountLabel: "Withdrawal amount (₹)" },
    { kind: "equity", event_type: "DIVIDEND", units: false, price: false, fees: false, amountLabel: "Dividend amount (₹)" },
    { kind: "sgb", event_type: "INTEREST", units: false, price: false, fees: false, amountLabel: "Interest amount (₹)" },
    { kind: "custom", event_type: "VALUATION", units: true, price: false, fees: false, amountLabel: "Stated value (₹)" },
    { kind: "equity", event_type: "BUY", units: true, price: true, fees: true, amountLabel: "Amount" },
    { kind: "nps", event_type: "BUY", units: true, price: true, fees: true, amountLabel: "Amount" },
  ])(
    "shows exact fields for $kind $event_type",
    ({ kind, event_type, units, price, fees, amountLabel }) => {
      render(
        <HoldingsEventEditForm
          ev={makeState(kind, { event_type })}
          onEditEvent={vi.fn().mockResolvedValue(undefined)}
        />
      );
      expect(Boolean(screen.queryByLabelText("Units"))).toBe(units);
      expect(Boolean(screen.queryByLabelText("Price"))).toBe(price);
      expect(Boolean(screen.queryByLabelText("Fees"))).toBe(fees);
      expect(screen.getByLabelText(amountLabel)).toBeTruthy();
    }
  );

  it.each([
    { cost_known: true, acquired_known: true, state: "exact", shown: false },
    { cost_known: true, acquired_known: true, state: "estimated", shown: false },
    { cost_known: false, acquired_known: true, state: "unknown", shown: true },
    { cost_known: true, acquired_known: false, state: "unknown", shown: true },
  ])(
    "shows the not-known notice only for an unknown cost or date ($state, $cost_known, $acquired_known)",
    ({ cost_known, acquired_known, state, shown }) => {
      const reasons = state === "exact" ? [] : [{ label: "Reason", note: "Why" }];
      render(
        <HoldingsEventEditForm
          ev={makeState("equity", {
            cost_known,
            acquired_known,
            quality: { state, label: state, reasons },
          })}
          onEditEvent={vi.fn().mockResolvedValue(undefined)}
        />
      );
      expect(Boolean(screen.queryByText(/does not mark it as known/))).toBe(shown);
    }
  );

  it("strips hidden fields on submit for amount-only and custom valuation rows", async () => {
    const onEditEvent = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(
      <HoldingsEventEditForm
        ev={makeState(
          "sgb",
          { event_type: "INTEREST", quantity: "1", price: "1", amount: "250", fees: "0" },
          { quantity: "9", price: "500", amount: "300", fees: "2" }
        )}
        onEditEvent={onEditEvent}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onEditEvent).toHaveBeenCalledTimes(1));
    expect(onEditEvent.mock.calls[0][1]).toMatchObject({ amount: "300" });
    expect(onEditEvent.mock.calls[0][1]).not.toHaveProperty("price");
    expect(onEditEvent.mock.calls[0][1]).not.toHaveProperty("quantity");
    expect(onEditEvent.mock.calls[0][1]).not.toHaveProperty("fees");
    unmount();

    const onCustomEdit = vi.fn().mockResolvedValue(undefined);
    render(
      <HoldingsEventEditForm
        ev={makeState(
          "custom",
          { event_type: "VALUATION", quantity: "2", price: "500", amount: "1000", fees: "0" },
          { quantity: "4", price: "777", amount: "2400", fees: "9" }
        )}
        onEditEvent={onCustomEdit}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onCustomEdit).toHaveBeenCalledTimes(1));
    expect(onCustomEdit.mock.calls[0][1]).toMatchObject({ quantity: "4", amount: "2400" });
    expect(onCustomEdit.mock.calls[0][1]).not.toHaveProperty("price");
    expect(onCustomEdit.mock.calls[0][1]).not.toHaveProperty("fees");
  });

  it("keeps legacy currentType for fixed_deposit even when draft type switches away", async () => {
    render(
      <HoldingsEventEditForm
        ev={makeState(
          "fixed_deposit",
          { event_type: "OPENING_LOT" },
          { event_type: "CONTRIBUTION" }
        )}
        onEditEvent={vi.fn().mockResolvedValue(undefined)}
      />
    );
    await userEvent.click(screen.getByLabelText("Event type"));
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(options).toEqual(["CONTRIBUTION", "INTEREST", "WITHDRAWAL", "OPENING_LOT"]);
  });

  it("strips hidden EPF and cleared price fields when switching event types", async () => {
    const onEditEvent = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(
      <HoldingsEventEditForm
        ev={makeState(
          "epf",
          {
            event_type: "CONTRIBUTION",
            quantity: "1",
            price: "1",
            amount: "10000",
            fees: "0",
            employee_amount: "6000",
            employer_amount: "4000",
          },
          { event_type: "INTEREST", employee_amount: "bad", employer_amount: "bad" }
        )}
        onEditEvent={onEditEvent}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onEditEvent).toHaveBeenCalledTimes(1));
    expect(onEditEvent.mock.calls[0][1]).toMatchObject({ event_type: "INTEREST" });
    expect(onEditEvent.mock.calls[0][1]).not.toHaveProperty("employee_amount");
    expect(onEditEvent.mock.calls[0][1]).not.toHaveProperty("employer_amount");
    unmount();

    const onBuyToDiv = vi.fn().mockResolvedValue(undefined);
    render(
      <HoldingsEventEditForm
        ev={makeState(
          "equity",
          { event_type: "BUY", quantity: "10", price: "100", amount: "1000", fees: "25" },
          { event_type: "DIVIDEND", price: "", quantity: "10" }
        )}
        onEditEvent={onBuyToDiv}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onBuyToDiv).toHaveBeenCalledTimes(1));
    expect(onBuyToDiv.mock.calls[0][1]).toMatchObject({ event_type: "DIVIDEND" });
    expect(onBuyToDiv.mock.calls[0][1]).not.toHaveProperty("price");
    expect(onBuyToDiv.mock.calls[0][1]).not.toHaveProperty("quantity");
    expect(onBuyToDiv.mock.calls[0][1]).not.toHaveProperty("fees");
  });
});
