import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { BatchItem, ImportPreviewResponse } from "../../lib/inbox";
import { InboxPreviewItem } from "./InboxPreviewItem";

function basePreview(overrides: Partial<ImportPreviewResponse> = {}): ImportPreviewResponse {
  return {
    preview_token: "tok-1",
    file_sha256: "abc",
    filename: "sample.csv",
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

describe("InboxPreviewItem broker recipes", () => {
  it("shows unverified recipe badge, caution copy, and manual override button", () => {
    const item: BatchItem = {
      id: "f1",
      file: new File(["a,b\n1,2\n"], "sample.csv", { type: "text/csv" }),
      fileName: "sample.csv",
      preview: basePreview({
        recipe: {
          id: "acme_csv",
          name: "Acme — Equity CSV",
          broker: "Acme",
          report_name: "Equity CSV",
          status: "unverified",
          source: "user",
        },
      }),
      error: null,
      conflictResolutions: {},
      depositoryAnswers: {},
      commitResult: null,
      commitError: null,
      mappingSource: "recipe",
      recipeId: "acme_csv",
    };

    render(
      <InboxPreviewItem
        item={item}
        privacy={false}
        setAnswers={vi.fn()}
        setDiffFilter={vi.fn()}
        diffFilter={{}}
        previewWithMapping={vi.fn()}
      />
    );

    expect(screen.getByText(/Acme — Equity CSV/)).toBeTruthy();
    expect(screen.getByText("Unverified")).toBeTruthy();
    expect(screen.getByText(/user-loaded recipe is unverified/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Match the columns yourself/i })).toBeTruthy();
  });

  it("renders recipe disambiguation picker on recipe_ambiguous and calls previewWithRecipe", () => {
    const previewWithRecipe = vi.fn().mockResolvedValue(basePreview());
    const item: BatchItem = {
      id: "f2",
      file: new File(["a,b\n1,2\n"], "ambig.csv", { type: "text/csv" }),
      fileName: "ambig.csv",
      preview: null,
      error: "More than one enabled broker recipe matches",
      recipeAmbiguous: {
        code: "recipe_ambiguous",
        message: "More than one enabled broker recipe matches this file's columns.",
        can_match_columns: true,
        recipes: [
          {
            id: "r1",
            name: "Broker A",
            broker: "Broker A",
            report_name: "Trades",
            status: "community",
            source: "bundled",
          },
          {
            id: "r2",
            name: "Broker B",
            broker: "Broker B",
            report_name: "Trades",
            status: "unverified",
            source: "user",
          },
        ],
      },
      conflictResolutions: {},
      depositoryAnswers: {},
      commitResult: null,
      commitError: null,
    };

    render(
      <InboxPreviewItem
        item={item}
        privacy={false}
        setAnswers={vi.fn()}
        setDiffFilter={vi.fn()}
        diffFilter={{}}
        previewWithMapping={vi.fn()}
        previewWithRecipe={previewWithRecipe}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Use Broker B/i }));
    expect(previewWithRecipe).toHaveBeenCalledWith("f2", "r2");
  });
});
