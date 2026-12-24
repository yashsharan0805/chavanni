import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrokerRecipesCard } from "./BrokerRecipesCard";

const MOCK_RECIPES = [
  {
    id: "groww_stocks_order_history",
    name: "Groww — Stocks Order History",
    broker: "Groww",
    report_name: "Stocks Order History",
    status: "community",
    source: "bundled",
    file_kind: "csv",
    kind: "shares_etf",
    download_hint: "Groww -> Reports -> Stocks -> Order History (CSV)",
    enabled: true,
    columns: ["Stock name", "Symbol"],
    created_at: null,
  },
  {
    id: "acme_custom_csv",
    name: "Acme — Custom CSV",
    broker: "Acme",
    report_name: "Custom CSV",
    status: "unverified",
    source: "user",
    file_kind: "csv",
    kind: "shares_etf",
    download_hint: "",
    enabled: true,
    columns: ["Date", "ISIN"],
    created_at: new Date(Date.UTC(2026, 0, 10)).toISOString(),
  },
];

describe("BrokerRecipesCard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists bundled and user recipes, toggles enabled state, and removes user recipe", async () => {
    const onMessage = vi.fn();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method || "GET";
      if (url === "/api/settings/recipes" && method === "GET") {
        return new Response(JSON.stringify(MOCK_RECIPES), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/settings/recipes/groww_stocks_order_history" && method === "PATCH") {
        return new Response(JSON.stringify({ ...MOCK_RECIPES[0], enabled: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/settings/recipes/acme_custom_csv" && method === "DELETE") {
        return new Response(JSON.stringify({ deleted: true, id: "acme_custom_csv" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not found", { status: 404 });
    });

    render(<BrokerRecipesCard onMessage={onMessage} />);

    expect(await screen.findByText("Groww — Stocks Order History")).toBeTruthy();
    const docLink = screen.getByRole("link", { name: /How to build a recipe/i });
    expect(docLink.getAttribute("href")).toBe(
      "https://github.com/shantanugoel/chavanni/blob/main/docs/extending/recipes.md"
    );
    expect(docLink.getAttribute("target")).toBe("_blank");
    expect(docLink.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText("Community")).toBeTruthy();
    expect(screen.getByText("Acme — Custom CSV")).toBeTruthy();
    expect(screen.getAllByText("Unverified").length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole("switch", { name: /Enable Groww/i }));
    await waitFor(() => {
      expect(onMessage).toHaveBeenCalledWith("Groww — Stocks Order History disabled.");
    });

    fireEvent.click(screen.getByRole("button", { name: /Remove Acme/i }));
    await waitFor(() => {
      expect(screen.queryByText("Acme — Custom CSV")).toBeNull();
    });
    expect(onMessage).toHaveBeenCalledWith("Removed recipe Acme — Custom CSV.");
    expect(fetchMock).toHaveBeenCalled();
  });
});
