import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { components } from "../api/schema";
import type { HoldingsSubTab } from "../lib/holdingsPanel";
import { HoldingsPage } from "./HoldingsPage";
import { pickOption } from "../test/select";

type HoldingDto = components["schemas"]["HoldingDto"];

const exact = { state: "exact", reasons: [] };
const holding = (id: number, name: string, gain: string) =>
  ({
    instrument_id: id,
    name,
    isin: null,
    ticker: null,
    kind: "stock",
    units: "10",
    cost_basis: "1000",
    market_value: String(1000 + Number(gain)),
    unrealized_gain: gain,
    quality: exact,
  }) as unknown as HoldingDto;

const page = (
  holdings: HoldingDto[],
  {
    lots = [],
    events = [],
    accounts = [],
    bucket = "all",
  }: {
    lots?: components["schemas"]["LotDto"][];
    events?: components["schemas"]["RecentEventDto"][];
    accounts?: components["schemas"]["AccountDto"][];
    bucket?: string;
  } = {}
) => {
  const done = vi.fn().mockResolvedValue(undefined);
  function TestPage() {
    const [subTab, setSubTab] = useState<HoldingsSubTab>("positions");
    return (
      <HoldingsPage
        holdings={holdings}
        lots={lots}
        events={events}
        unmatchedSales={[]}
        accounts={accounts}
        bucket={bucket}
        subTab={subTab}
        onSelectSubTab={setSubTab}
        privacy={false}
        onSelectInstrument={vi.fn()}
        onOpenManualPanel={vi.fn()}
        onOpenInbox={vi.fn()}
        onAddSavings={vi.fn()}
        onEditEvent={done}
        onDeleteEvent={done}
        onBulkDeleteEvents={done}
        onRemoveInstrument={done}
      />
    );
  }
  return render(<TestPage />);
};

