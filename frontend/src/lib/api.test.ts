import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiJson } from "./api";

afterEach(() => vi.unstubAllGlobals());

describe("apiJson network errors", () => {
  it("says Chavanni can't be reached for reads", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(apiJson("/api/overview")).rejects.toThrow("Chavanni can't be reached.");
  });

  it("says a failed save with a save key may already be saved and retrying is safe", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(
      apiJson("/api/manual-events", {
        method: "POST",
        body: JSON.stringify({ save_key: "k-1", amount: "100" }),
      })
    ).rejects.toThrow(/may already be saved.*Save again in this form is safe/);
  });

  it("passes a cancelled request's AbortError through unchanged", async () => {
    const abort = new DOMException("The operation was aborted.", "AbortError");
    vi.stubGlobal("fetch", vi.fn(async () => { throw abort; }));
    await expect(apiJson("/api/overview")).rejects.toBe(abort);
  });

  it("does not say a save may be safe for writes without a save key", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(
      apiJson("/api/settings/mcp-tokens", { method: "POST", body: JSON.stringify({ label: "x" }) })
    ).rejects.toThrow(/^Chavanni can't be reached\.$/);
  });
});

describe("apiJson HTTP errors", () => {
  it("explains non-JSON 501 responses on /api/* as a likely wrong server on the API port", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<!DOCTYPE HTML><title>Error response</title>", {
            status: 501,
            headers: { "Content-Type": "text/html" },
          })
      )
    );
    await expect(apiJson("/api/mode/sample", { method: "POST" })).rejects.toMatchObject({
      name: "ApiError",
      status: 501,
      message:
        "API request returned 501 (Not Implemented). Check that Chavanni — not another local server — is running on the API port.",
    });
  });

  it("preserves JSON detail errors on HTTP 501 responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: "Not supported here" }), {
            status: 501,
            headers: { "Content-Type": "application/json" },
          })
      )
    );
    const err = await apiJson("/api/overview").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(501);
    expect((err as ApiError).message).toBe("Not supported here");
  });

  it("keeps the fallback status message for non-JSON responses other than 501", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<html>500</html>", {
            status: 500,
            headers: { "Content-Type": "text/html" },
          })
      )
    );
    await expect(apiJson("/api/overview")).rejects.toMatchObject({
      name: "ApiError",
      status: 500,
      message: "Request failed (500)",
    });
  });
});
