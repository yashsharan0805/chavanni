import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { components } from "../../api/schema";
import { HoldingEventEditForm } from "./HoldingEventEditForm";

type HoldingDetailResponse = components["schemas"]["HoldingDetailResponse"];
type EventFormValues = Parameters<typeof HoldingEventEditForm>[0]["evDraft"];

const baseEvent = {
  id: 5,
  event_type: "BUY",
  trade_date: "2026-4-10",
  quantity: "10",
  price: "100",
  amount: "1000",
  fees: "0",
  instrument_name: "Made Up Ltd",
};

function detailWithPrice(price: string): HoldingDetailResponse {
  return {
    holding: { kind: "equity" },
    events: [{ ...baseEvent, price, amount: String(10 * Number(price)) }],
  } as unknown as HoldingDetailResponse;
}

describe("HoldingEventEditForm retry after a refresh", () => {
  it("sends the same change payload again when the refreshed row already shows it", async () => {
    const onEditEvent = vi
      .fn()
      .mockRejectedValueOnce(new Error("Chavanni can't be reached."))
      .mockResolvedValueOnce(undefined);
    const draft: EventFormValues = {
      event_type: "BUY",
      trade_date: "2026-4-10",
      quantity: "10",
      price: "105",
      amount: "1050",
      fees: "0",
      employee_amount: "",
      employer_amount: "",
      taxable_corpus: "",
    };
    const props = {
      detail: detailWithPrice("100"),
      editingEvId: 5 as number | null,
      evDraft: draft,
      setEvDraft: vi.fn(),
      mutBusy: false,
      setMutBusy: vi.fn(),
      setMutErr: vi.fn(),
      editShortfall: null,
      setEditShortfall: vi.fn(),
      onEditEvent,
      setEditingEvId: vi.fn(),
    };
    const view = render(<HoldingEventEditForm {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onEditEvent).toHaveBeenCalledTimes(1));
    // A data refresh puts the already-saved value on the row while the form stays open.
    view.rerender(<HoldingEventEditForm {...props} detail={detailWithPrice("105")} />);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onEditEvent).toHaveBeenCalledTimes(2));
    const first = onEditEvent.mock.calls[0][1] as Record<string, unknown>;
    const second = onEditEvent.mock.calls[1][1] as Record<string, unknown>;
    expect(second.price).toBe("105");
    expect(second.amount).toBe("1050");
    expect(second.save_key).toBe(first.save_key);
  });
});

function makeProps(
  kind: string,
  event: Record<string, unknown>,
  draftOverrides: Partial<EventFormValues> = {},
  onEditEvent = vi.fn().mockResolvedValue(undefined)
) {
  const fullEvent = { ...baseEvent, ...event };
  const draft: EventFormValues = {
    event_type: String(fullEvent.event_type),
    trade_date: String(fullEvent.trade_date),
    quantity: String(fullEvent.quantity),
    price: String(fullEvent.price),
    amount: String(fullEvent.amount),
    fees: String(fullEvent.fees),
    employee_amount: "",
    employer_amount: "",
    taxable_corpus: "",
    ...draftOverrides,
  };
  return {
    onEditEvent,
    props: {
      detail: {
        holding: { kind },
        events: [fullEvent],
      } as unknown as HoldingDetailResponse,
      editingEvId: Number(fullEvent.id) as number | null,
      evDraft: draft,
      setEvDraft: vi.fn(),
      mutBusy: false,
      setMutBusy: vi.fn(),
      setMutErr: vi.fn(),
      editShortfall: null,
      setEditShortfall: vi.fn(),
      onEditEvent,
      setEditingEvId: vi.fn(),
    },
  };
}

