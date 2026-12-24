// @vitest-environment jsdom
import type React from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import type { ImportPreviewResponse } from "../lib/inbox";
import { useInboxImport } from "./useInboxImport";

const KEY = "demat:Manual:ACC-1";
const ASHA = "ABCDE1234F";
const RAVI = "QQQQQ1111Q";
const pans = [
  { pan: RAVI, pan_id: "p1", label: "Ravi", is_primary: true },
  { pan: ASHA, pan_id: "p2", label: "Asha", is_primary: false },
];

function previewOf(detected: string | null): ImportPreviewResponse {
  return {
    preview_token: "t",
    already_imported: false,
    new_count: 1,
    conflict_count: 0,
    question_count: 0,
    warnings: [],
    diff_events: [],
    depository_groups: [],
    unconfirmed_accounts: [
      { account_key: KEY, institution: "Manual", external_id: "ACC-1", detected_pan: detected },
    ],
  } as unknown as ImportPreviewResponse;
}

async function opened(detected: string | null) {
  const onPreview = vi.fn(async (_form: FormData) => previewOf(detected));
  const hook = renderHook(() =>
    useInboxImport({
      onPreview,
      onCommit: vi.fn(),
      onBatchComplete: vi.fn(),
      onRereadImport: vi.fn(),
      pans,
    } as unknown as Parameters<typeof useInboxImport>[0])
  );
  act(() => hook.result.current.addFiles([new File(["x"], "made-up.csv")]));
  await act(async () => 
    hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
  );
  const sentPan = () => {
    const form = onPreview.mock.calls[onPreview.mock.calls.length - 1][0];
    return JSON.parse(String(form.get("pan_confirmations") ?? "{}"))[KEY];
  };
  return { hook, sentPan };
}

describe("fresh database detected PAN", () => {
  it("does not mark the PAN from the file as a manual custom PAN account", async () => {
    const onPreview = vi.fn(async (_form: FormData) => previewOf(ASHA));
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans: [],
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "fresh.csv")]));
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    expect(hook.result.current.panMap[`${KEY}|${ASHA}`]).toBe(ASHA);
    expect(hook.result.current.customPanAccounts).toEqual({});
  });
});

describe("linking a file to an existing account", () => {
  it("brings back the PAN of the file when the link is taken back", async () => {
    const card = `${KEY}|${ASHA}`;
    const { hook, sentPan } = await opened(ASHA);
    expect(hook.result.current.panMap[card]).toBe(ASHA);

    await act(async () => hook.result.current.linkAccount(card, { id: 7, owner_pan: RAVI }));
    await act(async () => hook.result.current.linkAccount(card, { id: 8, owner_pan: RAVI }));
    expect(hook.result.current.accountOverrides).toEqual({ [card]: 8 });
    expect(sentPan()).toBe(RAVI);

    await act(async () => hook.result.current.linkAccount(card, null));
    expect(hook.result.current.accountOverrides).toEqual({});
    expect(hook.result.current.panMap[card]).toBe(ASHA);
    expect(sentPan()).toBe(ASHA);
  });

  it("asks for the PAN again when the file has none, and keeps one picked while linked", async () => {
    const card = KEY;
    const { hook, sentPan } = await opened(null);
    await act(async () => hook.result.current.linkAccount(card, { id: 7, owner_pan: RAVI }));
    await act(async () => hook.result.current.linkAccount(card, null));
    expect(hook.result.current.panMap[card]).toBe("");
    expect(sentPan()).toBeUndefined();

    await act(async () => hook.result.current.linkAccount(card, { id: 7, owner_pan: RAVI }));
    act(() => void hook.result.current.choosePan(card, ASHA));
    await act(async () => hook.result.current.linkAccount(card, null));
    expect(hook.result.current.panMap[card]).toBe(ASHA);
  });
});

describe("two files with the same account name for two people", () => {
  it("shows two cards and sends each file with its own PAN", async () => {
    const onPreview = vi.fn(async (form: FormData) =>
      previewOf((form.get("file") as File).name === "asha.csv" ? ASHA : RAVI)
    );
    const onCommit = vi.fn(async (..._args: unknown[]) => ({
      inserted_events: 1,
      skipped_duplicates: 0,
      inserted_snapshots: 0,
    }));
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit,
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() =>
      hook.result.current.addFiles([new File(["a"], "asha.csv"), new File(["bb"], "ravi.csv")])
    );
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    expect(hook.result.current.mergedAccounts.map((a) => a.detected_pan)).toEqual([ASHA, RAVI]);

    // A link for one person's card isn't used for the other file.
    await act(async () =>
      hook.result.current.linkAccount(`${KEY}|${RAVI}`, { id: 9, owner_pan: RAVI })
    );
    await act(async () => hook.result.current.handleCommit());
    expect(onCommit.mock.calls.map((c) => [c[1], c[5]])).toEqual([
      [{ [KEY]: ASHA }, {}],
      [{ [KEY]: RAVI }, { [KEY]: 9 }],
    ]);
  });
});

describe("a file for an account number that belongs to another person", () => {
  it("fills in nobody and sends only the owner that is picked", async () => {
    const card = `${KEY}|${RAVI}`;
    const onPreview = vi.fn(async (_form: FormData) => {
      const preview = previewOf(RAVI);
      Object.assign(preview.unconfirmed_accounts[0], {
        existing_pan: ASHA,
        owner_conflict: true,
        pan_required: true,
        pan_required_message: "This account belongs to another PAN.",
      });
      return preview;
    });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "ravi.csv")]));
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    expect(hook.result.current.panMap[card]).toBe("");
    expect(hook.result.current.missingPoints).toEqual(["This account belongs to another PAN."]);

    await act(async () =>
      hook.result.current.repreviewWithPanMap(hook.result.current.choosePan(card, ASHA))
    );
    const form = onPreview.mock.calls[onPreview.mock.calls.length - 1][0];
    expect(JSON.parse(String(form.get("pan_confirmations")))[KEY]).toBe(ASHA);
    expect(hook.result.current.missingPoints).toEqual([]);
  });

  it("keeps Commit disabled and shows the server's reason next to the account", async () => {
    const card = `${KEY}|${RAVI}`;
    const message =
      "Account Manual · ACC-1 belongs to PAN ••••••234F, but the file names PAN ••••••111Q.";
    let refuse = false;
    const onPreview = vi.fn(async (_form: FormData) => {
      if (refuse) {
        throw new ApiError(
          400,
          message,
          { code: "owner_conflict", account_key: KEY, message },
          {}
        );
      }
      const preview = previewOf(RAVI);
      Object.assign(preview.unconfirmed_accounts[0], {
        existing_pan: ASHA,
        owner_conflict: true,
        pan_required: true,
        pan_required_message: message,
      });
      return preview;
    });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "ravi.csv")]));
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    expect(hook.result.current.missingPoints).toEqual([message]);

    refuse = true;
    await act(async () =>
      hook.result.current.repreviewWithPanMap(hook.result.current.choosePan(card, RAVI))
    );
    expect(hook.result.current.accountErrors[card]).toBe(message);
    expect(hook.result.current.missingPoints).toEqual([message]);
    expect(hook.result.current.batchItems[0].error).toBeNull();

    refuse = false;
    const goodPreview = previewOf(RAVI);
    goodPreview.unconfirmed_accounts[0].existing_pan = ASHA;
    goodPreview.unconfirmed_accounts[0].owner_conflict = false;
    goodPreview.unconfirmed_accounts[0].pan_required = false;
    goodPreview.unconfirmed_accounts[0].pan_required_message = null;
    onPreview.mockImplementation(async () => goodPreview);
    await act(async () =>
      hook.result.current.repreviewWithPanMap(hook.result.current.choosePan(card, ASHA))
    );
    expect(hook.result.current.accountErrors[card]).toBeUndefined();
    expect(hook.result.current.missingPoints).toEqual([]);
  });

  it("fills in nobody when a column mapping preview meets another person's account", async () => {
    const card = `${KEY}|${RAVI}`;
    const onPreview = vi
      .fn()
      .mockResolvedValueOnce(previewOf(RAVI))
      .mockImplementationOnce(async () => {
        const preview = previewOf(RAVI);
        Object.assign(preview.unconfirmed_accounts[0], {
          existing_pan: ASHA,
          owner_conflict: true,
          pan_required: true,
          pan_required_message: "This account belongs to another PAN.",
        });
        return preview;
      });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "mapped.csv")]));
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    await act(async () =>
      hook.result.current.previewWithMapping(hook.result.current.batchItems[0].id, {
        kind: "shares_etf",
        account_name: "Manual",
      })
    );
    expect(hook.result.current.panMap[card]).toBe("");
    expect(hook.result.current.missingPoints).toEqual(["This account belongs to another PAN."]);
  });
});

