import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import type { ImportPreviewResponse } from "../lib/inbox";
import { useInboxImport } from "./useInboxImport";

function makePreview(overrides: Partial<ImportPreviewResponse> = {}): ImportPreviewResponse {
  return {
    preview_token: "tok-default",
    file_sha256: "sha-default",
    filename: "file.csv",
    source_kind: "column_mapping",
    parser_version: "column-mapping-v1",
    already_imported: false,
    existing_import_id: null,
    transcribed_by_agent: false,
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
    column_mapping: null,
    recipe: null,
    reread: null,
    ...overrides,
  };
}

describe("useInboxImport multi-file batch with broker recipes", () => {
  it("preserves recipe_id provenance on sibling recipe file when manual file runs previewWithMapping", async () => {
    const calls: Array<{ name: string; recipeId: string | null; mapping: string | null }> = [];
    const onPreview = vi.fn(async (fd: FormData) => {
      const f = fd.get("file") as File;
      const recipeId = (fd.get("recipe_id") as string | null) ?? null;
      const mapping = (fd.get("mapping") as string | null) ?? null;
      calls.push({ name: f.name, recipeId, mapping });

      if (f.name === "a_groww.csv") {
        return makePreview({
          preview_token: "tok-groww",
          filename: "a_groww.csv",
          column_mapping: { used_recipe: true, recipe_id: "groww_stocks_order_history" },
          recipe: {
            id: "groww_stocks_order_history",
            name: "Groww — Stocks Order History",
            broker: "Groww",
            report_name: "Stocks Order History",
            status: "community",
            source: "bundled",
          },
        });
      }
      if (!mapping) {
        throw new ApiError(
          400,
          "Unknown file",
          {
            code: "unknown_file",
            message: "Unknown",
            file_kind: "csv",
            file_kind_label: "CSV",
            brand: null,
            columns: ["Date", "ISIN"],
            supported_formats: [],
            recommended_downloads: [],
            can_match_columns: true,
          },
          null
        );
      }
      return makePreview({
        preview_token: "tok-manual",
        filename: "b_manual.csv",
        column_mapping: JSON.parse(mapping),
      });
    });

    const { result } = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onRereadImport: vi.fn(),
        pans: [],
      })
    );

    const growwFile = new File(["a"], "a_groww.csv", { type: "text/csv" });
    const manualFile = new File(["b"], "b_manual.csv", { type: "text/csv" });

    act(() => {
      result.current.addFiles([growwFile, manualFile]);
    });
    await act(async () => {
      await result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent);
    });

    const manualItem = result.current.batchItems.find((it) => it.fileName === "b_manual.csv")!;
    calls.length = 0;

    await act(async () => {
      await result.current.previewWithMapping(manualItem.id, {
        file_kind: "csv",
        columns: ["Date", "ISIN"],
        fields: ["date", "isin"],
        kind: "shares_etf",
        account_name: "Manual",
      });
    });

    // Sibling Groww file must be re-previewed with recipe_id and NO mapping!
    const growwRepreview = calls.find((c) => c.name === "a_groww.csv");
    expect(growwRepreview).toEqual({
      name: "a_groww.csv",
      recipeId: "groww_stocks_order_history",
      mapping: null,
    });
    const growwAfter = result.current.batchItems.find((it) => it.fileName === "a_groww.csv")!;
    expect(growwAfter.mappingSource).toBe("recipe");
    expect(growwAfter.mapping).toBeNull();
    expect(result.current.previewReady).toBe(true);
  });

  it("re-previews sibling files after previewWithRecipe resolves ambiguity so Commit is not disabled", async () => {
    const calls: Array<{ name: string; recipeId: string | null }> = [];
    const onPreview = vi.fn(async (fd: FormData) => {
      const f = fd.get("file") as File;
      const recipeId = (fd.get("recipe_id") as string | null) ?? null;
      calls.push({ name: f.name, recipeId });

      if (f.name === "a_zerodha.csv") {
        return makePreview({
          preview_token: "tok-z",
          filename: "a_zerodha.csv",
          source_kind: "zerodha_tradebook",
        });
      }
      if (!recipeId) {
        throw new ApiError(
          400,
          "Ambiguous recipe",
          {
            code: "recipe_ambiguous",
            message: "More than one enabled broker recipe matches",
            can_match_columns: true,
            recipes: [
              {
                id: "r1",
                name: "Recipe One",
                broker: "One",
                report_name: "CSV",
                status: "unverified",
                source: "user",
              },
              {
                id: "r2",
                name: "Recipe Two",
                broker: "Two",
                report_name: "CSV",
                status: "unverified",
                source: "user",
              },
            ],
          },
          null
        );
      }
      return makePreview({
        preview_token: "tok-r2",
        filename: "b_ambig.csv",
        recipe: {
          id: recipeId,
          name: "Recipe Two",
          broker: "Two",
          report_name: "CSV",
          status: "unverified",
          source: "user",
        },
      });
    });

    const { result } = renderHook(() =>
      useInboxImport({
        onPreview,
        onCommit: vi.fn(),
        onRereadImport: vi.fn(),
        pans: [],
      })
    );

    const zerodhaFile = new File(["z"], "a_zerodha.csv", { type: "text/csv" });
    const ambigFile = new File(["x"], "b_ambig.csv", { type: "text/csv" });

    act(() => {
      result.current.addFiles([zerodhaFile, ambigFile]);
    });
    await act(async () => {
      await result.current.handlePreview({ preventDefault: () => {} } as React.FormEvent);
    });

    const ambigItem = result.current.batchItems.find((it) => it.fileName === "b_ambig.csv")!;
    expect(ambigItem.recipeAmbiguous?.recipes).toHaveLength(2);
    calls.length = 0;

    await act(async () => {
      await result.current.previewWithRecipe(ambigItem.id, "r2");
    });

    // Both b_ambig.csv (with recipe_id="r2") and sibling a_zerodha.csv were previewed under the new version!
    expect(calls).toEqual([
      { name: "b_ambig.csv", recipeId: "r2" },
      { name: "a_zerodha.csv", recipeId: null },
    ]);
    expect(result.current.previewReady).toBe(true);
    expect(result.current.committableItems).toHaveLength(2);
  });
});
