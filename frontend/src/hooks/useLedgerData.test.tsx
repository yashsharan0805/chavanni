import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "../api/schema";
import { ApiError } from "../lib/api";
import { useLedgerData } from "./useLedgerData";

const apiJsonMock = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return { ...actual, apiJson: apiJsonMock };
});

type Auth = components["schemas"]["AuthStatusResponse"];

const TEST_FY = ["2025", "26"].join("-");
const OLD_FY = ["1999", "00"].join("-");

const auth: Auth = {
  authenticated: true,
  scope: "full",
  data_mode: "real",
} as unknown as Auth;

const holding = (id: number, name: string) => ({
  instrument_id: id,
  name,
  units: "1",
  bucket: "stocks",
});

const params = (overrides: Partial<Parameters<typeof useLedgerData>[0]> = {}) => ({
  auth,
  tab: "holdings" as const,
  selectedPan: "",
  selectedBucket: "all",
  selectedPeriod: "1Y",
  selectedFy: TEST_FY,
  setSelectedFy: vi.fn(),
  setBannerError: vi.fn(),
  ...overrides,
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

function mockResponses(overrides: { holdings?: (url: string) => Promise<unknown> } = {}) {
  const requests: string[] = [];
  apiJsonMock.mockImplementation(async (url: string) => {
    requests.push(url);
    if (url === "/api/meta") {
      return {
        current_fy: TEST_FY,
        pans: [{ pan: "AAAAA1111A", pan_id: "p000000000001", label: "Me" }],
        accounts: [],
      };
    }
    if (url.startsWith("/api/data-health")) return { scope: "Family" };
    if (url.startsWith("/api/holdings/summary")) return {};
    if (url.startsWith("/api/holdings")) {
      if (overrides.holdings) return overrides.holdings(url);
      return url.includes("bucket=stocks")
        ? [holding(2, "Stock")]
        : [holding(1, "Fund"), holding(2, "Stock")];
    }
    if (url.startsWith("/api/lots")) return [];
    if (url.startsWith("/api/events")) return [];
    if (url.startsWith("/api/unmatched-sales")) return [];
    if (url.startsWith("/api/overview")) return { net_worth: "1" };
    if (url === "/api/imports") return [];
    if (url === "/api/jobs") return [];
    if (url === "/api/settings/summary") return {};
    throw new Error(`Unhandled ${url}`);
  });
  return requests;
}

beforeEach(() => {
  apiJsonMock.mockReset();
});

describe("useLedgerData scoped cache", () => {
  it("returns to a previously loaded scope without another request or stale flash", async () => {
    const requests = mockResponses();
    const snapshots: Array<{
      bucket: string;
      names: string[];
      stale: boolean;
      scope: string | null;
    }> = [];
    const { result, rerender } = renderHook(
      (props) => {
        const value = useLedgerData(props);
        snapshots.push({
          bucket: props.selectedBucket,
          names: value.holdings.map((h) => h.name),
          stale: value.tabDataStaleForChoice,
          scope: value.loadedScope,
        });
        return value;
      },
      { initialProps: params() }
    );
    await waitFor(() => expect(result.current.holdings).toHaveLength(2));
    const allRequests = () =>
      requests.filter((url) => url.startsWith("/api/holdings?")).length;
    const afterAll = allRequests();

    rerender(params({ selectedBucket: "stocks" }));
    await waitFor(() => expect(result.current.holdings).toHaveLength(1));
    expect(result.current.tabDataStaleForChoice).toBe(false);

    const beforeReturn = snapshots.length;
    rerender(params({ selectedBucket: "all" }));
    // The very first render after choosing All already has its cached figures and no stale flag.
    expect(snapshots[beforeReturn]).toMatchObject({
      bucket: "all",
      names: ["Fund", "Stock"],
      stale: false,
      scope: "",
    });
    await waitFor(() => expect(result.current.holdings).toHaveLength(2));
    expect(allRequests()).toBe(afterAll + 1);
    expect(result.current.tabDataStaleForChoice).toBe(false);
  });

  it("keeps showing cached data while revalidating after a write", async () => {
    const next = deferred<unknown[]>();
    let first = true;
    const requests = mockResponses({
      holdings: async () => {
        if (first) {
          first = false;
          return [holding(1, "Fund"), holding(2, "Stock")];
        }
        return next.promise;
      },
    });
    const { result } = renderHook((props) => useLedgerData(props), {
      initialProps: params(),
    });
    await waitFor(() => expect(result.current.holdings).toHaveLength(2));

    let refresh!: Promise<void>;
    act(() => {
      refresh = result.current.refreshData();
    });
    await waitFor(() =>
      expect(requests.filter((url) => url.startsWith("/api/holdings?")).length).toBe(2)
    );
    expect(result.current.holdings).toHaveLength(2);
    expect(result.current.tabDataStaleForChoice).toBe(false);
    expect(result.current.tabLoading).toBe(true);

    await act(async () => {
      next.resolve([holding(3, "Updated")]);
      await refresh;
    });
    expect(result.current.holdings.map((h) => h.name)).toEqual(["Updated"]);
    expect(result.current.tabLoading).toBe(false);
  });

  it("ignores a late response for a scope that is no longer selected", async () => {
    const stocks = deferred<unknown[]>();
    const requests = mockResponses({
      holdings: async (url) =>
        url.includes("bucket=stocks")
          ? stocks.promise
          : [holding(1, "Fund"), holding(2, "Stock")],
    });
    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params(),
    });
    await waitFor(() => expect(result.current.holdings).toHaveLength(2));

    rerender(params({ selectedBucket: "stocks" }));
    await waitFor(() =>
      expect(requests.filter((url) => url.startsWith("/api/holdings?")).length).toBe(2)
    );
    rerender(params({ selectedBucket: "all" }));
    await act(async () => {
      stocks.resolve([holding(2, "Stock")]);
      await Promise.resolve();
    });
    expect(result.current.holdings.map((h) => h.name)).toEqual(["Fund", "Stock"]);
    expect(result.current.loadedScope).toBe("");
  });

  it("clears cached scopes on resetData and on a data-mode change", async () => {
    const requests = mockResponses();
    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params(),
    });
    await waitFor(() => expect(result.current.holdings).toHaveLength(2));
    const allCount = () => requests.filter((url) => url === "/api/holdings?").length;
    expect(allCount()).toBe(1);

    act(() => result.current.resetData());
    rerender(params({ selectedBucket: "stocks" }));
    await waitFor(() => expect(result.current.holdings).toHaveLength(1));
    rerender(params({ selectedBucket: "all" }));
    await waitFor(() => expect(result.current.holdings).toHaveLength(2));
    expect(allCount()).toBe(2);

    rerender(params({ auth: { ...auth, data_mode: "sample" } as Auth }));
    await waitFor(() => expect(result.current.holdings).toHaveLength(2));
    expect(allCount()).toBe(3);
    // Returning to real must refetch because the data-mode switch cleared the cache.
    rerender(params());
    await waitFor(() => expect(result.current.holdings).toHaveLength(2));
    expect(allCount()).toBe(4);
  });
  it("resets displayed data when the data mode changes", async () => {
    let mode: "real" | "sample" = "real";
    const sample = deferred<unknown[]>();
    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family" };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings")) {
        if (mode === "sample") return sample.promise;
        return [holding(1, "Real Fund")];
      }
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      throw new Error(`Unhandled ${url}`);
    });
    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params(),
    });
    await waitFor(() => expect(result.current.holdings.map((h) => h.name)).toEqual(["Real Fund"]));

    mode = "sample";
    rerender(params({ auth: { ...auth, data_mode: "sample" } as Auth }));
    await waitFor(() => expect(result.current.holdings).toHaveLength(0));
    await act(async () => {
      sample.resolve([holding(9, "Sample Fund")]);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(result.current.holdings.map((h) => h.name)).toEqual(["Sample Fund"])
    );
  });

  it("applies an Inbox refresh even if the scope changed while it was in flight", async () => {
    const pending = deferred<unknown[]>();
    let importsCall = 0;
    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family" };
      if (url === "/api/imports") {
        importsCall += 1;
        return importsCall === 1 ? [] : pending.promise;
      }
      if (url === "/api/jobs") return [];
      if (url === "/api/settings/summary") return {};
      throw new Error(`Unhandled ${url}`);
    });
    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params({ tab: "inbox" }),
    });
    await waitFor(() => expect(result.current.loadedTabs.inbox).toBe(true));

    let refresh!: Promise<void>;
    act(() => {
      refresh = result.current.refreshData();
    });
    await waitFor(() => expect(importsCall).toBe(2));
    rerender(params({ tab: "inbox", selectedPan: "p000000000001" }));
    await act(async () => {
      pending.resolve([{ id: 7, filename: "new.csv" }]);
      await refresh;
    });
    await waitFor(() => expect(result.current.imports).toHaveLength(1));
  });
  it("prefetches sibling buckets in the background without touching loading or errors", async () => {
    const requests: string[] = [];
    apiJsonMock.mockImplementation(async (url: string) => {
      requests.push(url);
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family" };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings")) {
        const bucket = new URLSearchParams(url.split("?")[1] || "").get("bucket") || "all";
        return [holding(1, `Fund-${bucket}`)];
      }
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      throw new Error(`Unhandled ${url}`);
    });
    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params(),
    });
    await waitFor(() => expect(result.current.holdings).toHaveLength(1));
    await waitFor(
      () =>
        expect(
          requests.some((url) => url.startsWith("/api/holdings?") && url.includes("bucket=etfs"))
        ).toBe(true),
      { timeout: 2000 }
    );
    expect(result.current.tabLoading).toBe(false);
    expect(result.current.tabError).toBeNull();
    expect(requests.filter((url) => url === "/api/holdings?").length).toBe(1);

    const stocksHoldingRequests = () =>
      requests.filter(
        (url) => url.startsWith("/api/holdings?") && url.includes("bucket=stocks")
      ).length;
    const before = stocksHoldingRequests();
    rerender(params({ selectedBucket: "stocks" }));
    await waitFor(() =>
      expect(result.current.holdings.map((h) => h.name)).toEqual(["Fund-stocks"])
    );
    expect(stocksHoldingRequests()).toBe(before);
  });

  it("pauses prefetch after a 401 without showing an error", async () => {
    const requests: string[] = [];
    const setBannerError = vi.fn();
    apiJsonMock.mockImplementation(async (url: string) => {
      requests.push(url);
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family" };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings")) {
        if (url.includes("bucket=")) throw new ApiError(401, "Session expired", null, null);
        return [holding(1, "Fund")];
      }
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      throw new Error(`Unhandled ${url}`);
    });
    const { result } = renderHook((props) => useLedgerData(props), {
      initialProps: params({ setBannerError }),
    });
    await waitFor(() => expect(result.current.holdings).toHaveLength(1));
    await waitFor(
      () => expect(requests.some((url) => url.includes("bucket="))).toBe(true),
      { timeout: 2000 }
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
    const bucketUrls = requests.filter((url) => url.includes("bucket="));
    const buckets = new Set(
      bucketUrls.map((url) => new URLSearchParams(url.split("?")[1] || "").get("bucket"))
    );
    expect(buckets.size).toBe(1);
    expect(result.current.tabError).toBeNull();
    expect(setBannerError.mock.calls.every(([message]) => message === null)).toBe(true);
  });

  it("skips prefetch when the connection asks to save data", async () => {
    const requests: string[] = [];
    const original = Object.getOwnPropertyDescriptor(navigator, "connection");
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: true },
    });
    try {
      apiJsonMock.mockImplementation(async (url: string) => {
        requests.push(url);
        if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
        if (url.startsWith("/api/data-health")) return { scope: "Family" };
        if (url.startsWith("/api/holdings/summary")) return {};
        if (url.startsWith("/api/holdings")) return [holding(1, "Fund")];
        if (url.startsWith("/api/lots")) return [];
        if (url.startsWith("/api/events")) return [];
        if (url.startsWith("/api/unmatched-sales")) return [];
        throw new Error(`Unhandled ${url}`);
      });
      const { result } = renderHook((props) => useLedgerData(props), {
        initialProps: params(),
      });
      await waitFor(() => expect(result.current.holdings).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(requests.some((url) => url.includes("bucket="))).toBe(false);
    } finally {
      if (original) Object.defineProperty(navigator, "connection", original);
      else delete (navigator as Navigator & { connection?: unknown }).connection;
    }
  });
  it("keys tax data by the FY resolved from meta, not the browser fallback", async () => {
    const incomeRequests: string[] = [];
    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: OLD_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family" };
      if (url.startsWith("/api/income")) {
        incomeRequests.push(url);
        return { fy: OLD_FY };
      }
      if (url.startsWith("/api/tax-labels")) return { fy: OLD_FY, labels: [] };
      throw new Error(`Unhandled ${url}`);
    });
    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params({ tab: "tax", selectedFy: "" }),
    });
    await waitFor(() => expect(result.current.loadedTabs.tax).toBe(true));
    expect(incomeRequests).toHaveLength(1);
    expect(incomeRequests[0]).toContain(`fy=${OLD_FY}`);

    rerender(params({ tab: "tax", selectedFy: TEST_FY }));
    await waitFor(() => expect(incomeRequests).toHaveLength(2));
    expect(incomeRequests[1]).toContain(`fy=${TEST_FY}`);
  });

  it("evicts old large cached scopes instead of growing without bound", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "connection");
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: true },
    });
    try {
      const requests: string[] = [];
      const bigEvents = Array.from({ length: 2500 }, (_, i) => ({
        id: i,
        event_type: "BUY",
        trade_date: ["2025", "01", "01"].join("-"),
        instrument_name: "Fund",
        quantity: "1",
        price: "1",
        amount: "1",
        fees: "0",
      }));
      apiJsonMock.mockImplementation(async (url: string) => {
        requests.push(url);
        if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
        if (url.startsWith("/api/data-health")) return { scope: "Family" };
        if (url.startsWith("/api/holdings/summary")) return {};
        if (url.startsWith("/api/holdings")) return [holding(1, "Fund")];
        if (url.startsWith("/api/lots")) return [];
        if (url.startsWith("/api/events")) return bigEvents;
        if (url.startsWith("/api/unmatched-sales")) return [];
        throw new Error(`Unhandled ${url}`);
      });
      const { result, rerender } = renderHook((props) => useLedgerData(props), {
        initialProps: params({ selectedBucket: "b0" }),
      });
      await waitFor(() => expect(result.current.loadedTabs.holdings).toBe(true));
      const b0Count = () =>
        requests.filter(
          (url) => url.startsWith("/api/holdings?") && url.includes("bucket=b0")
        ).length;
      expect(b0Count()).toBe(1);
      for (const bucket of ["b1", "b2"]) {
        rerender(params({ selectedBucket: bucket }));
        await waitFor(() => expect(result.current.loadedScope).toContain(`bucket=${bucket}`));
      }
      rerender(params({ selectedBucket: "b0" }));
      await waitFor(() => expect(b0Count()).toBe(2));
    } finally {
      if (original) Object.defineProperty(navigator, "connection", original);
      else delete (navigator as Navigator & { connection?: unknown }).connection;
    }
  });

  it("ignores an in-flight response that lands after resetData", async () => {
    const pending = deferred<unknown[]>();
    let holdingsCall = 0;
    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family" };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings")) {
        holdingsCall += 1;
        if (holdingsCall === 1) return [holding(1, "Fund")];
        if (holdingsCall === 2) return pending.promise;
        return [];
      }
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      throw new Error(`Unhandled ${url}`);
    });
    const { result } = renderHook((props) => useLedgerData(props), {
      initialProps: params(),
    });
    await waitFor(() => expect(result.current.holdings).toHaveLength(1));
    let refresh!: Promise<void>;
    act(() => {
      refresh = result.current.refreshData();
    });
    await waitFor(() => expect(holdingsCall).toBe(2));
    act(() => result.current.resetData());
    await waitFor(() => expect(holdingsCall).toBe(3));
    await act(async () => {
      pending.resolve([holding(2, "Late Fund")]);
      await refresh;
    });
    expect(result.current.holdings).toHaveLength(0);
    expect(result.current.tabLoading).toBe(false);
  });
  it("joins an in-flight prefetch and aborts it when navigating away", async () => {
    const requests: string[] = [];
    const pendingStocks = deferred<unknown[]>();
    let aborted = false;
    apiJsonMock.mockImplementation(async (url: string, init?: RequestInit) => {
      requests.push(url);
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family" };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings")) {
        if (url.includes("bucket=stocks")) {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            const err = new Error("aborted");
            err.name = "AbortError";
            pendingStocks.reject(err);
          });
          return pendingStocks.promise;
        }
        return [holding(1, "Fund")];
      }
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      throw new Error(`Unhandled ${url}`);
    });
    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params(),
    });
    await waitFor(() => expect(result.current.holdings).toHaveLength(1));
    const stocksHoldingRequests = () =>
      requests.filter(
        (url) => url.startsWith("/api/holdings?") && url.includes("bucket=stocks")
      ).length;
    await waitFor(() => expect(stocksHoldingRequests()).toBe(1), { timeout: 2000 });

    rerender(params({ selectedBucket: "stocks" }));
    await waitFor(() => expect(result.current.tabLoading).toBe(true));
    // The active load joined the prefetch instead of issuing another request.
    expect(stocksHoldingRequests()).toBe(1);

    rerender(params({ selectedBucket: "all" }));
    await waitFor(() => expect(result.current.tabLoading).toBe(false));
    expect(aborted).toBe(true);
    expect(result.current.holdings.map((h) => h.name)).toEqual(["Fund"]);
    expect(stocksHoldingRequests()).toBe(1);
  });
  it("prefetches a bucket on intent without changing the visible page", async () => {
    const requests = mockResponses();
    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params(),
    });
    await waitFor(() => expect(result.current.holdings).toHaveLength(2));
    act(() => result.current.prefetchBucket("stocks"));
    await waitFor(
      () =>
        expect(
          requests.some(
            (url) => url.startsWith("/api/holdings?") && url.includes("bucket=stocks")
          )
        ).toBe(true)
    );
    expect(result.current.holdings).toHaveLength(2);
    expect(result.current.tabLoading).toBe(false);
    const before = requests.filter(
      (url) => url.startsWith("/api/holdings?") && url.includes("bucket=stocks")
    ).length;
    rerender(params({ selectedBucket: "stocks" }));
    await waitFor(() => expect(result.current.holdings).toHaveLength(1));
    expect(
      requests.filter(
        (url) => url.startsWith("/api/holdings?") && url.includes("bucket=stocks")
      ).length
    ).toBe(before);
  });

  it("cancels an intent prefetch when the pointer leaves", async () => {
    const requests: string[] = [];
    const pending = deferred<unknown[]>();
    let aborted = false;
    apiJsonMock.mockImplementation(async (url: string, init?: RequestInit) => {
      requests.push(url);
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family" };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings")) {
        if (url.includes("bucket=stocks")) {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            const err = new Error("aborted");
            err.name = "AbortError";
            pending.reject(err);
          });
          return pending.promise;
        }
        return [holding(1, "Fund"), holding(2, "Stock")];
      }
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      throw new Error(`Unhandled ${url}`);
    });
    const { result } = renderHook((props) => useLedgerData(props), {
      initialProps: params(),
    });
    await waitFor(() => expect(result.current.holdings).toHaveLength(2));
    act(() => result.current.prefetchBucket("stocks"));
    await waitFor(() =>
      expect(requests.some((url) => url.startsWith("/api/holdings?") && url.includes("bucket=stocks"))).toBe(true)
    );
    act(() => result.current.cancelBucketPrefetch("stocks"));
    await waitFor(() => expect(aborted).toBe(true));
    expect(result.current.holdings).toHaveLength(2);
  });

  it("prefetches the other PAN choices for the current tab and bucket", async () => {
    const requests: string[] = [];
    apiJsonMock.mockImplementation(async (url: string) => {
      requests.push(url);
      if (url === "/api/meta") {
        return {
          current_fy: TEST_FY,
          pans: [
            { pan: "AAAAA1111A", pan_id: "p1", label: "Me" },
            { pan: "BBBBB2222B", pan_id: "p2", label: "Spouse" },
          ],
          accounts: [],
        };
      }
      if (url.startsWith("/api/data-health")) return { scope: "Family" };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings")) {
        const pan = new URLSearchParams(url.split("?")[1] || "").get("pan_id") || "";
        return [holding(pan === "p2" ? 2 : 1, pan === "p2" ? "Spouse Fund" : "My Fund")];
      }
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      throw new Error(`Unhandled ${url}`);
    });
    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params({ selectedPan: "p1" }),
    });
    await waitFor(() => expect(result.current.holdings.map((h) => h.name)).toEqual(["My Fund"]));
    act(() => result.current.prefetchPanChoices());
    await waitFor(() =>
      expect(
        requests.some(
          (url) => url.startsWith("/api/holdings?") && url.includes("pan_id=p2")
        )
      ).toBe(true)
    );
    const p2Requests = () =>
      requests.filter(
        (url) => url.startsWith("/api/holdings?") && url.includes("pan_id=p2")
      ).length;
    const before = p2Requests();
    rerender(params({ selectedPan: "p2" }));
    await waitFor(() =>
      expect(result.current.holdings.map((h) => h.name)).toEqual(["Spouse Fund"])
    );
    expect(p2Requests()).toBe(before);
  });
  it("joins the selected PAN prefetch and stops the rest of the batch", async () => {
    const requests: string[] = [];
    const pendingP2 = deferred<unknown[]>();
    apiJsonMock.mockImplementation(async (url: string) => {
      requests.push(url);
      if (url === "/api/meta") {
        return {
          current_fy: TEST_FY,
          pans: [
            { pan: "AAAAA1111A", pan_id: "p1", label: "Me" },
            { pan: "BBBBB2222B", pan_id: "p2", label: "Spouse" },
            { pan: "WWWWW1234W", pan_id: "p3", label: "Parent" },
          ],
          accounts: [],
        };
      }
      if (url.startsWith("/api/data-health")) return { scope: "Family" };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings")) {
        const pan = new URLSearchParams(url.split("?")[1] || "").get("pan_id") || "";
        if (pan === "p2") return pendingP2.promise;
        return [holding(pan === "p3" ? 3 : 1, pan === "p3" ? "Parent Fund" : "My Fund")];
      }
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      throw new Error(`Unhandled ${url}`);
    });
    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params({ selectedPan: "p1" }),
    });
    await waitFor(() => expect(result.current.holdings.map((h) => h.name)).toEqual(["My Fund"]));
    act(() => result.current.prefetchPanChoices());
    await waitFor(() =>
      expect(
        requests.some(
          (url) => url.startsWith("/api/holdings?") && url.includes("pan_id=p2")
        )
      ).toBe(true)
    );
    const p2Requests = () =>
      requests.filter(
        (url) => url.startsWith("/api/holdings?") && url.includes("pan_id=p2")
      ).length;
    const before = p2Requests();
    rerender(params({ selectedPan: "p2" }));
    await waitFor(() => expect(result.current.tabLoading).toBe(true));
    expect(p2Requests()).toBe(before);
    await act(async () => {
      pendingP2.resolve([holding(2, "Spouse Fund")]);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(result.current.holdings.map((h) => h.name)).toEqual(["Spouse Fund"])
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(
      requests.some(
        (url) => url.startsWith("/api/holdings?") && url.includes("pan_id=p3")
      )
    ).toBe(false);
  });
  it("skips caching an oversized payload without evicting existing scopes", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "connection");
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: true },
    });
    try {
      const requests: string[] = [];
      const hugeEvents = Array.from({ length: 10000 }, (_, i) => ({
        id: i,
        event_type: "BUY",
        trade_date: ["2025", "01", "01"].join("-"),
        instrument_name: "Fund",
        quantity: "1",
        price: "1",
        amount: "1",
        fees: "0",
      }));
      apiJsonMock.mockImplementation(async (url: string) => {
        requests.push(url);
        if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
        if (url.startsWith("/api/data-health")) return { scope: "Family" };
        if (url.startsWith("/api/holdings/summary")) return {};
        if (url.startsWith("/api/holdings")) return [holding(1, "Fund")];
        if (url.startsWith("/api/lots")) return [];
        if (url.startsWith("/api/events")) {
          return url.includes("bucket=big") ? hugeEvents : [];
        }
        if (url.startsWith("/api/unmatched-sales")) return [];
        throw new Error(`Unhandled ${url}`);
      });
      const count = (bucket: string) =>
        requests.filter(
          (url) => url.startsWith("/api/holdings?") && url.includes(`bucket=${bucket}`)
        ).length;
      const { result, rerender } = renderHook((props) => useLedgerData(props), {
        initialProps: params({ selectedBucket: "small" }),
      });
      await waitFor(() => expect(result.current.loadedTabs.holdings).toBe(true));
      expect(count("small")).toBe(1);
      rerender(params({ selectedBucket: "big" }));
      await waitFor(() => expect(result.current.loadedScope).toContain("bucket=big"));
      rerender(params({ selectedBucket: "small" }));
      await waitFor(() => expect(result.current.loadedScope).toContain("bucket=small"));
      expect(count("small")).toBe(1);
      rerender(params({ selectedBucket: "big" }));
      await waitFor(() => expect(count("big")).toBe(2));
    } finally {
      if (original) Object.defineProperty(navigator, "connection", original);
      else delete (navigator as Navigator & { connection?: unknown }).connection;
    }
  });
  it("drops an old cached entry when its refreshed payload becomes oversized", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "connection");
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: true },
    });
    try {
      let call = 0;
      const hugeEvents = Array.from({ length: 10000 }, (_, i) => ({
        id: i,
        event_type: "BUY",
        trade_date: ["2025", "01", "01"].join("-"),
        instrument_name: "Fund",
        quantity: "1",
        price: "1",
        amount: "1",
        fees: "0",
      }));
      apiJsonMock.mockImplementation(async (url: string) => {
        if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
        if (url.startsWith("/api/data-health")) return { scope: "Family" };
        if (url.startsWith("/api/holdings/summary")) return {};
        if (url.startsWith("/api/holdings")) {
          call += 1;
          return [holding(1, call === 1 ? "Old Fund" : "New Fund")];
        }
        if (url.startsWith("/api/lots")) return [];
        if (url.startsWith("/api/events")) return call === 1 ? [] : hugeEvents;
        if (url.startsWith("/api/unmatched-sales")) return [];
        throw new Error(`Unhandled ${url}`);
      });
      const { result } = renderHook((props) => useLedgerData(props), {
        initialProps: params(),
      });
      await waitFor(() =>
        expect(result.current.holdings.map((h) => h.name)).toEqual(["Old Fund"])
      );
      let refresh!: Promise<void>;
      act(() => {
        refresh = result.current.refreshData();
      });
      await waitFor(() => expect(call).toBe(2));
      await act(async () => {
        await refresh;
      });
      await waitFor(() =>
        expect(result.current.holdings.map((h) => h.name)).toEqual(["New Fund"])
      );
    } finally {
      if (original) Object.defineProperty(navigator, "connection", original);
      else delete (navigator as Navigator & { connection?: unknown }).connection;
    }
  });
  it("revalidates when the server reports a changed ledger version", async () => {
    const requests = mockResponses();
    let call = 0;
    apiJsonMock.mockImplementation(async (url: string) => {
      requests.push(url);
      if (url === "/api/meta") {
        return { current_fy: TEST_FY, pans: [], accounts: [], ledger_version: "v1" };
      }
      if (url.startsWith("/api/data-health")) return { scope: "Family" };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings")) {
        call += 1;
        return [holding(call, call === 1 ? "First Fund" : "Second Fund")];
      }
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      throw new Error(`Unhandled ${url}`);
    });
    const { result } = renderHook((props) => useLedgerData(props), {
      initialProps: params(),
    });
    await waitFor(() =>
      expect(result.current.holdings.map((h) => h.name)).toEqual(["First Fund"])
    );
    act(() => result.current.noteLedgerVersion("v1"));
    act(() => result.current.noteLedgerVersion("v1"));
    expect(call).toBe(1);
    act(() => result.current.noteLedgerVersion("v2"));
    await waitFor(() =>
      expect(result.current.holdings.map((h) => h.name)).toEqual(["Second Fund"])
    );
    expect(call).toBe(2);
  });
});

