import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { components } from "../../api/schema";
import { OverviewAllocation } from "./OverviewAllocation";

vi.mock("../../charts/echartsLoader", () => ({
  loadECharts: () => Promise.reject(new Error("Failed to load ECharts")),
}));

type OverviewResponse = components["schemas"]["OverviewResponse"];

function makeOverview(overrides: Partial<OverviewResponse> = {}): OverviewResponse {
  return {
    asset_mix: [],
    allocation_rows: [],
    market_cap_mix: [],
    market_cap_eligible_count: 0,
    market_cap_unpriced_count: 0,
    sector_mix: [],
    net_worth: "0",
    ...overrides,
  } as unknown as OverviewResponse;
}

describe("OverviewAllocation chart load failure", () => {
  it("tells the user when the Asset Mix chart cannot be loaded", async () => {
    const data = makeOverview({
      asset_mix: [{ label: "Direct Stocks", value: "1000", pct: "100" }],
      market_cap_eligible_count: 1,
      net_worth: "1000",
    });
    render(<OverviewAllocation data={data} privacy={false} themeKey="light" />);
    const alert = await waitFor(() => screen.getByRole("alert"));
    expect(alert.textContent).toContain("This chart could not be loaded.");
    // The total and the list of classes stay: only the ring is missing.
    expect(screen.getByText("Total")).toBeTruthy();
    expect(screen.getByText("Direct Stocks")).toBeTruthy();
    expect(screen.getByText("100%")).toBeTruthy();
    expect(alert.querySelector("button")?.textContent).toBe("Reload page");
  });
});

