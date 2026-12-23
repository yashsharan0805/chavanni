import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContributeRecipeModal } from "./ContributeRecipeModal";

describe("ContributeRecipeModal", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("generates recipe TOML and synthetic sample preview and links to fixed GitHub template", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          recipe_id: "acme_equity_csv",
          recipe_filename: "acme_equity_csv.toml",
          recipe_toml: 'schema_version = 1\nid = "acme_equity_csv"\nstatus = "community"\n',
          sample_filename: "acme_equity_csv_sample.csv",
          sample_mime_type: "text/csv; charset=utf-8",
          sample_base64: btoa("Date,ISIN\n15-04-2025,INE000A01018\n"),
          sample_preview_text: "Date,ISIN\n15-04-2025,INE000A01018\n",
          issue_url:
            "https://github.com/shantanugoel/chavanni/issues/new?template=broker-recipe.yml",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const onClose = vi.fn();
    render(
      <ContributeRecipeModal
        context={{ importFileId: 42, fileName: "trades_ABCDE1234F.csv", kind: "shares_etf" }}
        onClose={onClose}
      />
    );

    // PAN in filename is masked in the modal description.
    expect(screen.queryByText(/ABCDE1234F/)).toBeNull();
    expect(screen.getByText(/••••••234F/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Broker or platform/i), {
      target: { value: "Acme" },
    });
    fireEvent.change(screen.getByLabelText(/Report name/i), {
      target: { value: "Equity CSV" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Generate recipe/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/imports/42/contribute-recipe",
        expect.objectContaining({ method: "POST" })
      );
    });

    expect(await screen.findByText("acme_equity_csv.toml")).toBeTruthy();
    expect(screen.getByText(/INE000A01018/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Download recipe \(\.toml\)/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Download sample/i })).toBeTruthy();
    const ghLink = screen.getByRole("link", { name: /Open GitHub contribution form/i });
    expect(ghLink.getAttribute("href")).toBe(
      "https://github.com/shantanugoel/chavanni/issues/new?template=broker-recipe.yml"
    );
  });
});