describe("column mapping previews keep the choices shown on screen", () => {
  function previewKeys(keys: string[]): ImportPreviewResponse {
    return {
      preview_token: "t",
      already_imported: false,
      new_count: 0,
      conflict_count: 0,
      question_count: 0,
      warnings: [],
      diff_events: [],
      depository_groups: [],
      unconfirmed_accounts: keys.map((key) => ({
        account_key: key,
        institution: "Manual",
        external_id: key,
        detected_pan: null,
      })),
    } as unknown as ImportPreviewResponse;
  }

  it("sends the PANs and account links that are still on screen", async () => {
    const onPreview = vi.fn(async (_form: FormData) => previewKeys([KEY, "demat:Manual:ACC-2"]));
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "mapped.csv")]));
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    act(() => void hook.result.current.choosePan(KEY, RAVI));
    await act(async () =>
      hook.result.current.linkAccount("demat:Manual:ACC-2", { id: 7, owner_pan: ASHA })
    );
    await act(async () =>
      hook.result.current.previewWithMapping(hook.result.current.batchItems[0].id, {
        kind: "shares_etf",
        account_name: "Manual",
      })
    );
    const form = onPreview.mock.calls[onPreview.mock.calls.length - 1][0];
    expect(JSON.parse(String(form.get("pan_confirmations")))).toEqual({
      [KEY]: RAVI,
      "demat:Manual:ACC-2": ASHA,
    });
    expect(JSON.parse(String(form.get("account_overrides")))).toEqual({
      "demat:Manual:ACC-2": 7,
    });
  });

  it("does not reset another queued file's account link when continuing one file", async () => {
    const onPreview = vi.fn(async (form: FormData) => {
      const name = (form.get("file") as File).name;
      return previewKeys([name === "one.csv" ? "demat:Manual:ONE" : "demat:Manual:TWO"]);
    });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() =>
      hook.result.current.addFiles([new File(["a"], "one.csv"), new File(["b"], "two.csv")])
    );
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    await act(async () =>
      hook.result.current.linkAccount("demat:Manual:TWO", { id: 9, owner_pan: RAVI })
    );
    expect(hook.result.current.accountOverrides["demat:Manual:TWO"]).toBe(9);
    const one = hook.result.current.batchItems.find((it) => it.file.name === "one.csv");
    expect(one).toBeTruthy();
    await act(async () =>
      hook.result.current.previewWithMapping(one!.id, {
        kind: "shares_etf",
        account_name: "Manual",
      })
    );
    expect(hook.result.current.accountOverrides["demat:Manual:TWO"]).toBe(9);
    expect(hook.result.current.panMap["demat:Manual:TWO"]).toBe(RAVI);
  });

  // Both ways showed a remembered PAN that the preview hadn't used, so a duplicate trade looked
  // new and was counted twice.
  function mappedHook(accountOf: (form: FormData) => string) {
    const onPreview = vi.fn(async (form: FormData) => {
      const preview = previewKeys([accountOf(form)]);
      const confs = JSON.parse(String(form.get("pan_confirmations") ?? "{}"));
      // The server finds the same trade only when it knows whose account this is.
      preview.conflict_count = confs[accountOf(form)] === RAVI ? 1 : 0;
      return preview;
    });
    return renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
  }
  const accountIn = (form: FormData) =>
    `demat:Manual:${JSON.parse(String(form.get("mapping") ?? '{"account_name":"?"}')).account_name}`;

  it("uses the PAN chosen for another file with the same account in the preview", async () => {
    const hook = mappedHook(accountIn);
    act(() =>
      hook.result.current.addFiles([new File(["a"], "one.csv"), new File(["b"], "two.csv")])
    );
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    const [one, two] = hook.result.current.batchItems.map((it) => it.id);
    await act(async () => hook.result.current.previewWithMapping(one, { account_name: "New" }));
    act(() => void hook.result.current.choosePan("demat:Manual:New", RAVI));
    await act(async () => hook.result.current.previewWithMapping(two, { account_name: "New" }));
    const shown = hook.result.current.batchItems.find((it) => it.id === two);
    expect(shown?.preview?.conflict_count).toBe(1);
  });

  it("uses the remembered PAN in the preview when an account name is changed back", async () => {
    const hook = mappedHook(accountIn);
    act(() => hook.result.current.addFiles([new File(["a"], "one.csv")]));
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    const id = hook.result.current.batchItems[0].id;
    await act(async () => hook.result.current.previewWithMapping(id, { account_name: "New" }));
    act(() => void hook.result.current.choosePan("demat:Manual:New", RAVI));
    await act(async () => hook.result.current.previewWithMapping(id, { account_name: "Other" }));
    expect(hook.result.current.batchItems[0].preview?.conflict_count).toBe(0);
    await act(async () => hook.result.current.previewWithMapping(id, { account_name: "New" }));
    expect(hook.result.current.panMap["demat:Manual:New"]).toBe(RAVI);
    expect(hook.result.current.batchItems[0].preview?.conflict_count).toBe(1);
  });
});



describe("preview answers while a choice is being checked", () => {
  it("ignores an older preview answer after a newer PAN choice", async () => {
    const pending: Array<{ pan: string; resolve: (res: ImportPreviewResponse) => void }> = [];
    const onPreview = vi.fn(
      (form: FormData) =>
        new Promise<ImportPreviewResponse>((resolve) => {
          const confs = JSON.parse(String(form.get("pan_confirmations") ?? "{}"));
          pending.push({ pan: confs[KEY] ?? "", resolve });
        })
    );
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "made-up.csv")]));
    const opening = hook.result.current.handlePreview({
      preventDefault: () => {},
    } as React.FormEvent);
    // The first preview has no PAN yet; resolve it with one account card.
    expect(pending.length).toBe(1);
    pending[0].resolve(previewOf(null));
    await act(async () => {
      await opening;
    });
    const card = KEY;
    let first: Promise<void>;
    let second: Promise<void>;
    act(() => {
      const firstChoice = hook.result.current.choosePan(card, ASHA);
      first = hook.result.current.repreviewWithPanMap(firstChoice);
    });
    expect(pending.length).toBe(2);
    act(() => {
      const secondChoice = hook.result.current.choosePan(card, RAVI);
      second = hook.result.current.repreviewWithPanMap(secondChoice);
    });
    // Only one preview is in flight; the newest choice waits for it.
    expect(pending.length).toBe(2);
    expect(hook.result.current.previewing).toBe(true);
    const older = previewOf(ASHA);
    older.conflict_count = 0;
    pending[1].resolve(older);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(pending.length).toBe(3);
    expect(pending[2].pan).toBe(RAVI);
    const newer = previewOf(RAVI);
    newer.conflict_count = 1;
    pending[2].resolve(newer);
    await act(async () => {
      await second;
      await first;
    });
    expect(hook.result.current.previewing).toBe(false);
    expect(hook.result.current.batchItems[0].preview?.conflict_count).toBe(1);
    expect(hook.result.current.panMap[card]).toBe(RAVI);
  });

  it("keeps the account card and its wrong PAN when the column matching changes", async () => {
    const onPreview = vi.fn(async (form: FormData) => {
      const confs = JSON.parse(String(form.get("pan_confirmations") ?? "{}"));
      if (confs[KEY] === "BADPAN") {
        throw new ApiError(400, "Invalid PAN format for Manual", "Invalid PAN format for Manual", {});
      }
      return previewOf(null);
    });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "mapped.csv")]));
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    const id = hook.result.current.batchItems[0].id;
    act(() => void hook.result.current.choosePan(KEY, "BADPAN"));
    await act(async () =>
      hook.result.current.previewWithMapping(id, { kind: "shares_etf", account_name: "Manual" })
    );
    expect(hook.result.current.batchItems[0].preview).not.toBeNull();
    expect(hook.result.current.batchItems[0].preview?.unconfirmed_accounts.map((a) => a.account_key)).toContain(KEY);
    expect(hook.result.current.panMap[KEY]).toBe("BADPAN");
    const form = onPreview.mock.calls[onPreview.mock.calls.length - 1][0];
    expect(JSON.parse(String(form.get("pan_confirmations") ?? "{}"))[KEY]).toBeUndefined();
  });
});