describe("useLedgerData epoch invalidation", () => {
  it("never flashes stale empty Data Health payload when navigating back after a write", async () => {
    const emptyHealth = {
      scope: "Family",
      empty: true,
      summary: { attention_count: 0 },
      sources: [],
      items: [],
    };
    const freshHealth = {
      scope: "Family",
      empty: false,
      summary: { attention_count: 1 },
      sources: [
        { source_kind: "cas", account_id: 1, source_label: "CAMS CAS", account_label: "Primary", due: false },
      ],
      items: [{ key: "k1", code: "missing_price" }],
    };
    const nextHealth = deferred<typeof freshHealth>();
    let healthCall = 0;

    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) {
        healthCall += 1;
        return healthCall === 1 ? emptyHealth : nextHealth.promise;
      }
      if (url === "/api/imports") return [];
      if (url === "/api/jobs") return [];
      if (url === "/api/settings/summary") return {};
      if (url.startsWith("/api/overview")) return { net_worth: "100" };
      if (url === "/api/data-mode") return { data_mode: "real", ledger_version: "v2" };
      throw new Error(`Unhandled ${url}`);
    });

    const snapshots: Array<{
      tab: string;
      loaded: boolean;
      sourcesCount: number | null;
    }> = [];
    const { result, rerender } = renderHook(
      (props) => {
        const value = useLedgerData(props);
        snapshots.push({
          tab: props.tab,
          loaded: Boolean(value.loadedTabs.health),
          sourcesCount:
            (value.dataHealth as { sources?: unknown[] } | null)?.sources?.length ?? null,
        });
        return value;
      },
      { initialProps: params({ tab: "health" }) }
    );

    await waitFor(() =>
      expect(result.current.loadedTabs.health).toBe(true)
    );
    expect(
      (result.current.dataHealth as unknown as typeof emptyHealth).sources
    ).toHaveLength(0);

    // Move to Inbox and commit a write (epoch 0 -> 1).
    rerender(params({ tab: "inbox" }));
    await waitFor(() => expect(result.current.loadedTabs.inbox).toBe(true));

    await act(async () => {
      await result.current.refreshAfterWrite();
    });

    const beforeNavigate = snapshots.length;
    rerender(params({ tab: "health" }));

    // While epoch 1 /api/data-health is still in flight, stale epoch-0 empty data must never flash.
    await waitFor(() => expect(healthCall).toBeGreaterThanOrEqual(2));
    const loadingSnapshots = snapshots.slice(beforeNavigate);
    expect(loadingSnapshots.length).toBeGreaterThan(0);
    for (const snap of loadingSnapshots) {
      expect(snap.loaded).toBe(false);
      expect(snap.sourcesCount).toBeNull();
    }

    await act(async () => {
      nextHealth.resolve(freshHealth);
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(
        (result.current.dataHealth as unknown as typeof freshHealth)?.sources
      ).toHaveLength(1)
    );
    expect(result.current.loadedTabs.health).toBe(true);
  });

  it("never flashes stale empty Look-through payload when navigating back after a write", async () => {
    const emptyLookThrough = {
      total_value: null,
      funds: [],
      uncovered_holdings: [],
      underlying_stocks: [],
      coverage_pct: null,
      overlap_pairs: [],
    };
    const freshLookThrough = {
      total_value: "500000",
      funds: [{ instrument_id: 1, name: "Nifty 50 Index", value: "500000" }],
      uncovered_holdings: [],
      underlying_stocks: [{ isin: "INE002A01018", name: "Reliance", value: "50000" }],
      coverage_pct: "90.0",
      overlap_pairs: [],
    };
    const nextLookThrough = deferred<typeof freshLookThrough>();
    let lookThroughCall = 0;

    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family", summary: { attention_count: 0 } };
      if (url.startsWith("/api/analytics/look-through")) {
        lookThroughCall += 1;
        return lookThroughCall === 1 ? emptyLookThrough : nextLookThrough.promise;
      }
      if (url === "/api/imports") return [];
      if (url === "/api/jobs") return [];
      if (url === "/api/settings/summary") return {};
      if (url.startsWith("/api/overview")) return { net_worth: "500000" };
      if (url === "/api/data-mode") return { data_mode: "real", ledger_version: "v2" };
      throw new Error(`Unhandled ${url}`);
    });

    const snapshots: Array<{
      tab: string;
      loaded: boolean;
      totalValue: string | null | undefined;
    }> = [];
    const { result, rerender } = renderHook(
      (props) => {
        const value = useLedgerData(props);
        snapshots.push({
          tab: props.tab,
          loaded: Boolean(value.loadedTabs.overlap),
          totalValue: value.lookThrough ? value.lookThrough.total_value : undefined,
        });
        return value;
      },
      { initialProps: params({ tab: "overlap" }) }
    );

    await waitFor(() => expect(result.current.loadedTabs.overlap).toBe(true));
    expect((result.current.lookThrough as unknown as typeof emptyLookThrough).total_value).toBeNull();

    rerender(params({ tab: "inbox" }));
    await waitFor(() => expect(result.current.loadedTabs.inbox).toBe(true));

    await act(async () => {
      await result.current.refreshAfterWrite();
    });

    const beforeNavigate = snapshots.length;
    rerender(params({ tab: "overlap" }));

    await waitFor(() => expect(lookThroughCall).toBe(2));
    const loadingSnapshots = snapshots.slice(beforeNavigate);
    expect(loadingSnapshots.length).toBeGreaterThan(0);
    for (const snap of loadingSnapshots) {
      expect(snap.loaded).toBe(false);
      expect(snap.totalValue).toBeUndefined();
    }

    await act(async () => {
      nextLookThrough.resolve(freshLookThrough);
      await Promise.resolve();
    });

    await waitFor(() =>
      expect((result.current.lookThrough as unknown as typeof freshLookThrough)?.total_value).toBe(
        "500000"
      )
    );
    expect(result.current.loadedTabs.overlap).toBe(true);
  });

  it("never flashes stale empty Holdings payload when navigating back after a write", async () => {
    const nextHoldings = deferred<unknown[]>();
    let holdingsCall = 0;

    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family", summary: { attention_count: 0 } };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings")) {
        holdingsCall += 1;
        return holdingsCall === 1 ? [] : nextHoldings.promise;
      }
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      if (url === "/api/imports") return [];
      if (url === "/api/jobs") return [];
      if (url === "/api/settings/summary") return {};
      if (url.startsWith("/api/overview")) return { net_worth: "100" };
      if (url === "/api/data-mode") return { data_mode: "real", ledger_version: "v2" };
      throw new Error(`Unhandled ${url}`);
    });

    const snapshots: Array<{ loaded: boolean; count: number }> = [];
    const { result, rerender } = renderHook(
      (props) => {
        const value = useLedgerData(props);
        if (props.tab === "holdings") {
          snapshots.push({
            loaded: Boolean(value.loadedTabs.holdings),
            count: value.holdings.length,
          });
        }
        return value;
      },
      { initialProps: params({ tab: "holdings" }) }
    );

    await waitFor(() => expect(result.current.loadedTabs.holdings).toBe(true));
    expect(result.current.holdings).toHaveLength(0);

    rerender(params({ tab: "inbox" }));
    await waitFor(() => expect(result.current.loadedTabs.inbox).toBe(true));
    await act(async () => {
      await result.current.refreshAfterWrite();
    });

    const beforeNavigate = snapshots.length;
    rerender(params({ tab: "holdings" }));
    await waitFor(() => expect(holdingsCall).toBe(2));

    for (const snap of snapshots.slice(beforeNavigate)) {
      expect(snap.loaded).toBe(false);
      expect(snap.count).toBe(0);
    }

    await act(async () => {
      nextHoldings.resolve([holding(1, "Imported Fund")]);
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.holdings.map((h) => h.name)).toEqual(["Imported Fund"]));
    expect(result.current.loadedTabs.holdings).toBe(true);
  });

  it("ignores a slow Look-through response from an older epoch after a write bump", async () => {
    const slowEpoch0 = deferred<{
      total_value: string | null;
      funds: unknown[];
      uncovered_holdings: unknown[];
      underlying_stocks: unknown[];
    }>();
    const fastEpoch1 = deferred<{
      total_value: string | null;
      funds: unknown[];
      uncovered_holdings: unknown[];
      underlying_stocks: unknown[];
    }>();
    let lookThroughCall = 0;

    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) {
        return { scope: "Family", empty: true, summary: { attention_count: 0 }, sources: [], items: [] };
      }
      if (url.startsWith("/api/analytics/look-through")) {
        lookThroughCall += 1;
        return lookThroughCall === 1 ? slowEpoch0.promise : fastEpoch1.promise;
      }
      if (url === "/api/imports") return [];
      if (url === "/api/jobs") return [];
      if (url === "/api/settings/summary") return {};
      if (url.startsWith("/api/overview")) return { net_worth: "1" };
      if (url === "/api/data-mode") return { data_mode: "real", ledger_version: "v2" };
      throw new Error(`Unhandled ${url}`);
    });

    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params({ tab: "overlap" }),
    });

    await waitFor(() => expect(lookThroughCall).toBe(1));

    // Switch to Inbox and bump the epoch while epoch-0 Look-through is still in flight.
    rerender(params({ tab: "inbox" }));
    await waitFor(() => expect(result.current.loadedTabs.inbox).toBe(true));
    await act(async () => {
      await result.current.refreshAfterWrite();
    });

    // Return to Look-through at epoch 1.
    rerender(params({ tab: "overlap" }));
    await waitFor(() => expect(lookThroughCall).toBe(2));

    // Slow epoch-0 response lands before epoch-1 resolves -> must be ignored.
    await act(async () => {
      slowEpoch0.resolve({
        total_value: null,
        funds: [],
        uncovered_holdings: [],
        underlying_stocks: [],
      });
      await Promise.resolve();
    });
    expect(result.current.lookThrough).toBeNull();
    expect(result.current.loadedTabs.overlap).toBe(false);

    // Epoch-1 resolves with fresh data.
    await act(async () => {
      fastEpoch1.resolve({
        total_value: "999999",
        funds: [{ instrument_id: 1, name: "Nifty 50", value: "999999" }],
        uncovered_holdings: [],
        underlying_stocks: [{ isin: "INE002A01018", name: "Reliance", value: "99999" }],
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.lookThrough?.total_value).toBe("999999"));
    expect(result.current.loadedTabs.overlap).toBe(true);
  });

  it("ignores a slow Data Health response from an older epoch after a write bump", async () => {
    const slowEpoch0 = deferred<{
      scope: string;
      empty: boolean;
      summary: { attention_count: number };
      sources: unknown[];
      items: unknown[];
    }>();
    const fastEpoch1 = deferred<{
      scope: string;
      empty: boolean;
      summary: { attention_count: number };
      sources: unknown[];
      items: unknown[];
    }>();
    let healthCall = 0;

    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) {
        healthCall += 1;
        return healthCall === 1 ? slowEpoch0.promise : fastEpoch1.promise;
      }
      if (url === "/api/imports") return [];
      if (url === "/api/jobs") return [];
      if (url === "/api/settings/summary") return {};
      if (url.startsWith("/api/overview")) return { net_worth: "1" };
      if (url === "/api/data-mode") return { data_mode: "real", ledger_version: "v2" };
      throw new Error(`Unhandled ${url}`);
    });

    const { result } = renderHook((props) => useLedgerData(props), {
      initialProps: params({ tab: "health" }),
    });

    await waitFor(() => expect(healthCall).toBe(1));

    // Trigger epoch bump while epoch-0 Data Health request is still pending.
    let refresh!: Promise<void>;
    act(() => {
      refresh = result.current.refreshData();
    });
    await waitFor(() => expect(healthCall).toBe(2));

    // Late epoch-0 response lands before epoch-1 -> must be ignored.
    await act(async () => {
      slowEpoch0.resolve({
        scope: "Family",
        empty: true,
        summary: { attention_count: 0 },
        sources: [],
        items: [],
      });
      await Promise.resolve();
    });
    expect(result.current.dataHealth).toBeNull();
    expect(result.current.loadedTabs.health).toBe(false);

    // Epoch-1 resolves with fresh data.
    await act(async () => {
      fastEpoch1.resolve({
        scope: "Family",
        empty: false,
        summary: { attention_count: 2 },
        sources: [{ source_kind: "cas", account_id: 1, source_label: "CAMS CAS", account_label: "Primary", due: false }],
        items: [],
      });
      await refresh;
    });
    await waitFor(() => expect(result.current.dataHealth?.sources).toHaveLength(1));
    expect(result.current.loadedTabs.health).toBe(true);
  });

  it("drops active-tab retention once the user navigates away before refresh finishes", async () => {
    const nextHoldings = deferred<unknown[]>();
    let holdingsCall = 0;

    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family", summary: { attention_count: 0 } };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings")) {
        holdingsCall += 1;
        return holdingsCall === 1 ? [holding(1, "Old")] : nextHoldings.promise;
      }
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      if (url === "/api/imports") return [];
      if (url === "/api/jobs") return [];
      if (url === "/api/settings/summary") return {};
      throw new Error(`Unhandled ${url}`);
    });

    const { result, rerender } = renderHook((props) => useLedgerData(props), {
      initialProps: params({ tab: "holdings" }),
    });
    await waitFor(() => expect(result.current.holdings.map((h) => h.name)).toEqual(["Old"]));

    act(() => {
      void result.current.refreshData();
    });
    await waitFor(() => expect(holdingsCall).toBe(2));
    // While still on Holdings, retained data remains visible during revalidation.
    expect(result.current.holdings.map((h) => h.name)).toEqual(["Old"]);
    expect(result.current.loadedTabs.holdings).toBe(true);

    // Navigate away and back before epoch-1 resolves -> no longer retained, shows loading state.
    rerender(params({ tab: "inbox" }));
    await waitFor(() => expect(result.current.loadedTabs.inbox).toBe(true));

    rerender(params({ tab: "holdings" }));
    expect(result.current.loadedTabs.holdings).toBe(false);
    expect(result.current.holdings).toHaveLength(0);

    await act(async () => {
      nextHoldings.resolve([holding(2, "New")]);
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.holdings.map((h) => h.name)).toEqual(["New"]));
    expect(result.current.loadedTabs.holdings).toBe(true);
  });

  it("never hydrates an older-epoch period cache entry on Overview", async () => {
    const nextMax = deferred<{ net_worth: string }>();
    let maxCall = 0;

    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family", summary: { attention_count: 0 } };
      if (url.startsWith("/api/overview")) {
        if (url.includes("period=MAX")) {
          maxCall += 1;
          return maxCall === 1 ? { net_worth: "0" } : nextMax.promise;
        }
        return { net_worth: "12345" };
      }
      if (url === "/api/imports") return [];
      if (url === "/api/jobs") return [];
      if (url === "/api/settings/summary") return {};
      if (url === "/api/data-mode") return { data_mode: "real", ledger_version: "v2" };
      throw new Error(`Unhandled ${url}`);
    });

    const snapshots: Array<string | null> = [];
    const { result, rerender } = renderHook(
      (props) => {
        const value = useLedgerData(props);
        if (props.tab === "overview" && props.selectedPeriod === "MAX") {
          snapshots.push((value.overview as { net_worth?: string } | null)?.net_worth ?? null);
        }
        return value;
      },
      { initialProps: params({ tab: "overview", selectedPeriod: "1Y" }) }
    );
    await waitFor(() =>
      expect((result.current.overview as { net_worth?: string } | null)?.net_worth).toBe("12345")
    );

    rerender(params({ tab: "overview", selectedPeriod: "MAX" }));
    await waitFor(() =>
      expect((result.current.overview as { net_worth?: string } | null)?.net_worth).toBe("0")
    );

    rerender(params({ tab: "inbox", selectedPeriod: "1Y" }));
    await waitFor(() => expect(result.current.loadedTabs.inbox).toBe(true));
    await act(async () => {
      await result.current.refreshAfterWrite();
    });

    // Overview 1Y is refetched by refreshAfterWrite; wait for it to land at epoch 1.
    await waitFor(() =>
      expect((result.current.overview as { net_worth?: string } | null)?.net_worth).toBe("12345")
    );

    const beforeMax = snapshots.length;
    rerender(params({ tab: "overview", selectedPeriod: "MAX" }));
    await waitFor(() => expect(maxCall).toBe(2));

    // Must keep showing the epoch-1 1Y payload while epoch-1 MAX loads, never stale epoch-0 "0".
    expect(snapshots.slice(beforeMax).includes("0")).toBe(false);

    await act(async () => {
      nextMax.resolve({ net_worth: "99999" });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect((result.current.overview as { net_worth?: string } | null)?.net_worth).toBe("99999")
    );
  });

  it("never restores stale empty Look-through data on a second epoch bump while loading", async () => {
    const emptyLookThrough = {
      total_value: null,
      funds: [],
      uncovered_holdings: [],
      underlying_stocks: [],
      coverage_pct: null,
      overlap_pairs: [],
    };
    const epoch1LookThrough = deferred<typeof emptyLookThrough>();
    const epoch2LookThrough = deferred<{
      total_value: string;
      funds: Array<{ instrument_id: number; name: string; value: string }>;
      uncovered_holdings: unknown[];
      underlying_stocks: Array<{ isin: string; name: string; value: string }>;
      coverage_pct: string;
      overlap_pairs: unknown[];
    }>();
    let lookThroughCall = 0;

    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") {
        return { current_fy: TEST_FY, pans: [], accounts: [], ledger_version: "v1" };
      }
      if (url.startsWith("/api/data-health")) {
        return { scope: "Family", empty: true, summary: { attention_count: 0 }, sources: [], items: [] };
      }
      if (url.startsWith("/api/analytics/look-through")) {
        lookThroughCall += 1;
        if (lookThroughCall === 1) return emptyLookThrough;
        if (lookThroughCall === 2) return epoch1LookThrough.promise;
        return epoch2LookThrough.promise;
      }
      if (url === "/api/imports") return [];
      if (url === "/api/jobs") return [];
      if (url === "/api/settings/summary") return {};
      if (url.startsWith("/api/overview")) return { net_worth: "500000" };
      if (url === "/api/data-mode") return { data_mode: "real", ledger_version: "v2" };
      throw new Error(`Unhandled ${url}`);
    });

    const snapshots: Array<{ loaded: boolean; hasData: boolean }> = [];
    const { result, rerender } = renderHook(
      (props) => {
        const value = useLedgerData(props);
        if (props.tab === "overlap" && value.dataEpoch > 0) {
          snapshots.push({
            loaded: Boolean(value.loadedTabs.overlap),
            hasData: value.lookThrough !== null,
          });
        }
        return value;
      },
      { initialProps: params({ tab: "overlap" }) }
    );

    // Epoch 0: empty Look-through loaded.
    await waitFor(() => expect(result.current.loadedTabs.overlap).toBe(true));
    expect(result.current.lookThrough?.total_value).toBeNull();

    // Go to Inbox and import CSV (epoch 0 -> 1).
    rerender(params({ tab: "inbox" }));
    await waitFor(() => expect(result.current.loadedTabs.inbox).toBe(true));
    await act(async () => {
      await result.current.refreshAfterWrite();
    });

    // Navigate to Look-through; epoch 1 request stays in flight.
    rerender(params({ tab: "overlap" }));
    await waitFor(() => expect(lookThroughCall).toBe(2));
    expect(result.current.loadedTabs.overlap).toBe(false);
    expect(result.current.lookThrough).toBeNull();

    // While epoch 1 is still loading, /api/data-mode reports changed ledger_version -> epoch 2.
    act(() => {
      result.current.noteLedgerVersion("v3");
    });
    await waitFor(() => expect(lookThroughCall).toBe(3));
    expect(result.current.dataEpoch).toBe(2);

    // Epoch-0 empty data must NEVER have been retained across epoch 1 -> 2.
    expect(snapshots.length).toBeGreaterThan(0);
    for (const snap of snapshots) {
      expect(snap.loaded).toBe(false);
      expect(snap.hasData).toBe(false);
    }

    await act(async () => {
      epoch2LookThrough.resolve({
        total_value: "500000",
        funds: [{ instrument_id: 1, name: "Nifty 50", value: "500000" }],
        uncovered_holdings: [],
        underlying_stocks: [{ isin: "INE002A01018", name: "Reliance", value: "50000" }],
        coverage_pct: "100",
        overlap_pairs: [],
      });
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.lookThrough?.total_value).toBe("500000"));
    expect(result.current.loadedTabs.overlap).toBe(true);
  });

  it("never restores stale empty Look-through data when retrying a failed epoch-1 fetch", async () => {
    const emptyLookThrough = {
      total_value: null,
      funds: [],
      uncovered_holdings: [],
      underlying_stocks: [],
      coverage_pct: null,
      overlap_pairs: [],
    };
    const epoch2LookThrough = deferred<{
      total_value: string;
      funds: Array<{ instrument_id: number; name: string; value: string }>;
      uncovered_holdings: unknown[];
      underlying_stocks: Array<{ isin: string; name: string; value: string }>;
      coverage_pct: string;
      overlap_pairs: unknown[];
    }>();
    let lookThroughCall = 0;

    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) {
        return { scope: "Family", empty: true, summary: { attention_count: 0 }, sources: [], items: [] };
      }
      if (url.startsWith("/api/analytics/look-through")) {
        lookThroughCall += 1;
        if (lookThroughCall === 1) return emptyLookThrough;
        if (lookThroughCall === 2) throw new Error("Temporary failure");
        return epoch2LookThrough.promise;
      }
      if (url === "/api/imports") return [];
      if (url === "/api/jobs") return [];
      if (url === "/api/settings/summary") return {};
      if (url.startsWith("/api/overview")) return { net_worth: "500000" };
      if (url === "/api/data-mode") return { data_mode: "real", ledger_version: "v2" };
      throw new Error(`Unhandled ${url}`);
    });

    const snapshots: Array<{ loaded: boolean; hasData: boolean }> = [];
    const { result, rerender } = renderHook(
      (props) => {
        const value = useLedgerData(props);
        if (props.tab === "overlap" && value.dataEpoch > 0) {
          snapshots.push({
            loaded: Boolean(value.loadedTabs.overlap),
            hasData: value.lookThrough !== null,
          });
        }
        return value;
      },
      { initialProps: params({ tab: "overlap" }) }
    );

    // Epoch 0: empty Look-through loaded.
    await waitFor(() => expect(result.current.loadedTabs.overlap).toBe(true));

    // Go to Inbox and import (epoch 0 -> 1).
    rerender(params({ tab: "inbox" }));
    await waitFor(() => expect(result.current.loadedTabs.inbox).toBe(true));
    await act(async () => {
      await result.current.refreshAfterWrite();
    });

    // Navigate to Look-through; epoch 1 fails.
    rerender(params({ tab: "overlap" }));
    await waitFor(() => expect(result.current.tabError).toBe("Temporary failure"));
    expect(result.current.loadedTabs.overlap).toBe(false);
    expect(result.current.lookThrough).toBeNull();

    // Retry (epoch 1 -> 2): stale empty epoch-0 data must NEVER reappear.
    let retryPromise!: Promise<void>;
    act(() => {
      retryPromise = result.current.refreshData();
    });
    await waitFor(() => expect(lookThroughCall).toBe(3));
    for (const snap of snapshots) {
      expect(snap.loaded).toBe(false);
      expect(snap.hasData).toBe(false);
    }

    await act(async () => {
      epoch2LookThrough.resolve({
        total_value: "750000",
        funds: [{ instrument_id: 1, name: "Sensex Fund", value: "750000" }],
        uncovered_holdings: [],
        underlying_stocks: [{ isin: "INE002A01018", name: "Reliance", value: "75000" }],
        coverage_pct: "100",
        overlap_pairs: [],
      });
      await retryPromise;
    });

    await waitFor(() => expect(result.current.lookThrough?.total_value).toBe("750000"));
    expect(result.current.loadedTabs.overlap).toBe(true);
    expect(result.current.tabError).toBeNull();
  });

  it("does not retain Look-through when an Inbox write finishes after navigating to Look-through", async () => {
    const emptyLookThrough = {
      total_value: null,
      funds: [],
      uncovered_holdings: [],
      underlying_stocks: [],
      coverage_pct: null,
      overlap_pairs: [],
    };
    const epoch1LookThrough = deferred<{
      total_value: string;
      funds: Array<{ instrument_id: number; name: string; value: string }>;
      uncovered_holdings: unknown[];
      underlying_stocks: Array<{ isin: string; name: string; value: string }>;
      coverage_pct: string;
      overlap_pairs: unknown[];
    }>();
    let lookThroughCall = 0;

    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) {
        return { scope: "Family", empty: true, summary: { attention_count: 0 }, sources: [], items: [] };
      }
      if (url.startsWith("/api/analytics/look-through")) {
        lookThroughCall += 1;
        return lookThroughCall === 1 ? emptyLookThrough : epoch1LookThrough.promise;
      }
      if (url === "/api/imports") return [];
      if (url === "/api/jobs") return [];
      if (url === "/api/settings/summary") return {};
      if (url.startsWith("/api/overview")) return { net_worth: "500000" };
      if (url === "/api/data-mode") return { data_mode: "real", ledger_version: "v2" };
      throw new Error(`Unhandled ${url}`);
    });

    const snapshots: Array<{ loaded: boolean; hasData: boolean }> = [];
    const { result, rerender } = renderHook(
      (props) => {
        const value = useLedgerData(props);
        if (props.tab === "overlap" && value.dataEpoch > 0) {
          snapshots.push({
            loaded: Boolean(value.loadedTabs.overlap),
            hasData: value.lookThrough !== null,
          });
        }
        return value;
      },
      { initialProps: params({ tab: "overlap" }) }
    );

    // Preload empty Look-through at epoch 0.
    await waitFor(() => expect(result.current.loadedTabs.overlap).toBe(true));

    // Move to Inbox and capture the refreshAfterWrite closure owned by the Inbox write.
    rerender(params({ tab: "inbox" }));
    await waitFor(() => expect(result.current.loadedTabs.inbox).toBe(true));
    const inboxRefreshAfterWrite = result.current.refreshAfterWrite;

    // User navigates to Look-through BEFORE the Inbox write resolves.
    rerender(params({ tab: "overlap" }));
    await waitFor(() => expect(result.current.loadedTabs.overlap).toBe(true));

    // Now the stale Inbox write finishes and fires its captured refreshAfterWrite.
    await act(async () => {
      await inboxRefreshAfterWrite();
    });

    await waitFor(() => expect(lookThroughCall).toBe(2));
    // Look-through was NOT the tab being refreshed by the Inbox write, so stale empty epoch-0
    // data must NOT be retained while epoch 1 loads.
    expect(snapshots.length).toBeGreaterThan(0);
    for (const snap of snapshots) {
      expect(snap.loaded).toBe(false);
      expect(snap.hasData).toBe(false);
    }

    await act(async () => {
      epoch1LookThrough.resolve({
        total_value: "600000",
        funds: [{ instrument_id: 1, name: "Midcap Fund", value: "600000" }],
        uncovered_holdings: [],
        underlying_stocks: [{ isin: "INE002A01018", name: "Reliance", value: "60000" }],
        coverage_pct: "100",
        overlap_pairs: [],
      });
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.lookThrough?.total_value).toBe("600000"));
    expect(result.current.loadedTabs.overlap).toBe(true);
  });

  it("keeps active tab mounted across Try again after a failed scope switch", async () => {
    let mfCalls = 0;
    const retryMf = deferred<unknown>();
    apiJsonMock.mockImplementation(async (url: string) => {
      if (url === "/api/meta") return { current_fy: TEST_FY, pans: [], accounts: [] };
      if (url.startsWith("/api/data-health")) return { scope: "Family", summary: { attention_count: 0 } };
      if (url.startsWith("/api/holdings/summary")) return {};
      if (url.startsWith("/api/holdings?") && url.includes("bucket=stocks")) {
        return [holding(1, "Infosys")];
      }
      if (url.startsWith("/api/holdings?") && url.includes("bucket=mutual_funds")) {
        mfCalls += 1;
        if (mfCalls === 1) {
          throw new Error("Simulated failure");
        }
        return retryMf.promise;
      }
      if (url.startsWith("/api/holdings")) return [];
      if (url.startsWith("/api/lots")) return [];
      if (url.startsWith("/api/events")) return [];
      if (url.startsWith("/api/unmatched-sales")) return [];
      if (url.startsWith("/api/overview")) return { net_worth: "100" };
      if (url === "/api/data-mode") return { data_mode: "real", ledger_version: "v1" };
      throw new Error(`Unhandled ${url}`);
    });

    const { result, rerender } = renderHook(
      (props) => useLedgerData(props),
      { initialProps: params({ tab: "holdings", selectedBucket: "stocks" }) }
    );

    await waitFor(() => expect(result.current.loadedTabs.holdings).toBe(true));

    // Switch scope to MFs; first load fails.
    rerender(params({ tab: "holdings", selectedBucket: "mutual_funds" }));
    await waitFor(() => expect(result.current.tabError).toBe("Simulated failure"));
    expect(result.current.loadedTabs.holdings).toBe(true);
    expect(result.current.tabDataStaleForChoice).toBe(true);

    // Click Try again (refreshData): Holdings must remain mounted (loadedTabs.holdings === true)
    // while marked stale for the new scope so local sub-tab state (e.g. Open lots) is preserved.
    act(() => {
      void result.current.refreshData();
    });
    await waitFor(() => expect(mfCalls).toBe(2));
    expect(result.current.loadedTabs.holdings).toBe(true);
    expect(result.current.tabDataStaleForChoice).toBe(true);

    await act(async () => {
      retryMf.resolve([]);
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.tabDataStaleForChoice).toBe(false));
    expect(result.current.loadedTabs.holdings).toBe(true);
    expect(result.current.tabError).toBeNull();
  });
});
