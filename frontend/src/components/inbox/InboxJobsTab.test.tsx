import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { InboxImportState } from "../../hooks/useInboxImport";
import { InboxJobsTab } from "./InboxJobsTab";

function state(overrides: Partial<InboxImportState> = {}): InboxImportState {
  return {
    error: null,
    setError: () => {},
    runningJob: null,
    setRunningJob: () => {},
    ...overrides,
  } as unknown as InboxImportState;
}

describe("InboxJobsTab", () => {
  it("highlights the job named by a Quality fix link", () => {
    const { container } = render(
      <InboxJobsTab
        s={state()}
        jobs={[]}
        scheduledJobs={[]}
        focusJob="sync-mf-portfolios"
        onRunJob={vi.fn()}
      />
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("MF Monthly Holdings (Look-through)");
    expect(status.textContent).toContain("below to fix the item you opened");
    const card = container.querySelector('[data-job="sync-mf-portfolios"]');
    expect(card?.textContent).toContain("Needed for this fix");
    expect(card?.className).toContain("ring-2");
    expect(container.querySelectorAll('[data-job]').length).toBeGreaterThan(1);
  });

  it("includes and highlights sync-corporate-actions for Data Health links", () => {
    const { container } = render(
      <InboxJobsTab
        s={state()}
        jobs={[]}
        scheduledJobs={[]}
        focusJob="sync-corporate-actions"
        onRunJob={vi.fn()}
      />
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Corporate actions (NSE & BSE)");
    const card = container.querySelector('[data-job="sync-corporate-actions"]');
    expect(card?.textContent).toContain("Needed for this fix");
  });
});

  it("explains when a job is already running in the background", async () => {
    const onRunJob = vi.fn().mockRejectedValue(new Error("Job 'sync-mf-portfolios' is already running."));
    const setError = vi.fn();
    const stateWithError = state({ setError });
    const { container } = render(
      <InboxJobsTab
        s={stateWithError}
        jobs={[]}
        scheduledJobs={[]}
        onRunJob={onRunJob}
      />
    );
    const card = container.querySelector('[data-job="sync-mf-portfolios"]');
    fireEvent.click(card!.querySelector("button")!);
    await waitFor(() =>
      expect(setError).toHaveBeenCalledWith(
        "That job is already running in the background. Wait for it to finish, then refresh."
      )
    );
  });
