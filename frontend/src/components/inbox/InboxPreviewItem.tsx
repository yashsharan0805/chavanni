import { AlertTriangle } from "lucide-react";
import React, { useState } from "react";
import { maskPan, maskPanText } from "../../lib/pan";
import { maskInrText } from "../../lib/privacy";
import { Money } from "../money/Money";
import type { InboxImportState } from "../../hooks/useInboxImport";
import type { BatchItem, DiffFilter } from "../../lib/inbox";
import { UnknownFileGuidance } from "./UnknownFileGuidance";
import { ColumnMappingPanel } from "./ColumnMappingPanel";

function recipeStatusLabel(status: string): string {
  if (status === "confirmed") return "Confirmed";
  if (status === "community") return "Community";
  return "Unverified";
}

function recipeStatusBadgeClass(status: string): string {
  if (status === "confirmed") {
    return "border-[var(--cv-gain)]/40 bg-[var(--cv-gain-soft)] text-[var(--cv-gain)]";
  }
  if (status === "unverified") {
    return "border-[var(--cv-warning)]/50 bg-[var(--cv-warning-soft)] text-[var(--cv-warning)]";
  }
  return "border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[var(--cv-ink)]";
}

export const InboxPreviewItem: React.FC<{
  item: BatchItem;
  privacy: boolean;
  setAnswers: InboxImportState["setAnswers"];
  setDiffFilter: React.Dispatch<React.SetStateAction<Record<string, DiffFilter>>>;
  diffFilter: Record<string, DiffFilter>;
  previewWithMapping?: InboxImportState["previewWithMapping"];
  previewWithRecipe?: InboxImportState["previewWithRecipe"];
  previewBusy?: boolean;
}> = ({
  item,
  privacy,
  setAnswers,
  setDiffFilter,
  diffFilter,
  previewWithMapping,
  previewWithRecipe,
  previewBusy,
}) => {
  const [mappingOpen, setMappingOpen] = useState(false);
  const prev = item.preview;
                  const activeDiffFilter = diffFilter[item.id] || "all";
                  const visibleDiffs = prev
                    ? prev.diff_events.filter((d) => {
                        const alreadyCounted =
                          d.event_type === "OPENING_LOT" &&
                          d.statement_units != null &&
                          Number(d.quantity) === 0;
                        if (activeDiffFilter === "all") return true;
                        if (activeDiffFilter === "already_counted") return alreadyCounted;
                        if (activeDiffFilter === "new") return d.status === "new" && !alreadyCounted;
                        if (activeDiffFilter === "conflict") return d.status === "conflict" && !d.skipped_before;
                        if (activeDiffFilter === "skipped_before") return d.status === "conflict" && !!d.skipped_before;
                        return d.status === activeDiffFilter;
                      })
                    : [];
  return (
                        <div className="p-3.5 pt-3 border-t border-[var(--cv-rule)] space-y-3 bg-[var(--cv-surface-raised)]">
                          {item.recipeAmbiguous ? (
                            <div
                              role="alert"
                              className="p-3 rounded-[2px] border border-[var(--cv-warning)] bg-[var(--cv-warning-soft)] text-[12px] space-y-2.5"
                            >
                              <div className="font-semibold text-[var(--cv-warning)]">
                                {item.recipeAmbiguous.message}
                              </div>
                              <div className="flex flex-wrap gap-2">
                                {item.recipeAmbiguous.recipes.map((r) => (
                                  <button
                                    key={r.id}
                                    type="button"
                                    disabled={previewBusy || !previewWithRecipe}
                                    onClick={() => {
                                      void previewWithRecipe?.(item.id, r.id)?.catch(() => {});
                                    }}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12px] font-semibold hover:border-[var(--cv-accent)] disabled:opacity-50"
                                  >
                                    <span>Use {r.name}</span>
                                    <span
                                      className={`px-1.5 py-0.5 rounded-[2px] border text-[10px] font-semibold ${recipeStatusBadgeClass(
                                        r.status
                                      )}`}
                                    >
                                      {recipeStatusLabel(r.status)}
                                    </span>
                                  </button>
                                ))}
                                {previewWithMapping &&
                                  item.recipeAmbiguous.can_match_columns !== false && (
                                    <button
                                      type="button"
                                      onClick={() => setMappingOpen((v) => !v)}
                                      className="px-3 py-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12px] font-semibold"
                                    >
                                      Match the columns yourself
                                    </button>
                                  )}
                              </div>
                            </div>
                          ) : item.unknownFile ? (
                            <UnknownFileGuidance
                              info={item.unknownFile}
                              onMatchColumns={
                                previewWithMapping
                                  ? () => setMappingOpen((v) => !v)
                                  : undefined
                              }
                            />
                          ) : item.mappingOffer ? (
                            <div
                              role="alert"
                              className="p-2.5 rounded-[2px] border border-[var(--cv-error)] bg-[var(--cv-error-soft)] text-[var(--cv-error)] text-[12px] space-y-2"
                            >
                              <div>{item.error ?? item.mappingOffer.message}</div>
                              {previewWithMapping && item.mappingOffer.can_match_columns !== false && (
                                <button
                                  type="button"
                                  onClick={() => setMappingOpen((v) => !v)}
                                  className="px-3 py-1.5 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] text-[12px] font-semibold"
                                >
                                  Match the columns yourself
                                </button>
                              )}
                            </div>
                          ) : (
                            item.error && (
                              <div className="p-2.5 rounded-[2px] border border-[var(--cv-error)] bg-[var(--cv-error-soft)] text-[var(--cv-error)] text-[12px]">
                                {item.error}
                              </div>
                            )
                          )}
                          {prev?.transcribed_by_agent && (
                            <div
                              role="status"
                              className="p-2.5 rounded-[2px] border border-[var(--cv-warning)]/60 bg-[var(--cv-warning-soft)] text-[12px] text-[var(--cv-warning)] font-semibold"
                            >
                              Transcribed by an agent — check every row, date, and amount before
                              adding to your ledger.
                            </div>
                          )}
                          {prev?.recipe && (
                            <div
                              role="status"
                              className={`p-2.5 rounded-[2px] border text-[12px] flex flex-wrap items-center justify-between gap-2 ${
                                prev.recipe.status === "unverified"
                                  ? "border-[var(--cv-warning)] bg-[var(--cv-warning-soft)]"
                                  : "border-[var(--cv-rule)] bg-[var(--cv-surface)]"
                              }`}
                            >
                              <div className="space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span>
                                    Matched recipe:{" "}
                                    <strong className="text-[var(--cv-ink)]">
                                      {prev.recipe.name}
                                    </strong>
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded-[2px] border text-[11px] font-semibold ${recipeStatusBadgeClass(
                                      prev.recipe.status
                                    )}`}
                                  >
                                    {recipeStatusLabel(prev.recipe.status)}
                                  </span>
                                </div>
                                {prev.recipe.status === "unverified" && (
                                  <div className="text-[11px] text-[var(--cv-warning)]">
                                    This user-loaded recipe is unverified. Check every row, date,
                                    and total below before adding to your ledger.
                                  </div>
                                )}
                              </div>
                              {previewWithMapping && !mappingOpen && (
                                <button
                                  type="button"
                                  onClick={() => setMappingOpen(true)}
                                  className="px-2.5 py-1 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface-raised)] text-[12px] font-semibold hover:border-[var(--cv-accent)]"
                                >
                                  Match the columns yourself
                                </button>
                              )}
                            </div>
                          )}
                          {prev?.source_kind === "column_mapping" &&
                            !prev?.recipe &&
                            previewWithMapping &&
                            !mappingOpen && (
                              <div>
                                <button
                                  type="button"
                                  onClick={() => setMappingOpen(true)}
                                  className="px-2.5 py-1 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12px]"
                                >
                                  Change the column matching
                                </button>
                              </div>
                            )}
                          {mappingOpen && previewWithMapping && (
                            <ColumnMappingPanel
                              file={item.file}
                              fileName={maskPanText(item.fileName ?? item.file.name)}
                              initialMapping={
                                item.mapping ??
                                item.unknownFile?.recipe_mapping ??
                                (prev?.column_mapping as Record<string, unknown> | null | undefined) ??
                                null
                              }
                              onClose={() => setMappingOpen(false)}
                              previewBusy={!!previewBusy}
                              onContinue={async (mapping) => {
                                await previewWithMapping(item.id, mapping);
                                setMappingOpen(false);
                                window.requestAnimationFrame(() => {
                                  window.requestAnimationFrame(() => {
                                    document
                                      .getElementById("inbox-preview-heading")
                                      ?.focus();
                                  });
                                });
                              }}
                            />
                          )}
                          {item.previewNotice && (
                            <div
                              role="status"
                              className="p-2.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px]"
                            >
                              {item.previewNotice}
                            </div>
                          )}
                          {item.answerNotice && (
                            <div
                              role="status"
                              className="p-2.5 rounded-[2px] border border-[var(--cv-warning)] bg-[var(--cv-warning-soft)] text-[var(--cv-warning)] text-[12px]"
                            >
                              {item.answerNotice}
                            </div>
                          )}
                          {item.commitError && (
                            <div className="p-2.5 rounded-[2px] border border-[var(--cv-error)] bg-[var(--cv-error-soft)] text-[var(--cv-error)] text-[12px]">
                              {item.commitError}
                            </div>
                          )}
                          {prev && prev.warnings.length > 0 && (
                            <div className="p-2.5 rounded-[2px] border border-[var(--cv-warning)] bg-[var(--cv-warning-soft)] text-[var(--cv-warning)] text-[12px] space-y-1">
                              <div className="font-semibold flex items-center gap-1.5">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  Parser &amp; reconciliation notices ({prev.warnings.length})
                                </span>
                              </div>
                              <ul className="list-disc pl-5 space-y-0.5">
                                {prev.warnings.map((w, wi) => (
                                  <li key={wi}>{w}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {prev?.already_imported && (
                            <div
                              role="note"
                              className="p-2.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px] space-y-1"
                            >
                              <div className="font-semibold">This file is already imported.</div>
                              <p className="text-[var(--cv-ink-muted)] leading-snug">
                                Importing it again does not bring back rows removed with Remove
                                holding. To bring them back, undo every import that holds those rows
                                in Inbox → Import history and import the files again, or enter the
                                transactions by hand. A holding entered by hand has no import to undo.
                              </p>
                            </div>
                          )}
                          {prev?.reread && (
                            <div className="p-2.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px] space-y-2">
                              <div className="font-semibold">
                                Read this file again: undo this import, then import the saved file.
                              </div>
                              {prev.reread.unanswered ? (
                                <div className="text-[var(--cv-warning)]">
                                  Answer the questions below to see how the units change.
                                </div>
                              ) : prev.reread.nothing_changes ? (
                                <div className="font-semibold text-[var(--cv-gain)]">
                                  Nothing changes in your holdings.
                                </div>
                              ) : prev.reread.holding_changes.length > 0 ? (
                                <div className="overflow-x-auto" tabIndex={0}>
                                  <table className="cv-ledger-table">
                                    <thead>
                                      <tr>
                                        <th>Holding</th>
                                        <th className="num">Units <br />before</th>
                                        <th className="num">Units <br />after</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {prev.reread.holding_changes.map((c, idx) => (
                                        <tr key={`${c.person}-${c.account}-${c.name}-${idx}`}>
                                          <td className="whitespace-normal">
                                            <div className="font-semibold">{c.name}</div>
                                            <div className="text-[11px] text-[var(--cv-ink-muted)]">
                                              {c.person} · {c.account}
                                            </div>
                                          </td>
                                          <td className="num">{c.units_before}</td>
                                          <td className="num">{c.units_after}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              ) : (
                                <div className="text-[var(--cv-ink-muted)]">
                                  Units before and after are the same for every holding; rows or statement balances change.
                                </div>
                              )}
                              <p className="text-[var(--cv-ink-muted)]">
                                The notices and the list of rows compare the file with your data
                                without this import, so rows you already have can show as new.
                              </p>
                              {prev.reread.undo_decisions.length > 0 && (
                                <div className="space-y-1">
                                  <div className="font-semibold">
                                    Undo will decide these for you because nobody was asked:
                                  </div>
                                  <ul className="list-disc pl-5 space-y-0.5">
                                    {prev.reread.undo_decisions.map((d, idx) => (
                                      <li key={`${d.import_file_id}-${idx}`}>
                                        {maskPanText(d.what_was_done)}{" "}
                                        <span className="text-[var(--cv-ink-muted)]">{maskPanText(d.if_wrong)}</span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              {prev.reread.lost_edits.length > 0 && (
                                <div className="p-2 rounded-[2px] border border-[var(--cv-warning)] bg-[var(--cv-warning-soft)] text-[var(--cv-warning)] space-y-1">
                                  <div className="font-semibold">
                                    These changes you made by hand will be lost:
                                  </div>
                                  <ul className="list-disc pl-5 space-y-0.5">
                                    {prev.reread.lost_edits.map((edit, idx) => (
                                      <li key={idx}>{edit.message}</li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </div>
                          )}

                          {prev && (
                            <div className="space-y-2">
                              <div className="flex max-w-full flex-wrap items-center gap-0.5 border border-[var(--cv-rule)] rounded-[2px] bg-[var(--cv-surface)] p-0.5 text-[11px]">
                                {(
                                  [
                                    ["all", `All (${prev.diff_events.length})`],
                                    ["new", `+ New (${prev.new_count})`],
                                    ...(prev.settles_count > 0
                                      ? ([["settles", `≈ Settles (${prev.settles_count})`]] as const)
                                      : []),
                                    ...(prev.question_count > 0
                                      ? ([["question", `? Questions (${prev.question_count})`]] as const)
                                      : []),
                                    ...((prev.skipped_before_count ?? 0) > 0
                                      ? ([
                                          [
                                            "skipped_before",
                                            `↺ Skipped before (${prev.skipped_before_count ?? 0})`,
                                          ],
                                        ] as const)
                                      : []),
                                    ["conflict", `! Conflicts (${prev.conflict_count})`],
                                    ["duplicate", `= Duplicates (${prev.duplicate_count})`],
                                  ] as const
                                ).map(([fid, flbl]) => (
                                  <button
                                    key={fid}
                                    type="button"
                                    onClick={() =>
                                      setDiffFilter((p) => ({ ...p, [item.id]: fid }))
                                    }
                                    className={`inline-flex items-center justify-center whitespace-nowrap min-h-6 px-2 py-0.5 rounded-[2px] ${
                                      activeDiffFilter === fid
                                        ? "bg-[var(--cv-accent)] text-[var(--cv-accent-ink)] font-semibold"
                                        : "text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)]"
                                    }`}
                                  >
                                    {flbl}
                                  </button>
                                ))}
                              </div>

                              {(prev.depository_groups ?? []).map((g) => (
                                <div
                                  key={g.group_key}
                                  className="p-2.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[12px] space-y-1.5"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                      <span className="font-semibold">{g.instrument_name}</span>
                                      {g.pan && (
                                        <span className="ml-1.5 font-mono-code text-[11px] text-[var(--cv-ink-muted)]">
                                          {maskPan(g.pan)}
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-[var(--cv-ink-muted)]">
                                      Add: {Number(g.add_units) > 0 ? "+" : ""}
                                      {g.add_units} units · Skip: {Number(g.skip_units) > 0 ? "+" : ""}
                                      {g.skip_units} units
                                    </div>
                                  </div>
                                  {g.needs_answer ? (
                                    <>
                                      <div className="text-[var(--cv-warning)]">{g.reason}</div>
                                      <select
                                        aria-label={`Depository answer for ${g.instrument_name} ${g.pan ? maskPan(g.pan) : ""}`}
                                        value={item.depositoryAnswers[g.group_key] || ""}
                                        onChange={(e) =>
                                          setAnswers(item.id, {
                                            depositoryAnswers: { [g.group_key]: e.target.value },
                                          })
                                        }
                                        className="min-h-6 px-1.5 py-0.5 rounded-[2px] border border-[var(--cv-warning)] bg-[var(--cv-surface-raised)] text-[11px] text-[var(--cv-ink)]"
                                      >
                                        <option value="">Choose…</option>
                                        <option value="add">
                                          {g.question_kind === "bonus"
                                            ? "Add as bonus (cost ₹0)"
                                            : g.question_kind === "credit"
                                            ? "Add as transfer in (cost unknown)"
                                            : g.question_kind === "market_sale"
                                            ? "Add as a sale (price unknown)"
                                            : "Add as transfer out"}
                                          {g.suggested_answer === "add" ? " (suggested)" : ""}
                                        </option>
                                        <option value="skip">
                                          {g.question_kind === "credit" || g.question_kind === "bonus"
                                            ? "Skip (already counted)"
                                            : "Skip (leave the units)"}
                                          {g.suggested_answer === "skip" ? " (suggested)" : ""}
                                        </option>
                                      </select>
                                    </>
                                  ) : (
                                    <div className="text-[var(--cv-ink-muted)]">
                                      {g.reason
                                        ? g.reason
                                        : g.has_broker_trades
                                        ? "No question: these rows settle broker trades."
                                        : "No question: no broker trades exist for this holding, so these rows are recorded as new."}
                                    </div>
                                  )}
                                </div>
                              ))}

                              {(prev.settled_depository ?? []).length > 0 && (
                                <div className="p-2.5 rounded-[2px] border border-[var(--cv-accent)] bg-[var(--cv-accent-soft)] text-[12px] space-y-1">
                                  <div className="font-semibold text-[var(--cv-accent)]">
                                    Settles {(prev.settled_depository ?? []).length} depository row
                                    {(prev.settled_depository ?? []).length === 1 ? "" : "s"} already in your
                                    ledger
                                  </div>
                                  <p className="text-[var(--cv-ink-muted)]">
                                    These trades are the shares your depository statement credited or
                                    debited. The units stay counted once, with the cost and date from
                                    these trades. Undoing this import brings the depository rows back.
                                  </p>
                                  <ul className="space-y-0.5">
                                    {(prev.settled_depository ?? []).map((r) => (
                                      <li key={r.event_id}>
                                        <span className="font-mono-code">#{r.event_id}</span>{" "}
                                        {r.event_type === "TRANSFER_IN" ? "credit" : "debit"} of{" "}
                                        {Number(r.quantity).toFixed(4)} on {r.trade_date} ·{" "}
                                        {r.account_label}
                                        {Number(r.remainder) > 0
                                          ? ` · ${Number(r.remainder).toFixed(4)} units stay unsettled`
                                          : ""}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}

                              <div className="border border-[var(--cv-rule)] rounded-[2px] overflow-x-auto max-h-[340px]" tabIndex={0}>
                                <table className="cv-ledger-table">
                                  <thead>
                                    <tr>
                                      <th>Diff</th>
                                      <th>Date</th>
                                      <th>Type</th>
                                      <th>Instrument</th>
                                      <th>Account</th>
                                      <th className="num">Units</th>
                                      <th className="num">Amount</th>
                                      <th>Reason / Action</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {visibleDiffs.map((d, idx) => {
                                      const rowIdx = d.row_index ?? idx;
                                      const alreadyCounted =
                                        d.event_type === "OPENING_LOT" &&
                                        d.statement_units != null &&
                                        Number(d.quantity) === 0;
                                      return (
                                        <tr key={rowIdx}>
                                          <td>
                                            <span
                                              className={`px-1.5 py-0.5 text-[11px] rounded-[2px] border font-semibold whitespace-nowrap ${
                                                alreadyCounted
                                                  ? "border-[var(--cv-rule-strong)] bg-[var(--cv-surface-sunken)] text-[var(--cv-ink-muted)]"
                                                  : d.status === "new"
                                                  ? "border-[var(--cv-gain)] bg-[var(--cv-gain-soft)] text-[var(--cv-gain)]"
                                                  : d.status === "settles"
                                                  ? "border-[var(--cv-accent)] bg-[var(--cv-accent-soft)] text-[var(--cv-accent)]"
                                                  : d.status === "conflict" ||
                                                      d.status === "question" ||
                                                      d.status === "problem"
                                                  ? d.skipped_before
                                                    ? "border-[var(--cv-rule-strong)] bg-[var(--cv-surface-sunken)] text-[var(--cv-ink)]"
                                                    : "border-[var(--cv-warning)] bg-[var(--cv-warning-soft)] text-[var(--cv-warning)]"
                                                  : "border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[var(--cv-ink-muted)]"
                                              }`}
                                            >
                                              {alreadyCounted
                                                ? "Already counted"
                                                : d.status === "new"
                                                ? "+ New"
                                                : d.status === "settles"
                                                ? "≈ Settles trades"
                                                : d.status === "question"
                                                ? "? Needs answer"
                                                : d.status === "problem"
                                                ? "! Problem"
                                                : d.status === "conflict"
                                                ? d.skipped_before
                                                  ? "Skipped before"
                                                  : "! Conflict"
                                                : "= Duplicate"}
                                            </span>
                                          </td>
                                          <td className="font-mono-code text-[12px] whitespace-nowrap">
                                            {d.trade_date}
                                          </td>
                                          <td>{d.event_type}</td>
                                          <td className="font-semibold">
                                            {d.instrument_name}
                                            {d.fd_reference_masked && !privacy && (
                                              <div className="text-[var(--cv-ink-muted)]">FD {d.fd_reference_masked}</div>
                                            )}
                                          </td>
                                          <td className="text-[12px] text-[var(--cv-ink-muted)]">
                                            {d.account_label}
                                          </td>
                                          <td className="num">{Number(d.quantity).toFixed(4)}</td>
                                          <td className="num">
                                            {alreadyCounted ? (
                                              <span className="text-[var(--cv-ink-muted)]">—</span>
                                            ) : (
                                              <Money value={d.amount} privacy={privacy} decimals={2} />
                                            )}
                                          </td>
                                          <td className="text-[12px] text-[var(--cv-ink-muted)]">
                                            <div>{privacy ? maskInrText(d.reason) : d.reason}</div>
                                            {d.status === "conflict" && (
                                              <select
                                                aria-label={`Conflict resolution for row ${rowIdx}`}
                                                value={item.conflictResolutions[rowIdx] || "skip"}
                                                onChange={(e) =>
                                                  setAnswers(item.id, {
                                                    conflictResolutions: { [rowIdx]: e.target.value },
                                                  })
                                                }
                                                className="mt-1 min-h-6 px-1.5 py-0.5 rounded-[2px] border border-[var(--cv-warning)] bg-[var(--cv-surface)] text-[11px] text-[var(--cv-ink)]"
                                              >
                                                <option value="skip">
                                                  {d.skipped_before
                                                    ? "Skip again (keep existing)"
                                                    : "Skip (keep existing)"}
                                                </option>
                                                <option value="keep_both">Keep both</option>
                                                {d.conflicting_event_id !== null &&
                                                  d.conflicting_event_id !== undefined && (
                                                    <option value="replace_existing">
                                                      Replace existing (#{d.conflicting_event_id})
                                                    </option>
                                                  )}
                                              </select>
                                            )}

                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          )}
                        </div>
  );
};