describe("OverviewAllocation Equity Market Cap Mix states", () => {
  const getCapCard = () =>
    screen.getByRole("heading", { name: "Equity Market Cap Mix" }).closest("section")!;

  const toggleCapTable = async (user: ReturnType<typeof userEvent.setup>) => {
    const card = within(getCapCard());
    await user.click(card.getByRole("button", { name: /Show as table|Visual \(/ }));
  };

  it("shows concise no-equity message in both chart and table modes when only non-equity holdings exist", async () => {
    const user = userEvent.setup();
    const data = makeOverview({
      asset_mix: [{ label: "Fixed Deposits", value: "100000", pct: "100" }],
      allocation_rows: [
        {
          label: "Fixed Deposits",
          cost_basis: "100000.00",
          market_value: "100000.00",
          pct: "100.0",
          day_change: null,
          unrealized_gain: "0.00",
          unrealized_gain_pct: "0.0",
          bonus_stripping_adjustment: "0.00",
          cost_unknown_count: 0,
          unpriced_count: 0,
        },
      ] as OverviewResponse["allocation_rows"],
      market_cap_eligible_count: 0,
      market_cap_unpriced_count: 0,
      net_worth: "100000",
    });

    render(<OverviewAllocation data={data} privacy={false} themeKey="light" onSyncAll={vi.fn()} />);
    const card = within(getCapCard());

    expect(card.getByText("No equity holdings in this scope.")).toBeTruthy();
    expect(card.queryByRole("button", { name: "Sync feeds" })).toBeNull();

    await toggleCapTable(user);
    expect(card.getByText("No equity holdings in this scope.")).toBeTruthy();
    expect(card.queryByRole("table")).toBeNull();
  });

  it("does not trigger equity sync guidance for debt ETFs (LIQUIDBEES) or unknown funds", async () => {
    const user = userEvent.setup();
    const data = makeOverview({
      asset_mix: [
        { label: "ETFs", value: "50000", pct: "50" },
        { label: "Hybrid & Other MFs", value: "50000", pct: "50" },
      ],
      allocation_rows: [
        {
          label: "ETFs",
          cost_basis: "50000.00",
          market_value: "50000.00",
          pct: "50.0",
          day_change: null,
          unrealized_gain: "0.00",
          unrealized_gain_pct: "0.0",
          bonus_stripping_adjustment: "0.00",
          cost_unknown_count: 0,
          unpriced_count: 0,
        },
        {
          label: "Hybrid & Other MFs",
          cost_basis: "50000.00",
          market_value: "50000.00",
          pct: "50.0",
          day_change: null,
          unrealized_gain: "0.00",
          unrealized_gain_pct: "0.0",
          bonus_stripping_adjustment: "0.00",
          cost_unknown_count: 0,
          unpriced_count: 0,
        },
      ] as OverviewResponse["allocation_rows"],
      market_cap_eligible_count: 0,
      market_cap_unpriced_count: 0,
      net_worth: "100000",
    });

    render(<OverviewAllocation data={data} privacy={false} themeKey="light" onSyncAll={vi.fn()} />);
    const card = within(getCapCard());

    expect(card.getByText("No equity holdings in this scope.")).toBeTruthy();
    expect(card.queryByRole("button", { name: "Sync feeds" })).toBeNull();

    await toggleCapTable(user);
    expect(card.getByText("No equity holdings in this scope.")).toBeTruthy();
    expect(card.queryByRole("table")).toBeNull();
  });

  it("guides users to sync feeds when eligible equity holdings exist but are unpriced (chart and table modes)", async () => {
    const user = userEvent.setup();
    const onSyncAll = vi.fn();
    const data = makeOverview({
      market_cap_eligible_count: 2,
      market_cap_unpriced_count: 2,
      net_worth: null,
    });

    render(<OverviewAllocation data={data} privacy={false} themeKey="light" onSyncAll={onSyncAll} />);
    const card = within(getCapCard());

    expect(card.getByText(/Equity prices haven't been synced yet/i)).toBeTruthy();
    await user.click(card.getByRole("button", { name: "Sync feeds" }));
    expect(onSyncAll).toHaveBeenCalledTimes(1);

    await toggleCapTable(user);
    expect(card.getByText(/Equity prices haven't been synced yet/i)).toBeTruthy();
    expect(card.getByRole("button", { name: "Sync feeds" })).toBeTruthy();
    expect(card.queryByRole("table")).toBeNull();
  });

  it("guides users to sync metadata/disclosures when priced equity MF has no market-cap mix yet", async () => {
    const user = userEvent.setup();
    const data = makeOverview({
      asset_mix: [{ label: "Equity Mutual Funds", value: "50000", pct: "100" }],
      market_cap_eligible_count: 1,
      market_cap_unpriced_count: 0,
      net_worth: "50000",
    });

    render(<OverviewAllocation data={data} privacy={false} themeKey="light" onSyncAll={vi.fn()} />);
    const card = within(getCapCard());

    expect(card.getByText(/equity metadata or MF Monthly Holdings/i)).toBeTruthy();
    expect(card.getByRole("button", { name: "Sync feeds" })).toBeTruthy();

    await toggleCapTable(user);
    expect(card.getByText(/equity metadata or MF Monthly Holdings/i)).toBeTruthy();
    expect(card.queryByRole("table")).toBeNull();
  });

  it("explains missing metadata when all identified company holdings are Unclassified, and respects privacy", async () => {
    const user = userEvent.setup();
    const onSyncAll = vi.fn();
    const data = makeOverview({
      asset_mix: [{ label: "Direct Stocks", value: "150000", pct: "100" }],
      market_cap_mix: [{ label: "Unclassified", value: "150000.00", pct: "100.0" }],
      market_cap_eligible_count: 1,
      market_cap_unpriced_count: 0,
      net_worth: "150000",
    });

    const { rerender } = render(
      <OverviewAllocation data={data} privacy={false} themeKey="light" onSyncAll={onSyncAll} />
    );
    const card = within(getCapCard());

    expect(
      card.getByText(/Market cap is unavailable for all identified company holdings \(₹1\.50 L\)\./i)
    ).toBeTruthy();
    expect(card.getByText(/equity metadata or MF Monthly Holdings/i)).toBeTruthy();
    expect(card.getByRole("button", { name: "Sync feeds" })).toBeTruthy();

    await toggleCapTable(user);
    expect(
      card.getByText(/Market cap is unavailable for all identified company holdings \(₹1\.50 L\)\./i)
    ).toBeTruthy();
    expect(card.getByRole("table")).toBeTruthy();
    expect(card.getByText("Unclassified")).toBeTruthy();
    expect(card.getByText("100.0%")).toBeTruthy();

    rerender(
      <OverviewAllocation data={data} privacy={true} themeKey="light" onSyncAll={onSyncAll} />
    );
    expect(
      card.getByText(/Market cap is unavailable for all identified company holdings \(₹••••\)\./i)
    ).toBeTruthy();
  });

  it("keeps price guidance when identified company holdings are all Unclassified and unpriced eligible holdings also exist", async () => {
    const user = userEvent.setup();
    const data = makeOverview({
      asset_mix: [{ label: "Direct Stocks", value: "150000", pct: "100" }],
      market_cap_mix: [{ label: "Unclassified", value: "150000.00", pct: "100.0" }],
      market_cap_eligible_count: 2,
      market_cap_unpriced_count: 1,
      net_worth: "150000",
    });

    render(<OverviewAllocation data={data} privacy={false} themeKey="light" onSyncAll={vi.fn()} />);
    const card = within(getCapCard());

    expect(
      card.getByText(
        /Market cap is unavailable for all identified company holdings \(₹1\.50 L\)\. Run Sync feeds for prices, equity metadata, or MF Monthly Holdings/i
      )
    ).toBeTruthy();

    await toggleCapTable(user);
    expect(card.getByText(/prices, equity metadata, or MF Monthly Holdings/i)).toBeTruthy();
    expect(card.getByRole("table")).toBeTruthy();
  });

  it("renders populated market-cap mix normally in both chart and table modes (including partial Unclassified)", async () => {
    const user = userEvent.setup();
    const data = makeOverview({
      asset_mix: [{ label: "Direct Stocks", value: "100000", pct: "100" }],
      market_cap_mix: [
        { label: "Large Cap", value: "70000.00", pct: "70.0" },
        { label: "Unclassified", value: "30000.00", pct: "30.0" },
      ],
      market_cap_eligible_count: 2,
      market_cap_unpriced_count: 0,
      net_worth: "100000",
    });

    render(<OverviewAllocation data={data} privacy={false} themeKey="light" onSyncAll={vi.fn()} />);
    const card = within(getCapCard());

    expect(card.queryByRole("button", { name: "Sync feeds" })).toBeNull();
    expect(card.getByText("Large Cap")).toBeTruthy();
    expect(card.getByText("70.0%")).toBeTruthy();
    expect(card.getByText("Unclassified")).toBeTruthy();
    expect(card.getByText("30.0%")).toBeTruthy();

    await toggleCapTable(user);
    expect(card.getByRole("table")).toBeTruthy();
    expect(card.getByRole("columnheader", { name: "Market Cap" })).toBeTruthy();
    expect(card.getByText("Large Cap")).toBeTruthy();
    expect(card.getByText("70.0%")).toBeTruthy();
  });

  it("mentions prices, metadata, and MF holdings when priced equity without disclosures coexists with unpriced equity", () => {
    const data = makeOverview({
      asset_mix: [{ label: "Equity Mutual Funds", value: "50000", pct: "100" }],
      market_cap_eligible_count: 2,
      market_cap_unpriced_count: 1,
      net_worth: "50000",
    });

    render(<OverviewAllocation data={data} privacy={false} themeKey="light" onSyncAll={vi.fn()} />);
    expect(
      within(getCapCard()).getByText(/prices, equity metadata, or MF Monthly Holdings/i)
    ).toBeTruthy();
  });

  it("disables Sync feeds button in sample mode and shows syncing label while syncing", () => {
    const data = makeOverview({
      market_cap_eligible_count: 1,
      market_cap_unpriced_count: 1,
      net_worth: null,
    });

    const { rerender } = render(
      <OverviewAllocation
        data={data}
        privacy={false}
        themeKey="light"
        sampleMode={true}
        onSyncAll={vi.fn()}
      />
    );
    const card = within(getCapCard());
    expect((card.getByRole("button", { name: "Sync feeds" }) as HTMLButtonElement).disabled).toBe(
      true
    );

    rerender(
      <OverviewAllocation
        data={data}
        privacy={false}
        themeKey="light"
        syncing={true}
        onSyncAll={vi.fn()}
      />
    );
    const syncingBtn = card.getByRole("button", { name: "Syncing…" }) as HTMLButtonElement;
    expect(syncingBtn.disabled).toBe(true);
  });
});