describe("HoldingsPage positions", () => {
  it("shows the NPS panel only under the All and NPS asset filters", () => {
    const { unmount } = page([]);
    expect(screen.getByRole("region", { name: "NPS holdings" })).toBeTruthy();
    unmount();

    const mutual = page([], { bucket: "mutual_funds" });
    expect(screen.queryByRole("region", { name: "NPS holdings" })).toBeNull();
    mutual.unmount();

    const fixed = page([], { bucket: "fixed_gold" });
    expect(screen.queryByRole("region", { name: "NPS holdings" })).toBeNull();
    fixed.unmount();

    page([], { bucket: "nps" });
    expect(screen.getByRole("region", { name: "NPS holdings" })).toBeTruthy();
  });

  it("shows the owner next to same-named accounts in open lots and ledger events", () => {
    const lot = (lotId: number, accountId: number, ownerPan: string) =>
      ({
        lot_id: lotId,
        account_id: accountId,
        account_label: "Manual · HOME-1",
        owner_pan: ownerPan,
        instrument_id: 1,
        instrument_name: "Winner Ltd",
        isin: null,
        kind: "equity",
        acq_date: "2026/04/10",
        event_type: "BUY",
        original_units: "10",
        remaining_units: "10",
        unit_cost: "100",
        remaining_cost: "1000",
        remaining_fees: "0",
        holding_days: 10,
        term_status: "STCG",
        market_value: "1200",
        unrealized_gain: "200",
        quality: exact,
      }) as unknown as components["schemas"]["LotDto"];
    const event = (id: number, ownerPan: string) =>
      ({
        id,
        trade_date: "2026/04/10",
        event_type: "BUY",
        instrument_id: 1,
        instrument_name: "Winner Ltd",
        account_label: "Manual · HOME-1",
        owner_pan: ownerPan,
        quantity: "10",
        price: "100",
        amount: "1000",
        fees: "0",
        source_kind: "manual",
        quality: exact,
      }) as unknown as components["schemas"]["RecentEventDto"];
    page([], {
      lots: [lot(1, 1, "ABCDE1234F"), lot(2, 2, "QQQQQ1111Q")],
      events: [event(1, "ABCDE1234F"), event(2, "QQQQQ1111Q")],
    });
    fireEvent.click(screen.getByRole("tab", { name: /Open lots/ }));
    expect(screen.getByText("Manual · HOME-1 (••••••234F)")).toBeTruthy();
    expect(screen.getByText("Manual · HOME-1 (••••••111Q)")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Ledger events/ }));
    expect(screen.getByText("Manual · HOME-1 (••••••234F)")).toBeTruthy();
    expect(screen.getByText("Manual · HOME-1 (••••••111Q)")).toBeTruthy();
  });

  it("keeps the chosen filter after a visit to another tab", () => {
    page([holding(1, "Winner Ltd", "200"), holding(2, "Loser Ltd", "-100")]);
    expect(screen.getAllByText("Winner Ltd").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "In loss" }));
    expect(screen.queryAllByText("Winner Ltd")).toHaveLength(0);
    fireEvent.click(screen.getByRole("tab", { name: /Open lots/ }));
    fireEvent.click(screen.getByRole("tab", { name: /^Positions/ }));
    expect(screen.getAllByText("Loser Ltd").length).toBeGreaterThan(0);
    expect(screen.queryAllByText("Winner Ltd")).toHaveLength(0);
  });

  it("shows the same name, value, gain and data warning in the phone cards and the table", () => {
    const warn = {
      state: "incomplete",
      label: "Cost unknown",
      reasons: [{ code: "cost_unknown", label: "Cost unknown", note: "Cost is not known yet." }],
    };
    const winner = { ...holding(1, "Winner Ltd", "200"), quality: warn } as unknown as HoldingDto;
    const { container } = page([winner]);
    const cards = screen.getByTestId("holdings-cards");
    expect(cards.textContent).toContain("Winner Ltd");
    expect(cards.textContent).toContain("₹1,200");
    expect(cards.textContent).toContain("+₹200");
    expect(cards.textContent).toContain("Cost unknown");
    const table = container.querySelector("table.cv-ledger-table");
    expect(table?.textContent).toContain("Winner Ltd");
    expect(table?.textContent).toContain("₹1,200");
    expect(table?.textContent).toContain("+₹200");
  });


  it("shows Locked on NPS Tier I cards and shares search, sort and filtered total with the table", async () => {
    const nps = {
      ...holding(3, "SBI NPS Scheme E Tier I", "0"),
      kind: "nps",
      nps_details: {
        scheme_code: "SM001003",
        pension_fund_manager: "SBI Pension Funds",
        asset_class: "E",
        tier: "I",
        locked: true,
        tax_note: "NPS tax isn't supported yet",
      },
    } as unknown as HoldingDto;
    const winner = holding(1, "Winner Ltd", "200");
    const loser = holding(2, "Loser Ltd", "-100");
    const { container } = page([winner, loser, nps]);
    const cards = screen.getByTestId("holdings-cards");
    expect(within(cards).getByText("Locked")).toBeTruthy();
    const table = container.querySelector("table.cv-ledger-table");
    expect(table?.textContent).toContain("Locked");
    expect(within(cards).getByText("Total (3)")).toBeTruthy();

    const filter = screen.getByPlaceholderText("Filter rows…");
    fireEvent.change(filter, { target: { value: "Winner" } });
    expect(within(cards).queryByText("Loser Ltd")).toBeNull();
    expect(table?.textContent).not.toContain("Loser Ltd");
    expect(table?.textContent).toContain("Winner Ltd");
    expect(within(cards).getByText("Total (1)")).toBeTruthy();
    expect(within(cards).getByTestId("holdings-cards-total").textContent).toContain("₹1,200");

    fireEvent.change(filter, { target: { value: "" } });
    const sort = screen.getByLabelText("Sort holdings by");
    await pickOption(sort, "Market value (low to high)");
    const names = Array.from(cards.querySelectorAll("article")).map((el) =>
      el.querySelector(".font-semibold")?.textContent
    );
    expect(names).toEqual(["Loser Ltd", "SBI NPS Scheme E Tier I", "Winner Ltd"]);
    const firstRow = container.querySelector("table.cv-ledger-table tbody tr");
    expect(firstRow?.textContent).toContain("Loser Ltd");
  });

  it("shows only one count while searching the phone cards", () => {
    const many = [holding(1, "Winner Ltd", "200")];
    for (let i = 2; i <= 31; i += 1) many.push(holding(i, `Holding ${i}`, "10"));
    page(many);
    fireEvent.change(screen.getByPlaceholderText("Filter rows…"), {
      target: { value: "Winner" },
    });
    const counts = screen.getAllByText(/of 31 holdings/);
    expect(counts).toHaveLength(1);
    expect(counts[0].textContent).toBe("1 of 31 holdings");
  });

  it("shows the totals only when something is held", () => {
    const { unmount } = page([holding(1, "Winner Ltd", "200")]);
    expect(screen.getByText("· click row")).toBeTruthy();
    unmount();
    page([]);
    expect(screen.queryByText("· click row")).toBeNull();
  });
});