describe("HoldingEventEditForm field plan and event types (#233)", () => {
  it.each([
    { kind: "epf", event_type: "CONTRIBUTION", units: false, price: false, fees: false, amountLabel: "Contribution amount (₹)" },
    { kind: "epf", event_type: "INTEREST", units: false, price: false, fees: false, amountLabel: "Interest amount (₹)" },
    { kind: "epf", event_type: "WITHDRAWAL", units: false, price: false, fees: false, amountLabel: "Withdrawal amount (₹)" },
    { kind: "epf", event_type: "VALUATION", units: false, price: false, fees: false, amountLabel: "Current value / balance (₹)" },
    { kind: "epf", event_type: "OPENING_LOT", units: false, price: false, fees: false, amountLabel: "Opening balance (₹)" },
    { kind: "ppf", event_type: "CONTRIBUTION", units: false, price: false, fees: false, amountLabel: "Contribution amount (₹)" },
    { kind: "fixed_deposit", event_type: "INTEREST", units: false, price: false, fees: false, amountLabel: "Interest credited to the deposit (₹)" },
    { kind: "equity", event_type: "DIVIDEND", units: false, price: false, fees: false, amountLabel: "Dividend amount (₹)" },
    { kind: "sgb", event_type: "INTEREST", units: false, price: false, fees: false, amountLabel: "Interest amount (₹)" },
    { kind: "custom", event_type: "VALUATION", units: true, price: false, fees: false, amountLabel: "Stated value (₹)" },
    { kind: "custom", event_type: "BUY", units: true, price: true, fees: true, amountLabel: "Amount" },
    { kind: "equity", event_type: "BUY", units: true, price: true, fees: true, amountLabel: "Amount" },
    { kind: "mutual_fund", event_type: "SWITCH_IN", units: true, price: true, fees: true, amountLabel: "Amount" },
    { kind: "sgb", event_type: "SGB_ISSUE", units: true, price: true, fees: true, amountLabel: "Amount" },
    { kind: "nps", event_type: "BUY", units: true, price: true, fees: true, amountLabel: "Amount" },
  ])(
    "shows exact fields for $kind $event_type",
    ({ kind, event_type, units, price, fees, amountLabel }) => {
      const { props } = makeProps(kind, { event_type, quantity: "1", price: "1", amount: "1000" });
      render(<HoldingEventEditForm {...props} />);
      expect(Boolean(screen.queryByLabelText("Units"))).toBe(units);
      expect(Boolean(screen.queryByLabelText("Price"))).toBe(price);
      expect(Boolean(screen.queryByLabelText("Fees"))).toBe(fees);
      expect(screen.getByLabelText(amountLabel)).toBeTruthy();
    }
  );

  it("never shows synthetic price hints for amount-only or custom valuation edits", () => {
    for (const [kind, event_type] of [
      ["epf", "CONTRIBUTION"],
      ["epf", "OPENING_LOT"],
      ["ppf", "INTEREST"],
      ["fixed_deposit", "CONTRIBUTION"],
      ["equity", "DIVIDEND"],
      ["sgb", "INTEREST"],
      ["custom", "VALUATION"],
    ] as const) {
      const { props } = makeProps(
        kind,
        { event_type, quantity: "1", price: "1", amount: "1000" },
        { amount: "2500" }
      );
      const { unmount } = render(<HoldingEventEditForm {...props} />);
      expect(screen.queryByText(/Price will become/)).toBeNull();
      unmount();
    }
  });

  it("omits hidden price, quantity and fees when saving amount-only or custom valuation edits", async () => {
    const epf = makeProps(
      "epf",
      { event_type: "CONTRIBUTION", quantity: "1", price: "1", amount: "1000", fees: "0" },
      { quantity: "9", price: "999", amount: "2500", fees: "5" }
    );
    const { unmount } = render(<HoldingEventEditForm {...epf.props} />);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(epf.onEditEvent).toHaveBeenCalledTimes(1));
    expect(epf.onEditEvent.mock.calls[0][1]).toMatchObject({ amount: "2500" });
    expect(epf.onEditEvent.mock.calls[0][1]).not.toHaveProperty("price");
    expect(epf.onEditEvent.mock.calls[0][1]).not.toHaveProperty("quantity");
    expect(epf.onEditEvent.mock.calls[0][1]).not.toHaveProperty("fees");
    unmount();

    const customVal = makeProps(
      "custom",
      { event_type: "VALUATION", quantity: "2", price: "500", amount: "1000", fees: "0" },
      { quantity: "3", price: "999", amount: "1800", fees: "10" }
    );
    render(<HoldingEventEditForm {...customVal.props} />);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(customVal.onEditEvent).toHaveBeenCalledTimes(1));
    expect(customVal.onEditEvent.mock.calls[0][1]).toMatchObject({
      quantity: "3",
      amount: "1800",
    });
    expect(customVal.onEditEvent.mock.calls[0][1]).not.toHaveProperty("price");
    expect(customVal.onEditEvent.mock.calls[0][1]).not.toHaveProperty("fees");
  });

  it("keeps legacy currentType in fixed_deposit dropdown even after switching draft type away", async () => {
    const fd = makeProps(
      "fixed_deposit",
      {
        event_type: "VALUATION",
        quantity: "1",
        price: "1",
        amount: "50000",
      },
      { event_type: "CONTRIBUTION" }
    );
    render(<HoldingEventEditForm {...fd.props} />);
    await userEvent.click(screen.getByLabelText("Event type"));
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(options).toEqual(["CONTRIBUTION", "INTEREST", "WITHDRAWAL", "VALUATION"]);
  });

  it("ignores and strips stale hidden fields when switching event types", async () => {
    const epf = makeProps(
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
      {
        event_type: "INTEREST",
        employee_amount: "invalid",
        employer_amount: "4000",
        taxable_corpus: "invalid",
      }
    );
    const { unmount } = render(<HoldingEventEditForm {...epf.props} />);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(epf.onEditEvent).toHaveBeenCalledTimes(1));
    expect(epf.onEditEvent.mock.calls[0][1]).toMatchObject({ event_type: "INTEREST" });
    expect(epf.onEditEvent.mock.calls[0][1]).not.toHaveProperty("employee_amount");
    expect(epf.onEditEvent.mock.calls[0][1]).not.toHaveProperty("employer_amount");
    expect(epf.onEditEvent.mock.calls[0][1]).not.toHaveProperty("taxable_corpus");
    unmount();

    const buyToDiv = makeProps(
      "equity",
      { event_type: "BUY", quantity: "10", price: "100", amount: "1000", fees: "25" },
      { event_type: "DIVIDEND", price: "", quantity: "abc", fees: "bad" }
    );
    render(<HoldingEventEditForm {...buyToDiv.props} />);
    expect(screen.queryByText(/must be a number/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(buyToDiv.onEditEvent).toHaveBeenCalledTimes(1));
    expect(buyToDiv.onEditEvent.mock.calls[0][1]).toMatchObject({ event_type: "DIVIDEND" });
    expect(buyToDiv.onEditEvent.mock.calls[0][1]).not.toHaveProperty("price");
    expect(buyToDiv.onEditEvent.mock.calls[0][1]).not.toHaveProperty("quantity");
    expect(buyToDiv.onEditEvent.mock.calls[0][1]).not.toHaveProperty("fees");
  });
});