describe("one state number for two files while previews run or fail", () => {
  const TWO = "demat:Manual:TWO";
  const TWO_CARD = `${TWO}|${RAVI}`;

  function previewFor(key: string, detected: string | null = null): ImportPreviewResponse {
    const p = previewOf(detected);
    p.unconfirmed_accounts = [
      {
        account_key: key,
        institution: "Manual",
        external_id: key.split(":")[2],
        detected_pan: detected,
      },
    ] as ImportPreviewResponse["unconfirmed_accounts"];
    return p;
  }

  function makeHook(onPreview: (form: FormData) => Promise<ImportPreviewResponse>, onCommit = vi.fn(async () => ({ inserted_events: 1, skipped_duplicates: 0, inserted_snapshots: 0 }))) {
    return renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit,
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
  }

  it("locks Continue while a slow PAN answer for another file runs, then commits with both answers", async () => {
    let releaseSlow: ((res: ImportPreviewResponse) => void) | null = null;
    const onPreview = vi.fn((form: FormData) => {
      const name = (form.get("file") as File).name;
      const confs = JSON.parse(String(form.get("pan_confirmations") ?? "{}"));
      if (name === "two.csv" && confs[TWO] === RAVI && releaseSlow === null && !released) {
        return new Promise<ImportPreviewResponse>((resolve) => {
          releaseSlow = resolve;
        });
      }
      const res =
        name === "one.csv" ? previewFor(KEY) : previewFor(TWO, RAVI);
      if (name === "two.csv" && confs[TWO] === RAVI) res.conflict_count = 1;
      return Promise.resolve(res);
    });
    let released = false;
    const onCommit = vi.fn(async (..._args: unknown[]) => ({
      inserted_events: 2,
      skipped_duplicates: 0,
      inserted_snapshots: 0,
    }));
    const { result } = makeHook(onPreview, onCommit);
    act(() =>
      result.current.addFiles([new File(["a"], "one.csv"), new File(["bb"], "two.csv")])
    );
    await act(async () =>
      result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    expect(result.current.previewReady).toBe(true);
    const oneId = result.current.batchItems.find((it) => it.file.name === "one.csv")!.id;

    let repreview: Promise<void>;
    act(() => {
      repreview = result.current.repreviewWithPanMap(result.current.choosePan(TWO_CARD, RAVI));
    });
    await vi.waitFor(() => expect(releaseSlow).not.toBeNull());
    expect(result.current.previewing).toBe(true);
    expect(result.current.previewReady).toBe(false);
    const callsBefore = onPreview.mock.calls.length;
    // The matching Continue button is locked while one preview is running.
    await expect(
      result.current.previewWithMapping(oneId, { kind: "shares_etf", account_name: "New" })
    ).rejects.toThrow(/Wait for the preview/);
    expect(onPreview.mock.calls.length).toBe(callsBefore);

    released = true;
    const slowAnswer = previewFor(TWO, RAVI);
    slowAnswer.conflict_count = 1;
    releaseSlow!(slowAnswer);
    await act(async () => {
      await repreview;
    });
    expect(result.current.previewing).toBe(false);
    expect(result.current.previewReady).toBe(true);
    expect(result.current.batchItems.find((it) => it.file.name === "two.csv")?.preview?.conflict_count).toBe(1);
    await act(async () => result.current.handleCommit());
    expect(onCommit).toHaveBeenCalledTimes(2);
    const confsSent = onCommit.mock.calls.map((c) => c[1] as Record<string, string>);
    expect(confsSent).toContainEqual({ [TWO]: RAVI });
  });

  it("ignores a slow matching answer after a PAN change starts a newer preview", async () => {
    let releaseSlow: ((res: ImportPreviewResponse) => void) | null = null;
    const onPreview = vi
      .fn()
      .mockResolvedValueOnce(previewFor(KEY))
      .mockResolvedValueOnce(previewFor(TWO, RAVI))
      .mockImplementationOnce(
        () =>
          new Promise<ImportPreviewResponse>((resolve) => {
            releaseSlow = resolve;
          })
      )
      .mockImplementation(async (form: FormData) => {
        const name = (form.get("file") as File).name;
        const confs = JSON.parse(String(form.get("pan_confirmations") ?? "{}"));
        const res =
          name === "one.csv" ? previewFor(KEY) : previewFor(TWO, RAVI);
        if (name === "two.csv" && confs[TWO] === RAVI) res.conflict_count = 1;
        return res;
      });
    const { result } = makeHook(onPreview);
    act(() =>
      result.current.addFiles([new File(["a"], "one.csv"), new File(["bb"], "two.csv")])
    );
    await act(async () =>
      result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    const one = result.current.batchItems.find((it) => it.file.name === "one.csv")!;
    const mapping = { kind: "shares_etf", account_name: "Slow Map" };
    let slowMatching: Promise<ImportPreviewResponse>;
    let slowHandled: Promise<unknown>;
    act(() => {
      slowMatching = result.current.previewWithMapping(one.id, mapping);
      slowHandled = slowMatching.catch((err) => err);
    });
    await vi.waitFor(() => expect(releaseSlow).not.toBeNull());
    let repreview: Promise<void>;
    act(() => {
      repreview = result.current.repreviewWithPanMap(result.current.choosePan(TWO_CARD, RAVI));
    });
    await act(async () => {
      await repreview;
    });
    expect(result.current.batchItems.find((it) => it.file.name === "one.csv")?.mapping).toEqual(mapping);
    // The slow matching answer is still running, so nothing can be committed yet.
    expect(result.current.previewReady).toBe(false);
    const stale = previewFor(KEY);
    stale.conflict_count = 99;
    releaseSlow!(stale);
    await act(async () => {
      const failure = await slowHandled;
      expect(String(failure)).toMatch(/choices changed/);
    });
    expect(result.current.batchItems.find((it) => it.file.name === "one.csv")?.preview?.conflict_count).toBe(0);
    expect(result.current.previewReady).toBe(true);
  });

  it("does not let Commit use the old preview after a matching preview fails", async () => {
    let failSecond = false;
    const onPreview = vi.fn(async (form: FormData) => {
      const name = (form.get("file") as File).name;
      if (failSecond && form.get("mapping")) throw new ApiError(502, "Request failed", "Request failed", {});
      return previewFor(name === "one.csv" ? KEY : TWO);
    });
    const onCommit = vi.fn(async () => ({
      inserted_events: 1,
      skipped_duplicates: 0,
      inserted_snapshots: 0,
    }));
    const { result } = makeHook(onPreview, onCommit);
    act(() =>
      result.current.addFiles([new File(["a"], "one.csv"), new File(["bb"], "two.csv")])
    );
    await act(async () =>
      result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    const one = result.current.batchItems.find((it) => it.file.name === "one.csv")!;
    expect(result.current.previewReady).toBe(true);
    failSecond = true;
    await act(async () => {
      await expect(
        result.current.previewWithMapping(one.id, { kind: "shares_etf", account_name: "New" })
      ).rejects.toThrow(/Request failed/);
    });
    expect(result.current.previewReady).toBe(false);
    expect(result.current.batchItems.find((it) => it.id === one.id)?.preview).not.toBeNull();
    await act(async () => result.current.handleCommit());
    expect(onCommit).not.toHaveBeenCalled();
    failSecond = false;
    await act(async () => {
      await result.current.previewWithMapping(one.id, {
        kind: "shares_etf",
        account_name: "New",
      });
    });
    expect(result.current.previewReady).toBe(true);
  });

  it("ignores a failing old matching answer in both resolution orders", async () => {
    for (const staleFailsLast of [true, false]) {
      let releaseOld: ((res: ImportPreviewResponse) => void) | null = null;
      let rejectOld: ((err: unknown) => void) | null = null;
      const onPreview = vi
        .fn()
        .mockResolvedValueOnce(previewFor(KEY))
        .mockResolvedValueOnce(previewFor(TWO, RAVI))
        .mockImplementationOnce(
          () =>
            new Promise<ImportPreviewResponse>((resolve, reject) => {
              releaseOld = resolve;
              rejectOld = reject;
            })
        )
        .mockImplementation(async (form: FormData) => {
          const name = (form.get("file") as File).name;
          const res =
            name === "one.csv" ? previewFor(KEY) : previewFor(TWO, RAVI);
          if (name === "two.csv") res.conflict_count = 1;
          return res;
        });
      const { result } = makeHook(onPreview);
      act(() =>
        result.current.addFiles([new File(["a"], "one.csv"), new File(["bb"], "two.csv")])
      );
      await act(async () =>
        result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
      );
      const one = result.current.batchItems.find((it) => it.file.name === "one.csv")!;
      let oldHandled: Promise<unknown>;
      act(() => {
        const oldMapping = result.current.previewWithMapping(one.id, {
          kind: "shares_etf",
          account_name: "Old",
        });
        oldHandled = oldMapping.then(
          () => null,
          (err: unknown) => err
        );
      });
      await vi.waitFor(() => expect(releaseOld).not.toBeNull());
      let repreview: Promise<void>;
      act(() => {
        repreview = result.current.repreviewWithPanMap(result.current.choosePan(TWO_CARD, RAVI));
      });
      if (staleFailsLast) {
        await act(async () => {
          await repreview;
        });
        rejectOld!(new ApiError(502, "Old failed", "Old failed", {}));
      } else {
        rejectOld!(new ApiError(502, "Old failed", "Old failed", {}));
        await act(async () => {
          await repreview;
        });
      }
      await act(async () => {
        const failure = await oldHandled!;
        expect(failure).toBeInstanceOf(Error);
      });
      expect(result.current.previewReady).toBe(true);
      expect(result.current.batchItems.find((it) => it.file.name === "one.csv")?.error).toBeNull();
      expect(result.current.batchItems.find((it) => it.file.name === "two.csv")?.preview?.conflict_count).toBe(1);
    }
  });
});

describe("answers of other files, saved matching and unreadable files", () => {
  function fullPreview(overrides: Partial<ImportPreviewResponse> = {}): ImportPreviewResponse {
    return {
      preview_token: "tok",
      file_sha256: "sha",
      filename: "x.csv",
      source_kind: "chavanni_csv",
      parser_version: "v1",
      already_imported: false,
      existing_import_id: null,
      new_count: 1,
      duplicate_count: 0,
      conflict_count: 0,
      skipped_before_count: 0,
      settles_count: 0,
      question_count: 0,
      snapshot_count: 0,
      unconfirmed_accounts: [],
      diff_events: [],
      depository_groups: [],
      settled_depository: [],
      warnings: [],
      used_saved_mapping: false,
      ...overrides,
    } as unknown as ImportPreviewResponse;
  }

  function conflictRow(quantity = "4", amount = "400") {
    return {
      row_index: 5,
      status: "conflict",
      reason: "Equal old row",
      account_key: KEY,
      account_label: "Manual · ACC-1",
      instrument_key: "eq:INFY",
      instrument_name: "Infosys Ltd",
      isin: "INE009A01021",
      event_type: "BUY",
      trade_date: ["2026", "04", "10"].join("-"),
      quantity,
      price: "100",
      amount,
      fees: "0",
      settled_quantity: "0",
      skipped_before: false,
    };
  }

  it("keeps Keep both on another file when only the first file's matching changes", async () => {
    const onPreview = vi.fn(async (form: FormData) => {
      const name = (form.get("file") as File).name;
      if (name === "one.csv") return fullPreview({ preview_token: "one", filename: name });
      return fullPreview({
        preview_token: "two",
        filename: name,
        new_count: 0,
        conflict_count: 1,
        diff_events: [conflictRow()] as ImportPreviewResponse["diff_events"],
      });
    });
    const onCommit = vi.fn(async (..._args: unknown[]) => ({
      inserted_events: 1,
      skipped_duplicates: 0,
      inserted_snapshots: 0,
    }));
    const { result } = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit,
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => result.current.addFiles([new File(["a"], "one.csv"), new File(["bb"], "two.csv")]));
    await act(async () =>
      result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    const two = result.current.batchItems.find((it) => it.file.name === "two.csv")!;
    act(() => result.current.setAnswers(two.id, { conflictResolutions: { 5: "keep_both" } }));
    const one = result.current.batchItems.find((it) => it.file.name === "one.csv")!;
    await act(async () =>
      result.current.previewWithMapping(one.id, { kind: "shares_etf", account_name: "One" })
    );
    const twoAfter = result.current.batchItems.find((it) => it.id === two.id)!;
    expect(twoAfter.conflictResolutions[5]).toBe("keep_both");
    expect(twoAfter.answerNotice).toBeNull();
    expect(result.current.previewReady).toBe(true);
    await act(async () => result.current.handleCommit());
    const call = onCommit.mock.calls.find((args) => args[0] === "two");
    expect(call).toBeTruthy();
    expect(call![3]).toEqual({ 5: "keep_both" });
  });

  it("says visibly when a saved answer no longer fits a changed row", async () => {
    let changed = false;
    const onPreview = vi.fn(async (form: FormData) => {
      const name = (form.get("file") as File).name;
      if (name === "one.csv") return fullPreview({ preview_token: "one", filename: name });
      return fullPreview({
        preview_token: "two",
        filename: name,
        new_count: 0,
        conflict_count: 1,
        diff_events: [
          (changed ? conflictRow("5", "500") : conflictRow()) as ImportPreviewResponse["diff_events"][number],
        ],
      });
    });
    const { result } = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => result.current.addFiles([new File(["a"], "one.csv"), new File(["bb"], "two.csv")]));
    await act(async () =>
      result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    const two = result.current.batchItems.find((it) => it.file.name === "two.csv")!;
    act(() => result.current.setAnswers(two.id, { conflictResolutions: { 5: "keep_both" } }));
    changed = true;
    const one = result.current.batchItems.find((it) => it.file.name === "one.csv")!;
    await act(async () =>
      result.current.previewWithMapping(one.id, { kind: "shares_etf", account_name: "One" })
    );
    const twoAfter = result.current.batchItems.find((it) => it.id === two.id)!;
    expect(twoAfter.conflictResolutions[5]).toBe("skip");
    expect(twoAfter.answerNotice).toContain("Row 6");
    expect(twoAfter.answerNotice).toContain("no longer fits");
  });

  it("previews a saved-matching file again beside a hand-matched file and commits both", async () => {
    const savedMapping = { kind: "shares_etf", account_name: "Saved Account", fields: ["date", "type"] };
    const onPreview = vi.fn(async (form: FormData) => {
      const name = (form.get("file") as File).name;
      return fullPreview({
        preview_token: name === "saved.csv" ? "saved" : "hand",
        filename: name,
        source_kind: "column_mapping",
        column_mapping: name === "saved.csv" ? savedMapping : { kind: "shares_etf", account_name: "Hand" },
      });
    });
    const onCommit = vi.fn(async (..._args: unknown[]) => ({
      inserted_events: 1,
      skipped_duplicates: 0,
      inserted_snapshots: 0,
    }));
    const { result } = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit,
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() =>
      result.current.addFiles([new File(["a"], "saved.csv"), new File(["bb"], "hand.csv")])
    );
    await act(async () =>
      result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    const hand = result.current.batchItems.find((it) => it.file.name === "hand.csv")!;
    await act(async () =>
      result.current.previewWithMapping(hand.id, { kind: "shares_etf", account_name: "Hand" })
    );
    const savedCall = onPreview.mock.calls.find((args) => {
      const form = args[0] as FormData;
      return (form.get("file") as File).name === "saved.csv" && form.get("mapping");
    });
    expect(savedCall).toBeTruthy();
    expect(JSON.parse(String((savedCall![0] as FormData).get("mapping"))).account_name).toBe(
      "Saved Account"
    );
    expect(result.current.previewReady).toBe(true);
    await act(async () => result.current.handleCommit());
    expect(onCommit.mock.calls.map((args) => args[0]).sort()).toEqual(["hand", "saved"]);
  });

  it("commits good files beside an unreadable one and names the bad file", async () => {
    const onPreview = vi.fn(async (form: FormData) => {
      const name = (form.get("file") as File).name;
      if (name === "bad.csv") throw new ApiError(400, "This file can't be read", "This file can't be read", {});
      return fullPreview({ preview_token: "good", filename: name });
    });
    const onCommit = vi.fn(async (..._args: unknown[]) => ({
      inserted_events: 1,
      skipped_duplicates: 0,
      inserted_snapshots: 0,
    }));
    const { result } = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit,
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => result.current.addFiles([new File(["a"], "good.csv"), new File(["bb"], "bad.csv")]));
    await act(async () =>
      result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    expect(result.current.previewReady).toBe(true);
    await act(async () => result.current.handleCommit());
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(result.current.commitResult).toContain("Could not read: bad.csv");
  });

  it("says why Commit is off when nothing could be read or the preview is pending", async () => {
    const onPreview = vi.fn(async (_form: FormData) => {
      throw new ApiError(400, "This file can't be read", "This file can't be read", {});
    });
    const { result } = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => result.current.addFiles([new File(["a"], "bad.csv")]));
    await act(async () =>
      result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    expect(result.current.previewReady).toBe(false);
    expect(result.current.commitBlockedReason).toContain("No file could be read");
  });
});

describe("a Commit click during a preview never commits by itself", () => {
  it("does not remember the click after Preview diff and a PAN change", async () => {
    let resolveSecond: ((value: ImportPreviewResponse) => void) | null = null;
    let calls = 0;
    const onPreview = vi.fn(async (_form: FormData) => {
      calls += 1;
      if (calls === 2) {
        return await new Promise<ImportPreviewResponse>((resolve) => {
          resolveSecond = resolve;
        });
      }
      return previewOf(ASHA);
    });
    const onCommit = vi.fn(async () => ({
      inserted_events: 1,
      skipped_duplicates: 0,
      inserted_snapshots: 0,
    }));
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit,
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "made-up.csv")]));
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    // Press Preview diff again, then press Commit while it is still reading.
    let pendingPreview: Promise<void> = Promise.resolve();
    act(() => {
      pendingPreview = hook.result.current.handlePreview({
        preventDefault: () => {},
      } as React.FormEvent);
    });
    await vi.waitFor(() => expect(resolveSecond).not.toBeNull());
    await act(async () => {
      await hook.result.current.handleCommit();
    });
    resolveSecond!(previewOf(ASHA));
    await act(async () => {
      await pendingPreview;
    });
    await act(async () =>
      hook.result.current.repreviewWithPanMap(hook.result.current.choosePan(KEY, RAVI))
    );
    expect(onCommit).not.toHaveBeenCalled();

    // If the re-preview after the PAN change fails, the remembered click still does nothing.
    onPreview.mockRejectedValueOnce(new Error("network gone"));
    await act(async () =>
      hook.result.current.repreviewWithPanMap(hook.result.current.choosePan(KEY, ASHA))
    );
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("a batch that meets an outdated preview", () => {
  function batchPreview(
    token: string,
    filename: string,
    overrides: Partial<ImportPreviewResponse> = {}
  ): ImportPreviewResponse {
    return {
      preview_token: token,
      file_sha256: token,
      filename,
      source_kind: "chavanni_csv",
      parser_version: "v1",
      already_imported: false,
      existing_import_id: null,
      new_count: 1,
      duplicate_count: 0,
      conflict_count: 0,
      skipped_before_count: 0,
      settles_count: 0,
      question_count: 0,
      snapshot_count: 0,
      unconfirmed_accounts: [
        {
          account_key: KEY,
          institution: "Manual",
          external_id: "ACC-1",
          kind: "demat",
          detected_pan: ASHA,
          existing_pan: null,
          holding_pattern: "single",
          needs_confirmation: false,
          is_secondary_joint_copy: false,
          pan_required: false,
          pan_required_message: null,
          owner_conflict: false,
          linked_account_without_pan: false,
          owner_choice_required: false,
        },
      ],
      diff_events: [],
      depository_groups: [],
      settled_depository: [],
      warnings: [],
      used_saved_mapping: false,
      column_mapping: null,
      reread: null,
      ...overrides,
    } as unknown as ImportPreviewResponse;
  }

  const staleGroup = {
    group_key: "g1",
    pan: "******234F",
    instrument_key: "INE040A01034",
    instrument_name: "HDFC Bank Ltd",
    isin: "INE040A01034",
    row_indices: [0],
    add_units: "3.0000",
    skip_units: "0.0000",
    question_kind: "credit",
    needs_answer: true,
    reason: "This file adds 3 units of HDFC Bank Ltd that no broker trade explains.",
    has_broker_trades: true,
    question_prompt:
      "Answer: choose Add or Skip for the unmatched depository rows of HDFC Bank Ltd (******234F): this file adds 3 units.",
    add_keeps_cost: false,
    suggested_answer: null,
  };

  it("reads the later file again, keeps answers that fit and waits for the click", async () => {
    let rePreviews = 0;
    const onPreview = vi.fn(async (form: FormData) => {
      const name = (form.get("file") as File).name;
      if (name === "a.csv") return batchPreview("a-old", name);
      const reread = rePreviews > 0;
      if (reread) rePreviews += 1;
      return batchPreview(reread ? "b-new" : "b-old", name, {
        question_count: 1,
        depository_groups: [staleGroup],
      });
    });
    const onCommit = vi.fn(async (...args: unknown[]) => {
      const token = args[0];
      if (token === "a-old") {
        return { inserted_events: 1, skipped_duplicates: 0, inserted_snapshots: 0 };
      }
      if (token === "b-old") {
        throw new ApiError(
          400,
          "Commit refused: the preview no longer matches the ledger.",
          {
            code: "preview_outdated",
            message: "Commit refused: the preview no longer matches the ledger.",
          },
          {}
        );
      }
      return {
        inserted_events: 0,
        skipped_duplicates: 0,
        inserted_snapshots: 1,
        settled_events: 1,
      };
    });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit,
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() =>
      hook.result.current.addFiles([
        new File(["a"], "a.csv"),
        new File(["bb"], "b.csv"),
      ])
    );
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    const b = hook.result.current.batchItems.find((it) => it.file.name === "b.csv")!;
    act(() =>
      hook.result.current.setAnswers(b.id, {
        depositoryAnswers: { g1: "skip" },
      })
    );
    // The next preview is the automatic re-read, not the initial batch preview.
    rePreviews = 1;
    await act(async () => hook.result.current.handleCommit());

    expect(onCommit.mock.calls.map((c) => c[0])).toEqual(["a-old", "b-old"]);
    expect(onPreview).toHaveBeenCalledTimes(3);
    const rereadForm = onPreview.mock.calls[2][0];
    expect((rereadForm.get("file") as File).name).toBe("b.csv");
    expect(JSON.parse(String(rereadForm.get("pan_confirmations")))).toEqual({
      [KEY]: ASHA,
    });

    expect(hook.result.current.batchItems).toHaveLength(1);
    const waiting = hook.result.current.batchItems[0];
    expect(waiting.file.name).toBe("b.csv");
    expect(waiting.preview?.preview_token).toBe("b-new");
    expect(waiting.previewNotice).toBe(
      "A file you just imported changed what this one adds. Check it and press Commit again."
    );
    expect(waiting.commitError).toBeNull();
    expect(waiting.depositoryAnswers).toEqual({ g1: "skip" });
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.previewReady).toBe(true);
    expect(hook.result.current.committableItems).toHaveLength(1);
    expect(hook.result.current.commitResult).toContain("Committed 1 file");
    expect(hook.result.current.commitResult).toContain("1 file waits");

    // The new preview waits for a fresh click even though its answer still fits.
    await act(async () => hook.result.current.handleCommit());
    expect(onCommit.mock.calls.map((c) => c[0])).toEqual([
      "a-old",
      "b-old",
      "b-new",
    ]);
    expect((onCommit.mock.calls[2] as unknown[])[4]).toEqual({ g1: "skip" });
    expect(hook.result.current.batchItems).toEqual([]);
    expect(hook.result.current.commitResult).toContain("Committed 1 file");
  });

  it("reads a refused file again also when nothing else was committed", async () => {
    let previews = 0;
    const onPreview = vi.fn(async (form: FormData) => {
      previews += 1;
      return batchPreview(`b-${previews}`, (form.get("file") as File).name);
    });
    const onCommit = vi.fn(async () => {
      throw outdated();
    });
    const hook = await previewedBatch(["b.csv"], onPreview, onCommit);
    await act(async () => hook.result.current.handleCommit());
    const [item] = hook.result.current.batchItems;
    expect(onPreview).toHaveBeenCalledTimes(2);
    expect(item.preview?.preview_token).toBe("b-2");
    expect(item.commitError).toBeNull();
    expect(item.previewNotice).toBe(
      "Your records changed after this preview. Check the new one and press Commit again."
    );
    expect(hook.result.current.commitResult).toBeNull();
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("reads a waiting file again only after the whole batch", async () => {
    const calls: string[] = [];
    let batchDone = false;
    const onPreview = vi.fn(async (form: FormData) => {
      const name = (form.get("file") as File).name;
      calls.push(`read ${name}`);
      return batchPreview(batchDone ? `${name}-new` : name, name);
    });
    const onCommit = vi.fn(async (...args: unknown[]) => {
      batchDone = true;
      calls.push(`commit ${args[0]}`);
      if (args[0] === "b.csv") throw outdated();
      return { inserted_events: 1, skipped_duplicates: 0, inserted_snapshots: 0 };
    });
    const hook = await previewedBatch(["a.csv", "b.csv", "c.csv"], onPreview, onCommit);
    calls.length = 0;
    await act(async () => hook.result.current.handleCommit());
    expect(calls).toEqual(["commit a.csv", "commit b.csv", "commit c.csv", "read b.csv"]);
    expect(hook.result.current.batchItems.map((it) => it.preview?.preview_token)).toEqual([
      "b.csv-new",
    ]);
    expect(hook.result.current.commitResult).toContain("Committed 2 files");
    expect(hook.result.current.commitResult).toContain("1 file waits");
  });

  it("reads the file again on the next click when the first try failed", async () => {
    let reads = 0;
    const onPreview = vi.fn(async (form: FormData) => {
      reads += 1;
      if (reads === 2) throw new Error("Chavanni can't be reached.");
      return batchPreview(`b-${reads}`, (form.get("file") as File).name);
    });
    const onCommit = vi.fn(async (...args: unknown[]) => {
      if (args[0] === "b-1") throw outdated();
      return { inserted_events: 1, skipped_duplicates: 0, inserted_snapshots: 0 };
    });
    const hook = await previewedBatch(["b.csv"], onPreview, onCommit);
    await act(async () => hook.result.current.handleCommit());
    expect(hook.result.current.batchItems[0].commitError).toContain("can't be reached");
    await act(async () => hook.result.current.handleCommit());
    expect(hook.result.current.batchItems[0].commitError).toBeNull();
    expect(hook.result.current.batchItems[0].preview?.preview_token).toBe("b-3");
    await act(async () => hook.result.current.handleCommit());
    expect(hook.result.current.batchItems).toEqual([]);
  });
});

function outdated(): ApiError {
  const message = "Commit refused: the preview no longer matches the ledger.";
  return new ApiError(400, message, { code: "preview_outdated", message }, {});
}

async function previewedBatch(names: string[], onPreview: unknown, onCommit: unknown) {
  const hook = renderHook(() =>
    useInboxImport({
      onPreview,
      onCommit,
      onBatchComplete: vi.fn(),
      onRereadImport: vi.fn(),
      pans,
    } as unknown as Parameters<typeof useInboxImport>[0])
  );
  act(() => hook.result.current.addFiles(names.map((name) => new File([name], name))));
  await act(async () =>
    hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
  );
  return hook;
}

describe("whose file a broker tradebook is", () => {
  function previewWithAccount(overrides: Record<string, unknown> = {}): ImportPreviewResponse {
    return {
      preview_token: "tok",
      file_sha256: "sha",
      filename: "a_zerodha.csv",
      source_kind: "zerodha_tradebook",
      parser_version: "v2",
      already_imported: false,
      existing_import_id: null,
      new_count: 1,
      duplicate_count: 0,
      conflict_count: 0,
      skipped_before_count: 0,
      settles_count: 0,
      question_count: 0,
      snapshot_count: 0,
      unconfirmed_accounts: [
        {
          account_key: KEY,
          institution: "Zerodha",
          external_id: "ZERODHA-PRIMARY",
          kind: "demat",
          detected_pan: null,
          existing_pan: ASHA,
          holding_pattern: "single",
          needs_confirmation: true,
          is_secondary_joint_copy: false,
          pan_required: true,
          pan_required_message: "Choose whose file this is: Zerodha · ZERODHA-PRIMARY.",
          owner_conflict: false,
          linked_account_without_pan: false,
          owner_choice_required: true,
          ...overrides,
        },
      ],
      diff_events: [],
      depository_groups: [],
      settled_depository: [],
      warnings: [],
    } as unknown as ImportPreviewResponse;
  }

  it("does not preselect the first person's existing account when two people exist", async () => {
    const onPreview = vi.fn(async () => previewWithAccount());
    const onCommit = vi.fn();
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit,
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["a"], "a_zerodha.csv")]));
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    expect(hook.result.current.panMap[KEY]).toBe("");
    expect(hook.result.current.missingPoints).toEqual([
      "Choose whose file this is: Zerodha · ZERODHA-PRIMARY.",
    ]);
    await act(async () => hook.result.current.handleCommit());
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("still fills in the only person on the file", async () => {
    const onPreview = vi.fn(async () =>
      previewWithAccount({ owner_choice_required: false })
    );
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans: [pans[1]],
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["a"], "a_zerodha.csv")]));
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    expect(hook.result.current.panMap[KEY]).toBe(ASHA);
    expect(hook.result.current.missingPoints).toEqual([]);
  });
});

