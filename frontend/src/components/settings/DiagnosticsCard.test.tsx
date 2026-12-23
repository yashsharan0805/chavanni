import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiagnosticsCard } from "./DiagnosticsCard";

describe("DiagnosticsCard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lazy-fetches diagnostics logs only when expanded and renders environment strip", async () => {
    const sampleIso = new Date(Date.UTC(2026, 0, 1, 0, 0)).toISOString();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          generated_at: sampleIso,
          app_version: "0.4.0",
          schema_version: 2,
          db_schema_version: 2,
          python_version: "3.12.13",
          os: "Darwin",
          os_release: "24.0.0",
          arch: "arm64",
          launch_mode: "start",
          data_mode: "real",
          in_docker: false,
          log_source: "memory",
          log_source_label: "In-memory log buffer",
          lines: [`${sampleIso} INFO [chavanni.scheduler] started`],
          total_available: 1,
          truncated: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    render(<DiagnosticsCard />);

    // Not fetched before clicking View recent logs
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /View recent logs/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/settings/diagnostics?lines=200",
        expect.anything()
      );
    });

    expect(await screen.findByText(/v0\.4\.0/)).toBeTruthy();
    expect(screen.getByText(/In-memory log buffer/)).toBeTruthy();
    expect(
      screen.getByLabelText(/Recent diagnostic logs/i).textContent
    ).toContain("chavanni.scheduler");
  });

  it("keeps Retry button available when initial log fetch fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: "Temporary error" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      })
    );

    render(<DiagnosticsCard />);
    fireEvent.click(screen.getByRole("button", { name: /View recent logs/i }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/Temporary error/i);
    expect(screen.getByRole("button", { name: /Retry/i })).toBeTruthy();
  });
});
