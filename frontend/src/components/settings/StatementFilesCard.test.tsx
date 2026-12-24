import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "../../api/schema";
import { StatementFilesCard } from "./StatementFilesCard";

type Summary = components["schemas"]["SettingsSummaryResponse"];

const card = (summary: Partial<Summary> | null) => (
  <StatementFilesCard
    summary={summary as Summary | null}
    onUpdatePreferences={vi.fn()}
    onChanged={vi.fn().mockResolvedValue(undefined)}
  />
);

describe("StatementFilesCard", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not show zero files before the real number is known", () => {
    const { rerender } = render(card(null));
    expect(screen.getByText(/saved unencrypted/).textContent).toMatch(/— files saved, — KB/);
    rerender(card({ raw_statements_count: 1, raw_statements_size_bytes: 2048 }));
    expect(screen.getByText(/saved unencrypted/).textContent).toMatch(/1 file saved, 2\.0 KB/);
  });

  it("says how many files are left after deleting", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ deleted: 4, kept: 1 }))));
    render(card({ raw_statements_count: 5, raw_statements_size_bytes: 2048 }));
    fireEvent.click(screen.getByRole("button", { name: "Delete saved statements" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete statements" })
    );
    expect((await screen.findByRole("status")).textContent).toMatch(/still in the folder: 1/);
  });
});