describe("a file already imported in another tab", () => {
  it("says it was already imported instead of 0 transactions inserted", async () => {
    const onPreview = vi.fn(async () => previewOf(ASHA));
    const onCommit = vi.fn(async () => ({
      already_imported: true,
      inserted_events: 0,
      skipped_duplicates: 0,
      inserted_snapshots: 0,
    }));
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit,
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["a"], "made-up.csv")]));
    await act(async () =>
      hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent)
    );
    await act(async () => hook.result.current.handleCommit());
    expect(hook.result.current.commitResult).toBe(
      "This file was already imported; nothing was added."
    );
  });
});

describe("refresh scheduling stays atomic and preserves choices", () => {
  function panPreview(detected: string | null = null): ImportPreviewResponse {
    const p = previewOf(detected);
    Object.assign(p.unconfirmed_accounts[0], {
      pan_required: true,
      pan_required_message: "Choose a PAN for Manual · ACC-1.",
    });
    return p;
  }

  it("drops a queued PAN refresh after a newer edit instead of stamping it with the new version", async () => {
    const pending: Array<{ pan: string; resolve: (res: ImportPreviewResponse) => void }> = [];
    const onPreview = vi.fn((form: FormData) => {
      const confs = JSON.parse(String(form.get("pan_confirmations") ?? "{}"));
      return new Promise<ImportPreviewResponse>((resolve) => {
        pending.push({ pan: confs[KEY] ?? "", resolve });
      });
    });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "made-up.csv")]));
    const opening = hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent);
    expect(pending.length).toBe(1);
    pending[0].resolve(panPreview());
    await act(async () => { await opening; });
    expect(hook.result.current.previewReady).toBe(true);

    let first: Promise<void>;
    let second: Promise<void>;
    act(() => {
      const a = hook.result.current.choosePan(KEY, ASHA);
      first = hook.result.current.repreviewWithPanMap(a);
    });
    expect(pending.length).toBe(2);
    expect(pending[1].pan).toBe(ASHA);
    act(() => {
      const b = hook.result.current.choosePan(KEY, RAVI);
      second = hook.result.current.repreviewWithPanMap(b);
    });
    // Type a newer value without scheduling it (as while a custom PAN is incomplete).
    act(() => { hook.result.current.choosePan(KEY, "ABCDE"); });
    pending[1].resolve(panPreview());
    await act(async () => {
      await first;
      await second;
    });
    // B (RAVI) must never run or acquire the newer version's number.
    expect(pending.length).toBe(2);
    expect(hook.result.current.batchItems[0].previewVersion).toBe(2);
    expect(hook.result.current.previewReady).toBe(false);
    expect(hook.result.current.previewing).toBe(false);
  });

  it("refreshes when a custom PAN becomes valid and dedupes the following blur", async () => {
    const onPreview = vi.fn(async (_form: FormData) => panPreview());
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "made-up.csv")]));
    await act(async () => hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent));
    expect(onPreview).toHaveBeenCalledTimes(1);

    act(() => { hook.result.current.handleCustomPanChange(KEY, "ABCDE"); });
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(hook.result.current.missingPoints[0]).toContain("valid PAN");

    act(() => { hook.result.current.handleCustomPanChange(KEY, ASHA); });
    await vi.waitFor(() => expect(onPreview).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(hook.result.current.previewReady).toBe(true));
    const form = onPreview.mock.calls[1][0];
    expect(JSON.parse(String(form.get("pan_confirmations")))).toEqual({ [KEY]: ASHA });

    await act(async () => { await hook.result.current.refreshPanInput(KEY); });
    expect(onPreview).toHaveBeenCalledTimes(2);
    expect(hook.result.current.previewReady).toBe(true);
  });

  it("preserves entered PANs and links when the top Preview button refreshes an existing batch", async () => {
    const onPreview = vi.fn(async (_form: FormData) => panPreview());
    const onCommit = vi.fn(async () => ({
      inserted_events: 1,
      skipped_duplicates: 0,
      inserted_snapshots: 0,
    }));
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit,
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "made-up.csv")]));
    await act(async () => hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent));
    act(() => {
      hook.result.current.handleCustomPanChange(KEY, ASHA);
    });
    await vi.waitFor(() => expect(onPreview).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(hook.result.current.previewReady).toBe(true));

    await act(async () => {
      await hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent);
    });
    expect(onPreview).toHaveBeenCalledTimes(3);
    const form = onPreview.mock.calls[2][0];
    expect(JSON.parse(String(form.get("pan_confirmations")))).toEqual({ [KEY]: ASHA });
    expect(hook.result.current.panMap[KEY]).toBe(ASHA);
    expect(hook.result.current.previewReady).toBe(true);
  });

  it("uses a changed format override for a fresh parser instead of reusing a manual mapping", async () => {
    const onPreview = vi.fn(async (form: FormData) => {
      const kind = String(form.get("source_kind") ?? "");
      const mapping = form.get("mapping");
      if (mapping) {
        return {
          ...panPreview(),
          source_kind: "column_mapping",
          column_mapping: JSON.parse(String(mapping)),
        } as ImportPreviewResponse;
      }
      return { ...panPreview(), source_kind: kind || "chavanni_csv" } as ImportPreviewResponse;
    });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "made-up.csv")]));
    await act(async () => hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent));
    const id = hook.result.current.batchItems[0].id;
    await act(async () => {
      await hook.result.current.previewWithMapping(id, { kind: "shares_etf", account_name: "Manual" });
    });
    expect(hook.result.current.batchItems[0].mapping).toBeTruthy();
    onPreview.mockClear();
    act(() => { hook.result.current.setSourceKind("chavanni_csv"); });
    await act(async () => { await hook.result.current.refreshPreview(); });
    const form = onPreview.mock.calls[0][0];
    expect(form.get("source_kind")).toBe("chavanni_csv");
    expect(form.get("mapping")).toBeNull();
    expect(hook.result.current.batchItems[0].mappingSource).toBeNull();
    expect(hook.result.current.previewReady).toBe(true);
  });

  it("retries an initially unreadable file with the corrected password, recipe provenance, and discovered PAN", async () => {
    let attempts = 0;
    const recipePreview = () => {
      const p = panPreview();
      p.unconfirmed_accounts = [
        {
          ...p.unconfirmed_accounts[0],
          existing_pan: ASHA,
        },
      ] as ImportPreviewResponse["unconfirmed_accounts"];
      return {
        ...p,
        source_kind: "column_mapping",
        column_mapping: { kind: "shares_etf", account_name: "Manual" },
        recipe: {
          id: "r1",
          name: "Recipe One",
          broker: "Broker",
          report_name: "Report",
          status: "confirmed",
          source: "bundled",
        },
      } as unknown as ImportPreviewResponse;
    };
    const onPreview = vi.fn(async (form: FormData) => {
      attempts += 1;
      if (attempts === 1) throw new ApiError(400, "Incorrect password", "Incorrect password", {});
      expect(form.get("password")).toBe("secret");
      if (attempts === 2) {
        expect(form.get("recipe_id")).toBeNull();
        expect(form.get("mapping")).toBeNull();
        expect(form.get("pan_confirmations")).toBeNull();
      } else if (attempts === 3) {
        // The discovered PAN is sent in the same refresh with the discovered recipe, not mapping.
        expect(form.get("recipe_id")).toBe("r1");
        expect(form.get("mapping")).toBeNull();
        expect(JSON.parse(String(form.get("pan_confirmations")))).toEqual({ [KEY]: ASHA });
      } else {
        expect(form.get("recipe_id")).toBe("r1");
        expect(form.get("mapping")).toBeNull();
        expect(JSON.parse(String(form.get("pan_confirmations")))).toEqual({ [KEY]: RAVI });
      }
      return recipePreview();
    });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "locked.pdf")]));
    await act(async () => hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent));
    expect(hook.result.current.failedPreviewCount).toBe(1);
    expect(hook.result.current.expandedIds[hook.result.current.batchItems[0].id]).toBe(true);
    act(() => { hook.result.current.setPassword("secret"); });
    await act(async () => { await hook.result.current.refreshPreview(); });
    expect(attempts).toBe(3);
    expect(hook.result.current.failedPreviewCount).toBe(0);
    expect(hook.result.current.batchItems[0].preview).not.toBeNull();
    expect(hook.result.current.batchItems[0].mappingSource).toBe("recipe");
    expect(hook.result.current.batchItems[0].recipeId).toBe("r1");
    expect(hook.result.current.batchItems[0].mapping).toBeNull();
    expect(hook.result.current.panMap[KEY]).toBe(ASHA);
    expect(hook.result.current.missingPoints).toEqual([]);

    // A following PAN refresh keeps recipe_id rather than sending the old column mapping.
    act(() => { hook.result.current.handleCustomPanChange(KEY, RAVI); });
    await vi.waitFor(() => expect(onPreview).toHaveBeenCalledTimes(4));
    await vi.waitFor(() => expect(hook.result.current.previewing).toBe(false));
    const panForm = onPreview.mock.calls[3][0];
    expect(String(panForm.get("recipe_id"))).toBe("r1");
    expect(panForm.get("mapping")).toBeNull();
    expect(hook.result.current.previewReady).toBe(true);
    expect(hook.result.current.batchItems[0].error).toBeNull();
  });

  it("re-previews when a format change removes a linked account from the response", async () => {
    const KEY2 = "demat:Manual:ACC-2";
    function twoAccounts() {
      const p = previewOf(null);
      p.unconfirmed_accounts = [
        ...p.unconfirmed_accounts,
        {
          account_key: KEY2,
          institution: "Manual",
          external_id: "ACC-2",
          detected_pan: null,
        },
      ] as ImportPreviewResponse["unconfirmed_accounts"];
      return p;
    }
    const onPreview = vi.fn(async (form: FormData) => {
      if (String(form.get("source_kind") ?? "") === "chavanni_csv") {
        const p = previewOf(null);
        p.unconfirmed_accounts = [
          { ...p.unconfirmed_accounts[0], account_key: KEY2, external_id: "ACC-2" },
        ] as ImportPreviewResponse["unconfirmed_accounts"];
        return p;
      }
      return twoAccounts();
    });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "two.csv")]));
    await act(async () => hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent));
    await act(async () => hook.result.current.linkAccount(KEY, { id: 7, owner_pan: ASHA }));
    await act(async () => hook.result.current.linkAccount(KEY2, { id: 8, owner_pan: ASHA }));
    expect(hook.result.current.accountOverrides).toEqual({ [KEY]: 7, [KEY2]: 8 });
    onPreview.mockClear();

    act(() => { hook.result.current.setSourceKind("chavanni_csv"); });
    await act(async () => { await hook.result.current.refreshPreview(); });
    expect(onPreview).toHaveBeenCalledTimes(2);
    const firstLinks = JSON.parse(
      String(onPreview.mock.calls[0][0].get("account_overrides") ?? "{}")
    );
    const secondLinks = JSON.parse(
      String(onPreview.mock.calls[1][0].get("account_overrides") ?? "{}")
    );
    expect(firstLinks).toEqual({ [KEY]: 7, [KEY2]: 8 });
    // After the format change drops ACC-2, the preview is refreshed with exactly the one link.
    expect(secondLinks).toEqual({ [KEY2]: 8 });
    expect(hook.result.current.previewReady).toBe(true);
    expect(hook.result.current.batchItems[0].error).toBeNull();
  });

  it("uses a recipe discovered on retry after switching from a forced format to Auto-detect", async () => {
    const discovered = () => {
      const p = panPreview();
      p.unconfirmed_accounts = [
        {
          ...p.unconfirmed_accounts[0],
          detected_pan: ASHA,
          existing_pan: ASHA,
        },
      ] as ImportPreviewResponse["unconfirmed_accounts"];
      return {
        ...p,
        source_kind: "column_mapping",
        column_mapping: { kind: "shares_etf", account_name: "Manual" },
        recipe: {
          id: "r1",
          name: "Recipe One",
          broker: "Broker",
          report_name: "Report",
          status: "confirmed",
          source: "bundled",
        },
      } as unknown as ImportPreviewResponse;
    };
    let calls = 0;
    const onPreview = vi.fn(async (form: FormData) => {
      calls += 1;
      if (calls === 1) return panPreview();
      if (calls === 2) {
        expect(form.get("source_kind")).toBeNull();
        expect(form.get("recipe_id")).toBeNull();
        expect(form.get("mapping")).toBeNull();
        return discovered();
      }
      expect(form.get("recipe_id")).toBe("r1");
      expect(form.get("mapping")).toBeNull();
      expect(JSON.parse(String(form.get("pan_confirmations")))).toEqual({ [KEY]: ASHA });
      return discovered();
    });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "forced.csv")]));
    act(() => { hook.result.current.setSourceKind("chavanni_csv"); });
    await act(async () => hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent));
    expect(hook.result.current.batchItems[0].lastSourceKind).toBe("chavanni_csv");
    act(() => { hook.result.current.setSourceKind(""); });
    await act(async () => { await hook.result.current.refreshPreview(); });
    expect(calls).toBe(3);
    expect(hook.result.current.previewReady).toBe(true);
    expect(hook.result.current.batchItems[0].error).toBeNull();
    expect(hook.result.current.batchItems[0].mappingSource).toBe("recipe");
    expect(hook.result.current.batchItems[0].recipeId).toBe("r1");
    expect(hook.result.current.batchItems[0].mapping).toBeNull();
  });

  it("blocks Commit when a same-version forced retry fails", async () => {
    let calls = 0;
    const onPreview = vi.fn(async (_form: FormData) => {
      calls += 1;
      if (calls === 3) throw new ApiError(502, "Retry failed", "Retry failed", {});
      return panPreview();
    });
    const onCommit = vi.fn(async () => ({
      inserted_events: 1,
      skipped_duplicates: 0,
      inserted_snapshots: 0,
    }));
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit,
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "made-up.csv")]));
    await act(async () => hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent));
    act(() => { hook.result.current.handleCustomPanChange(KEY, ASHA); });
    await vi.waitFor(() => expect(calls).toBe(2));
    await vi.waitFor(() => expect(hook.result.current.previewReady).toBe(true));
    expect(hook.result.current.batchItems[0].previewVersion).toBeGreaterThan(0);

    await act(async () => { await hook.result.current.refreshPanInput(KEY, true); });
    expect(calls).toBe(3);
    expect(hook.result.current.batchItems[0].error).toBe("Retry failed");
    expect(hook.result.current.hasOutdatedPreview).toBe(true);
    expect(hook.result.current.previewReady).toBe(false);
    await act(async () => hook.result.current.handleCommit());
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("keeps the old preview stale on a failed refresh, expands the error, and recovers on Preview again", async () => {
    let calls = 0;
    const onPreview = vi.fn(async (_form: FormData) => {
      calls += 1;
      if (calls === 2) throw new ApiError(502, "Preview refresh failed", "Preview refresh failed", {});
      return panPreview();
    });
    const hook = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onBatchComplete: vi.fn(),
        onRereadImport: vi.fn(),
        pans,
      } as unknown as Parameters<typeof useInboxImport>[0])
    );
    act(() => hook.result.current.addFiles([new File(["x"], "made-up.csv")]));
    await act(async () => hook.result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent));
    const id = hook.result.current.batchItems[0].id;
    act(() => { hook.result.current.handleCustomPanChange(KEY, ASHA); });
    await vi.waitFor(() => expect(calls).toBe(2));
    await vi.waitFor(() => expect(hook.result.current.previewing).toBe(false));
    expect(hook.result.current.hasOutdatedPreview).toBe(true);
    expect(hook.result.current.previewReady).toBe(false);
    expect(hook.result.current.batchItems[0].preview).not.toBeNull();
    expect(hook.result.current.batchItems[0].error).toBe("Preview refresh failed");
    expect(hook.result.current.expandedIds[id]).toBe(true);

    await act(async () => { await hook.result.current.refreshPreview(); });
    expect(calls).toBe(3);
    expect(hook.result.current.hasOutdatedPreview).toBe(false);
    expect(hook.result.current.previewReady).toBe(true);
    expect(hook.result.current.batchItems[0].error).toBeNull();
  });
});
