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
    expect(container.innerHTML).not.toContain("text-[var(--cv-gain)]");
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
});
