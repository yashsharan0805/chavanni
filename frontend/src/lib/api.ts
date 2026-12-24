/** Fetch JSON and carry structured API errors (including 409 shortfall bodies) to forms. */

let currentDataMode: "real" | "sample" = "real";

/** Remember which data set the page is showing so a leftover tab cannot write after a switch. */
export function setApiDataMode(mode: string): void {
  currentDataMode = mode === "sample" ? "sample" : "real";
}

/** Headers for raw fetches that write data, so a stale tab is refused after a switch. */
export function dataModeHeaders(): Record<string, string> {
  return { "X-Chavanni-Data-Mode": currentDataMode };
}

export interface Shortfall {
  instrument_id: number;
  instrument_name: string;
  account_id: number;
  account_label: string;
  trade_date: string;
  units_short: string;
}

export class ApiError extends Error {
  status: number;
  detail: unknown;
  body: unknown;

  constructor(status: number, message: string, detail: unknown, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
    this.body = body;
  }

  /** Shortfall rows from a 409 oversell refusal, or an empty list. */
  get shortfalls(): Shortfall[] {
    const d = this.detail;
    if (d && typeof d === "object" && Array.isArray((d as { shortfalls?: unknown }).shortfalls)) {
      return (d as { shortfalls: Shortfall[] }).shortfalls;
    }
    return [];
  }
}

function hasSaveKeyBody(init?: RequestInit): boolean {
  if (!init || typeof init.body !== "string") return false;
  try {
    const body = JSON.parse(init.body) as unknown;
    if (!body || typeof body !== "object") return false;
    const key = (body as { save_key?: unknown }).save_key;
    return typeof key === "string" && key.length > 0;
  } catch {
    return false;
  }
}

export async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (url.startsWith("/api/") && !headers.has("X-Chavanni-Data-Mode")) {
    headers.set("X-Chavanni-Data-Mode", currentDataMode);
  }
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers });
  } catch (err) {
    if ((err as { name?: string } | null)?.name === "AbortError") throw err;
    const method = (init?.method || "GET").toUpperCase();
    if (method === "GET" || method === "HEAD") {
      throw new Error("Chavanni can't be reached.");
    }
    if (hasSaveKeyBody(init)) {
      throw new Error(
        "Chavanni can't be reached. The entry may already be saved; pressing Save again in this form is safe."
      );
    }
    throw new Error("Chavanni can't be reached.");
  }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    let body: unknown = null;
    let detail: unknown = null;
    let parsedJson = false;
    try {
      body = await res.json();
      parsedJson = true;
      const b = body as { detail?: unknown } | null;
      detail = b?.detail ?? null;
      if (detail && typeof detail === "object") {
        const d = detail as { message?: unknown };
        msg = typeof d.message === "string" ? d.message : JSON.stringify(detail);
      } else if (detail) {
        msg = String(detail);
      }
    } catch {
      // ignore
    }
    if (!parsedJson && res.status === 501 && url.startsWith("/api/")) {
      msg =
        "API request returned 501 (Not Implemented). Check that Chavanni — not another local server — is running on the API port.";
    }
    throw new ApiError(res.status, msg, detail, body);
  }
  return (await res.json()) as T;
}
