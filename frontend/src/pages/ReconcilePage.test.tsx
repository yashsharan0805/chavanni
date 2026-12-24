import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReconcilePage } from "./ReconcilePage";

describe("ReconcilePage empty state", () => {
  it("says nothing has been checked yet and never looks green", () => {
    const { container } = render(
      <ReconcilePage rows={[]} privacy={false} onFixOpeningLot={() => {}} />
    );
    expect(screen.getAllByText("Nothing checked yet").length).toBeGreaterThan(0);
    expect(screen.queryByText("All statements match")).toBeNull();
    expect(container.innerHTML).not.toContain("text-gain");
    expect(screen.getByText(/Statement closing balances will be compared here/)).toBeTruthy();
  });

  it("renders Transcribed by an agent badge on agent-submitted statement snapshots", () => {
    render(
      <ReconcilePage
        rows={[
          {
            account_id: 1,
            account_label: "Parag Parikh · FOLIO-1",
            owner_pan: "ABCDE1234F",
            instrument_id: 10,
            instrument_name: "PPFAS Flexi Cap",
            isin: "INF879O01027",
            as_of: new Date(2025, 2, 31).toISOString().slice(0, 10),
            source_kind: "statement_v1",
            reported_units: "50.0000",
            computed_units: "50.0000",
            diff_units: "0.0000",
            reported_value: "4100.00",
            status: "match",
            scope: "account",
            breakdown: [],
            note: "",
            transcribed_by_agent: true,
            quality: {
              state: "complete",
              label: "Complete",
              note: null,
              link_path: null,
              reasons: [],
            },
          },
        ]}
        privacy={false}
        onFixOpeningLot={() => {}}
      />
    );
    expect(screen.getByText("Transcribed by an agent")).toBeTruthy();
  });

  it("shows the note about a broker that may be counted twice without opening Details", () => {
    const hint =
      "May be counted twice: Zerodha · A (10 units) is marked as settling in a demat that isn't in Chavanni.";
    const row = {
      account_id: 1,
      account_label: "CDSL · 1208160011111111",
      owner_pan: "ABCDE1234F",
      instrument_id: 10,
      instrument_name: "HDFC Bank Ltd",
      isin: "INE040A01034",
      as_of: new Date(2025, 2, 31).toISOString().slice(0, 10),
      source_kind: "cas_cdsl",
      reported_units: "12.0000",
      computed_units: "12.0000",
      diff_units: "0.0000",
      reported_value: "1200.00",
      status: "match",
      scope: "pan",
      breakdown: [],
      note: "",
      transcribed_by_agent: false,
      quality: { state: "complete", label: "Complete", note: null, link_path: null, reasons: [] },
    };
    const page = (outside_broker_hint: string | null) => (
      <ReconcilePage
        rows={[{ ...row, outside_broker_hint } as never]}
        privacy={false}
        onFixOpeningLot={() => {}}
      />
    );
    const { rerender } = render(page(hint));
    expect(screen.getByRole("note").textContent).toBe(hint);
    expect(screen.getByRole("note").closest("details")).toBeNull();
    expect(screen.getByText("All statements match")).toBeTruthy();
    rerender(page(null));
    expect(screen.queryByRole("note")).toBeNull();
  });
});
