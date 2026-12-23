import React, { useRef, useState } from "react";
import importCsvTemplate from "../assets/chavanni_import_template.csv?raw";
import { ApiError } from "../lib/api";
import { maskPanText } from "../lib/pan";
import {
  PAN_PATTERN,
  batchMissingPoints,
  cardKey,
  choicesForFile,
  fileId,
  type BatchItem,
  type ContributedFormatContext,
  type DiffFilter,
  type ColumnMappingSuggestedDetail,
  type ImportPreviewResponse,
  type InboxPageProps,
  type RecipeAmbiguousDetail,
  type UndoResult,
  type UnknownFileDetail,
} from "../lib/inbox";

function recipeAmbiguousFromError(err: unknown): RecipeAmbiguousDetail | null {
  if (!(err instanceof ApiError)) return null;
  const detail = err.detail;
  if (
    detail &&
    typeof detail === "object" &&
    (detail as { code?: string }).code === "recipe_ambiguous"
  ) {
    return detail as RecipeAmbiguousDetail;
  }
  return null;
}

function unknownFileFromError(err: unknown): UnknownFileDetail | null {
  if (!(err instanceof ApiError)) return null;
  const detail = err.detail;
  if (
    detail &&
    typeof detail === "object" &&
    (detail as { code?: string }).code === "unknown_file"
  ) {
    return detail as UnknownFileDetail;
  }
  return null;
}

function mappingOfferFromError(err: unknown): ColumnMappingSuggestedDetail | null {
  if (!(err instanceof ApiError)) return null;
  const detail = err.detail;
  if (
    detail &&
    typeof detail === "object" &&
    (detail as { code?: string }).code === "column_mapping_suggested"
  ) {
    return detail as ColumnMappingSuggestedDetail;
  }
  return null;
}

function previewOutdatedFromError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const detail = err.detail;
  return !!detail && typeof detail === "object" && (detail as { code?: string }).code === "preview_outdated";
}

function ownerConflictFromError(err: unknown): { accountKey: string | null; message: string } | null {
  if (!(err instanceof ApiError)) return null;
  const detail = err.detail;
  if (!detail || typeof detail !== "object") return null;
  const d = detail as { code?: unknown; account_key?: unknown; message?: unknown };
  if (d.code !== "owner_conflict" || typeof d.message !== "string") return null;
  return {
    accountKey: typeof d.account_key === "string" ? d.account_key : null,
    message: d.message,
  };
}

function initialConflictResolutions(res: ImportPreviewResponse): Record<number, string> {
  const out: Record<number, string> = {};
  for (const d of res.diff_events) {
    if (d.status === "conflict") {
      out[d.row_index ?? 0] = "skip";
    }
  }
  return out;
}

type PreviewDiff = ImportPreviewResponse["diff_events"][number];
const CONFLICT_ANSWERS = new Set(["skip", "keep_both", "replace_existing"]);

function conflictAnswerLabel(answer: string): string {
  if (answer === "keep_both") return "Keep both";
  if (answer === "replace_existing") return "Replace existing";
  return "Skip";
}

function samePreviewRow(oldRow: PreviewDiff, newRow: PreviewDiff): boolean {
  return (
    (oldRow.row_index ?? 0) === (newRow.row_index ?? 0) &&
    oldRow.account_key === newRow.account_key &&
    oldRow.instrument_key === newRow.instrument_key &&
    oldRow.event_type === newRow.event_type &&
    oldRow.trade_date === newRow.trade_date &&
    oldRow.quantity === newRow.quantity &&
    oldRow.price === newRow.price &&
    oldRow.amount === newRow.amount &&
    oldRow.fees === newRow.fees
  );
}

/** Keep saved conflict and depository answers only where the preview row still fits them. */
function carryPreviewAnswers(
  item: BatchItem,
  res: ImportPreviewResponse
): {
  conflictResolutions: Record<number, string>;
  depositoryAnswers: Record<string, string>;
  answerNotice: string | null;
} {
  const savedResolutions = (res.reread?.starting_conflict_resolutions ?? {}) as Record<
    string,
    string
  >;
  const savedDepository = (res.reread?.starting_depository_answers ?? {}) as Record<
    string,
    string
  >;
  const oldConflicts = new Map<number, PreviewDiff>();
  for (const d of item.preview?.diff_events ?? []) {
    if (d.status === "conflict") oldConflicts.set(d.row_index ?? 0, d);
  }
  const newConflicts = new Map<number, PreviewDiff>();
  for (const d of res.diff_events) {
    if (d.status === "conflict") newConflicts.set(d.row_index ?? 0, d);
  }
  const notices: string[] = [];
  const conflictResolutions: Record<number, string> = {};
  for (const [rowIdx, oldRow] of oldConflicts) {
    const oldAnswer = item.conflictResolutions[rowIdx];
    if (!oldAnswer || !CONFLICT_ANSWERS.has(oldAnswer)) continue;
    const newRow = newConflicts.get(rowIdx);
    if (newRow && samePreviewRow(oldRow, newRow)) {
      conflictResolutions[rowIdx] = oldAnswer;
    } else if (oldAnswer !== "skip") {
      const saved = savedResolutions[String(rowIdx)];
      conflictResolutions[rowIdx] =
        saved && CONFLICT_ANSWERS.has(saved) ? saved : "skip";
      notices.push(
        `Row ${rowIdx + 1}: your "${conflictAnswerLabel(oldAnswer)}" answer no longer fits because the row changed. It was reset to Skip.`
      );
    }
  }
  for (const rowIdx of newConflicts.keys()) {
    if (conflictResolutions[rowIdx] !== undefined) continue;
    const saved = savedResolutions[String(rowIdx)];
    conflictResolutions[rowIdx] =
      saved && CONFLICT_ANSWERS.has(saved) ? saved : "skip";
  }

  const oldGroups = new Map(
    (item.preview?.depository_groups ?? []).map((g) => [g.group_key, g])
  );
  const newGroups = new Map(
    (res.depository_groups ?? []).map((g) => [g.group_key, g])
  );
  const depositoryAnswers: Record<string, string> = {};
  for (const [key, oldAnswer] of Object.entries(item.depositoryAnswers)) {
    if (oldAnswer !== "add" && oldAnswer !== "skip") continue;
    const group = newGroups.get(key);
    if (group && group.needs_answer) {
      depositoryAnswers[key] = oldAnswer;
    } else if (oldGroups.has(key)) {
      notices.push(
        "Your answer for a depository question no longer applies because the rows changed. Check the question again."
      );
    }
  }
  for (const group of res.depository_groups ?? []) {
    if (!group.needs_answer || depositoryAnswers[group.group_key]) continue;
    const saved = savedDepository[group.group_key];
    if (saved === "add" || saved === "skip") depositoryAnswers[group.group_key] = saved;
  }
  return {
    conflictResolutions,
    depositoryAnswers,
    answerNotice: notices.length > 0 ? notices.join(" ") : null,
  };
}

/** The PANs and account links a file's preview or commit sends, in a fixed order. */
function choicesToSend(
  preview: ImportPreviewResponse,
  panMap: Record<string, string>,
  overrides: Record<string, number>
): { confs: Record<string, string>; links: Record<string, number> } {
  const sorted = <T,>(choices: Record<string, T>) =>
    Object.fromEntries(Object.entries(choices).sort(([a], [b]) => (a < b ? -1 : 1)));
  const confs: Record<string, string> = {};
  for (const [key, pan] of Object.entries(sorted(choicesForFile(preview, panMap)))) {
    const clean = pan.trim().toUpperCase();
    // An invalid PAN stays on the account card so it can be corrected there; don't send it.
    if (clean && PAN_PATTERN.test(clean)) confs[key] = clean;
  }
  return { confs, links: sorted(choicesForFile(preview, overrides)) };
}

export function useInboxImport({
  onPreview,
  onCommit,
  onBatchComplete,
  onRereadImport,
  pans,
  initialSourceKind = "",
}: Pick<InboxPageProps, "onPreview" | "onCommit" | "onBatchComplete" | "onRereadImport" | "pans" | "initialSourceKind">) {
  const [files, setFiles] = useState<File[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [password, setPassword] = useState("");
  const [sourceKind, setSourceKind] = useState(initialSourceKind);
  const [stepText, setStepText] = useState<string | null>(null);
  const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [diffFilter, setDiffFilter] = useState<Record<string, DiffFilter>>({});
  const [panMap, setPanMap] = useState<Record<string, string>>({});
  const [accountErrors, setAccountErrors] = useState<Record<string, string>>({});
  const [customPanAccounts, setCustomPanAccounts] = useState<Record<string, boolean>>({});
  // A PAN found in a statement (or typed) stays masked until revealed; privacy mode always masks.
  const [revealedPanInputs, setRevealedPanInputs] = useState<Record<string, boolean>>({});
  const [accountOverrides, setAccountOverrides] = useState<Record<string, number>>({});
  const [panBeforeLink, setPanBeforeLink] = useState<Record<string, string>>({});
  const [commitResult, setCommitResult] = useState<string | null>(null);
  const [manualCommits, setManualCommits] = useState<ContributedFormatContext[]>([]);
  const dismissManualCommit = (importFileId: number) =>
    setManualCommits((prev) => prev.filter((c) => c.importFileId !== importFileId));
  const dismissAllManualCommits = () => setManualCommits([]);
  const [previewFocusTick, setPreviewFocusTick] = useState(0);
  const [previewing, setPreviewing] = useState(false);
  const [previewSlow, setPreviewSlow] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runningJob, setRunningJob] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [confirmReverseId, setConfirmReverseId] = useState<number | null>(null);
  // What the last undo did: counts, what it decided where nobody was asked, and the note that
  // people/accounts/instruments it created stay.
  const [undoResult, setUndoResult] = useState<UndoResult | null>(null);
  const [confirmLostEdits, setConfirmLostEdits] = useState(false);
  // One number for all files and choices (PAN, links, matching). Every change raises it, and a
  // preview answer is applied only when it was made for the current number.
  const [previewStateVersion, setPreviewStateVersion] = useState(0);
  const previewStateVersionRef = useRef(0);
  const pendingPreviewsRef = useRef(0);
  const bumpPreviewState = () => {
    const next = previewStateVersionRef.current + 1;
    previewStateVersionRef.current = next;
    setPreviewStateVersion(next);
    return next;
  };
  const beginPreview = () => {
    pendingPreviewsRef.current += 1;
    setPreviewing(true);
  };
  const endPreview = () => {
    pendingPreviewsRef.current = Math.max(0, pendingPreviewsRef.current - 1);
    if (pendingPreviewsRef.current === 0) setPreviewing(false);
  };
  const stalePreviewMessage =
    "The choices changed while the file was being read. Run the preview again.";

  React.useEffect(() => {
    if (!previewing) {
      setPreviewSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setPreviewSlow(true), 2000);
    return () => window.clearTimeout(timer);
  }, [previewing]);

  const repreviewStateRef = useRef<{
    pending: {
      nextPanMap: Record<string, string>;
      nextOverrides: Record<string, number>;
      items: BatchItem[];
    } | null;
    promise: Promise<void> | null;
  }>({ pending: null, promise: null });

  const runRepreviewWithPanMap = async (
    nextPanMap: Record<string, string>,
    nextOverrides: Record<string, number> = accountOverrides,
    items: BatchItem[] = batchItems
  ) => {
    const targets = items.filter(
      (item) => item.preview && !item.preview.already_imported && !item.commitResult
    );
    if (targets.length === 0) return;
    const version = previewStateVersionRef.current;
    beginPreview();
    const firstTarget = targets[0];
    setStepText(
      `Reading ${maskPanText(firstTarget.fileName ?? firstTarget.file.name)} & matching folios…`
    );
    // The list of hand edits that would be lost can change, so an earlier tick doesn't count.
    setConfirmLostEdits(false);
    const patched: Record<string, ImportPreviewResponse> = {};
    const failed: Record<
      string,
      {
        message: string;
        unknownFile: UnknownFileDetail | null;
        mappingOffer: ColumnMappingSuggestedDetail | null;
      }
    > = {};
    try {
      for (const item of targets) {
        if (version !== previewStateVersionRef.current) return;
        const current = item.preview;
        if (!current) continue;
        const fd = new FormData();
        if (item.rereadImportId == null) {
          fd.append("file", item.file);
        }
        const pw = item.rereadImportId != null ? item.rereadPassword ?? password : password;
        if (pw) fd.append("password", pw);
        if (sourceKind && item.rereadImportId == null) fd.append("source_kind", sourceKind);
        if (item.rereadImportId == null) {
          const activeRecipeId =
            item.mappingSource === "recipe" ? item.recipeId ?? current.recipe?.id ?? null : null;
          if (activeRecipeId) {
            fd.append("recipe_id", activeRecipeId);
          } else {
            const itemMapping = item.mapping ?? current.column_mapping ?? null;
            if (itemMapping) {
              fd.append("mapping", JSON.stringify(itemMapping));
            }
          }
        }
        const { confs, links } = choicesToSend(current, nextPanMap, nextOverrides);
        if (Object.keys(confs).length > 0) {
          fd.append("pan_confirmations", JSON.stringify(confs));
        }
        if (Object.keys(links).length > 0) {
          fd.append("account_overrides", JSON.stringify(links));
        }
        if (item.rereadImportId != null) {
          fd.append("use_saved_choices", "false");
          fd.append("conflict_resolutions", JSON.stringify(item.conflictResolutions));
          fd.append("depository_answers", JSON.stringify(item.depositoryAnswers));
        }
        try {
          const res =
            item.rereadImportId != null
              ? await onRereadImport(item.rereadImportId, fd)
              : await onPreview(fd);
          if (version !== previewStateVersionRef.current) return;
          patched[item.id] = res;
          const cleared = (item.preview?.unconfirmed_accounts ?? []).map((acc) => cardKey(acc));
          if (cleared.length > 0) {
            setAccountErrors((prev) => {
              if (!cleared.some((k) => k in prev)) return prev;
              const next = { ...prev };
              for (const k of cleared) delete next[k];
              return next;
            });
          }
        } catch (err) {
          if (version !== previewStateVersionRef.current) return;
          const conflict = ownerConflictFromError(err);
          if (conflict) {
            const accounts = item.preview?.unconfirmed_accounts ?? [];
            const match =
              accounts.find((acc) => acc.account_key === conflict.accountKey) ??
              (accounts.length === 1 ? accounts[0] : null);
            if (match) {
              setAccountErrors((prev) => ({ ...prev, [cardKey(match)]: conflict.message }));
              setBatchItems((cur) =>
                cur.map((it) =>
                  it.id === item.id
                    ? { ...it, error: null, unknownFile: null, mappingOffer: null }
                    : it
                )
              );
              continue;
            }
          }
          failed[item.id] = {
            message: err instanceof Error ? err.message : "Failed to parse file",
            unknownFile: unknownFileFromError(err),
            mappingOffer: mappingOfferFromError(err),
          };
        }
      }
      if (version !== previewStateVersionRef.current) return;
      setBatchItems((cur) =>
        cur.map((it) => {
          const res = patched[it.id];
          if (res) {
            return {
              ...it,
              preview: res,
              previewVersion: version,
              error: null,
              unknownFile: null,
              mappingOffer: null,
              commitError: null,
              ...carryPreviewAnswers(it, res),
            };
          }
          const failure = failed[it.id];
          if (failure) {
            return {
              ...it,
              preview: it.preview,
              error: failure.message,
              unknownFile: failure.unknownFile,
              mappingOffer: failure.mappingOffer,
              commitError: null,
            };
          }
          return it;
        })
      );
      setStepText(null);
    } finally {
      endPreview();
    }
  };

  const repreviewWithPanMap = (
    nextPanMap: Record<string, string>,
    nextOverrides: Record<string, number> = accountOverrides,
    items: BatchItem[] = batchItems
  ): Promise<void> => {
    repreviewStateRef.current.pending = {
      nextPanMap: { ...nextPanMap },
      nextOverrides: { ...nextOverrides },
      items,
    };
    if (!repreviewStateRef.current.promise) {
      repreviewStateRef.current.promise = (async () => {
        try {
          while (repreviewStateRef.current.pending) {
            const job = repreviewStateRef.current.pending;
            repreviewStateRef.current.pending = null;
            await runRepreviewWithPanMap(job.nextPanMap, job.nextOverrides, job.items);
          }
        } finally {
          repreviewStateRef.current.promise = null;
        }
      })();
    }
    return repreviewStateRef.current.promise;
  };

  const choosePanForAccounts = (accountKeys: string[], pan: string) => {
    bumpPreviewState();
    const keys = new Set(accountKeys);
    const nextMap = { ...panMap };
    for (const key of keys) nextMap[key] = pan;
    setPanMap(nextMap);
    setAccountErrors((prev) => {
      if (![...keys].some((key) => key in prev)) return prev;
      const next = { ...prev };
      for (const key of keys) delete next[key];
      return next;
    });
    setPanBeforeLink((prev) => {
      if (![...keys].some((key) => key in prev)) return prev;
      const next = { ...prev };
      for (const key of keys) if (key in next) next[key] = pan;
      return next;
    });
    return nextMap;
  };

  // A PAN the user picks also counts after a link is taken back.
  const choosePan = (accountKey: string, pan: string) =>
    choosePanForAccounts([accountKey], pan);

  // Linking uses the PAN of the linked account's owner. Going back to "Auto" brings back the PAN
  // the file or the user gave, so a tried link never moves the file to somebody else.
  const linkAccount = (accountKey: string, account: { id: number; owner_pan?: string | null } | null) => {
    bumpPreviewState();
    setAccountErrors((prev) => {
      if (!(accountKey in prev)) return prev;
      const next = { ...prev };
      delete next[accountKey];
      return next;
    });
    const ownPan = accountKey in panBeforeLink ? panBeforeLink[accountKey] : panMap[accountKey] ?? "";
    const nextOverrides = { ...accountOverrides };
    const nextBefore = { ...panBeforeLink };
    if (account) {
      nextOverrides[accountKey] = account.id;
      nextBefore[accountKey] = ownPan;
    } else {
      delete nextOverrides[accountKey];
      delete nextBefore[accountKey];
    }
    const nextMap = { ...panMap, [accountKey]: account?.owner_pan || ownPan };
    setPanBeforeLink(nextBefore);
    setAccountOverrides(nextOverrides);
    setPanMap(nextMap);
    void repreviewWithPanMap(nextMap, nextOverrides);
  };

  // A re-read shows the units before and after, which depend on every answer: work them out again.
  const setAnswers = (
    itemId: string,
    answers: Partial<Pick<BatchItem, "conflictResolutions" | "depositoryAnswers">>
  ) => {
    const next = batchItems.map((it) =>
      it.id === itemId
        ? {
            ...it,
            conflictResolutions: { ...it.conflictResolutions, ...answers.conflictResolutions },
            depositoryAnswers: { ...it.depositoryAnswers, ...answers.depositoryAnswers },
            answerNotice: null,
          }
        : it
    );
    const rereadChanged = next.some((it) => it.id === itemId && it.rereadImportId != null);
    if (rereadChanged) bumpPreviewState();
    setBatchItems(next);
    if (rereadChanged) {
      void repreviewWithPanMap(panMap, accountOverrides, next);
    }
  };

  const addFiles = (incoming: FileList | File[]) => {
    const arr = Array.from(incoming);
    if (arr.length === 0) return;
    bumpPreviewState();
    setFiles((prev) => {
      const seen = new Set(prev.map(fileId));
      const merged = [...prev];
      for (const f of arr) {
        const id = fileId(f);
        if (!seen.has(id)) {
          seen.add(id);
          merged.push(f);
        }
      }
      return merged.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    });
    setBatchItems([]);
    setExpandedIds({});
    setDiffFilter({});
    setError(null);
    setCommitResult(null);
    setAccountOverrides({});
    setPanBeforeLink({});
    setAccountErrors({});
    setConfirmLostEdits(false);
    setStepText(null);
  };

  const removeFile = (idToRemove: string) => {
    bumpPreviewState();
    setFiles((prev) => prev.filter((f) => fileId(f) !== idToRemove));
    setBatchItems([]);
    setAccountErrors({});
    setExpandedIds({});
    setError(null);
    setCommitResult(null);
    setStepText(null);
  };

  const clearAllFiles = () => {
    bumpPreviewState();
    setFiles([]);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    setBatchItems([]);
    setExpandedIds({});
    setPanMap({});
    setCustomPanAccounts({});
    setAccountOverrides({});
    setPanBeforeLink({});
    setAccountErrors({});
    setConfirmLostEdits(false);
    setError(null);
    setCommitResult(null);
    setStepText(null);
  };

  const previewOnce = async (
    target: BatchItem,
    mapping: Record<string, unknown>,
    choices: ReturnType<typeof choicesToSend>
  ) => {
    const fd = new FormData();
    fd.append("file", target.file);
    if (sourceKind) fd.append("source_kind", sourceKind);
    fd.append("mapping", JSON.stringify(mapping));
    if (Object.keys(choices.confs).length > 0) {
      fd.append("pan_confirmations", JSON.stringify(choices.confs));
    }
    if (Object.keys(choices.links).length > 0) {
      fd.append("account_overrides", JSON.stringify(choices.links));
    }
    const res = await onPreview(fd);
    const filled = { panMap: {} as Record<string, string>, customPan: {} as Record<string, boolean> };
    for (const acc of res.unconfirmed_accounts) {
      const key = cardKey(acc);
      // Another person's account: the owner must be picked, never filled in (#150).
      const pan =
        acc.owner_conflict || acc.owner_choice_required
          ? ""
          : panMap[key] ??
            (acc.existing_pan || acc.detected_pan || (pans.length === 1 ? pans[0].pan : ""));
      filled.panMap[key] = pan;
      if (pan && pans.length > 0 && !(key in panMap) && !pans.some((p) => p.pan === pan)) {
        filled.customPan[key] = true;
      }
    }
    return { res, filled };
  };

  const repreviewOtherBatchItems = async (
    excludeItemId: string,
    version: number,
    mergedPanMap: Record<string, string>
  ): Promise<void> => {
    const others = batchItems.filter((it) => {
      if (
        it.id === excludeItemId ||
        !it.preview ||
        it.preview.already_imported ||
        it.commitResult ||
        it.previewVersion === version ||
        it.rereadImportId != null
      ) {
        return false;
      }
      const activeRecipeId =
        it.mappingSource === "recipe" ? it.recipeId ?? it.preview.recipe?.id ?? null : null;
      if (
        it.preview.source_kind === "column_mapping" &&
        !activeRecipeId &&
        !(it.mapping ?? it.preview.column_mapping)
      ) {
        return false;
      }
      return true;
    });
    for (const other of others) {
      if (version !== previewStateVersionRef.current) throw new Error(stalePreviewMessage);
      const otherCurrent = other.preview;
      if (!otherCurrent) continue;
      const fd = new FormData();
      fd.append("file", other.file);
      if (password) fd.append("password", password);
      if (sourceKind) fd.append("source_kind", sourceKind);
      const activeRecipeId =
        other.mappingSource === "recipe" ? other.recipeId ?? otherCurrent.recipe?.id ?? null : null;
      const otherMapping = activeRecipeId
        ? null
        : other.mapping ?? otherCurrent.column_mapping ?? null;
      if (activeRecipeId) {
        fd.append("recipe_id", activeRecipeId);
      } else if (otherMapping) {
        fd.append("mapping", JSON.stringify(otherMapping));
      }
      const otherChoices = choicesToSend(otherCurrent, mergedPanMap, accountOverrides);
      if (Object.keys(otherChoices.confs).length > 0) {
        fd.append("pan_confirmations", JSON.stringify(otherChoices.confs));
      }
      if (Object.keys(otherChoices.links).length > 0) {
        fd.append("account_overrides", JSON.stringify(otherChoices.links));
      }
      try {
        const otherRes = await onPreview(fd);
        if (version !== previewStateVersionRef.current) throw new Error(stalePreviewMessage);
        setBatchItems((cur) =>
          cur.map((it) =>
            it.id === other.id
              ? {
                  ...it,
                  preview: otherRes,
                  previewVersion: version,
                  error: null,
                  unknownFile: null,
                  mappingOffer: null,
                  recipeAmbiguous: null,
                  commitError: null,
                  mappingSource: activeRecipeId ? "recipe" : it.mappingSource,
                  recipeId: activeRecipeId ?? it.recipeId,
                  mapping: activeRecipeId ? null : otherMapping ?? it.mapping ?? null,
                  ...carryPreviewAnswers(it, otherRes),
                }
              : it
          )
        );
      } catch (err) {
        if (version !== previewStateVersionRef.current) throw new Error(stalePreviewMessage);
        setBatchItems((cur) =>
          cur.map((it) =>
            it.id === other.id
              ? {
                  ...it,
                  preview: it.preview,
                  error: err instanceof Error ? err.message : "Failed to parse file",
                  unknownFile: unknownFileFromError(err) ?? it.unknownFile,
                  mappingOffer: mappingOfferFromError(err) ?? it.mappingOffer,
                  recipeAmbiguous: recipeAmbiguousFromError(err) ?? it.recipeAmbiguous,
                  commitError: null,
                }
              : it
          )
        );
      }
    }
  };

  const previewWithRecipe = async (
    itemId: string,
    recipeId: string
  ): Promise<ImportPreviewResponse> => {
    const target = batchItems.find((it) => it.id === itemId);
    if (!target) throw new Error("This file is no longer in the list.");
    if (pendingPreviewsRef.current > 0) {
      throw new Error("Wait for the preview that is running to finish.");
    }
    bumpPreviewState();
    const version = previewStateVersionRef.current;
    beginPreview();
    setError(null);
    setCommitResult(null);
    setStepText(`Reading ${maskPanText(target.fileName ?? target.file.name)} & matching folios…`);
    try {
      const fd = new FormData();
      fd.append("file", target.file);
      if (password) fd.append("password", password);
      fd.append("recipe_id", recipeId);
      if (target.preview) {
        const existingChoices = choicesToSend(target.preview, panMap, accountOverrides);
        if (Object.keys(existingChoices.confs).length > 0) {
          fd.append("pan_confirmations", JSON.stringify(existingChoices.confs));
        }
        if (Object.keys(existingChoices.links).length > 0) {
          fd.append("account_overrides", JSON.stringify(existingChoices.links));
        }
      }
      const res = await onPreview(fd);
      if (version !== previewStateVersionRef.current) throw new Error(stalePreviewMessage);
      const nextPan: Record<string, string> = {};
      const nextCustom: Record<string, boolean> = {};
      for (const acc of res.unconfirmed_accounts) {
        if (!(cardKey(acc) in panMap)) {
          const candidate =
            acc.owner_conflict || acc.owner_choice_required
              ? ""
              : acc.existing_pan ||
                acc.detected_pan ||
                (pans.length === 1 ? pans[0].pan : "");
          nextPan[cardKey(acc)] = candidate;
          if (candidate && pans.length > 0 && !pans.some((p) => p.pan === candidate)) {
            nextCustom[cardKey(acc)] = true;
          }
        }
      }
      setBatchItems((cur) =>
        cur.map((it) =>
          it.id === itemId
            ? {
                ...it,
                preview: res,
                previewVersion: version,
                error: null,
                unknownFile: null,
                mappingOffer: null,
                recipeAmbiguous: null,
                commitError: null,
                commitResult: null,
                conflictResolutions: initialConflictResolutions(res),
                depositoryAnswers: {},
                answerNotice: null,
                mappingSource: "recipe",
                recipeId,
                mapping: null,
              }
            : it
        )
      );
      setExpandedIds((prev) => ({ ...prev, [itemId]: true }));
      const mergedPanMap = { ...panMap, ...nextPan };
      if (Object.keys(nextPan).length > 0) {
        setPanMap((prev) => ({ ...prev, ...nextPan }));
      }
      if (Object.keys(nextCustom).length > 0) {
        setCustomPanAccounts((prev) => ({ ...nextCustom, ...prev }));
      }
      setConfirmLostEdits(false);
      await repreviewOtherBatchItems(itemId, version, mergedPanMap);
      setStepText(`Ready to review (${maskPanText(target.fileName ?? target.file.name)})`);
      return res;
    } catch (err) {
      if (version === previewStateVersionRef.current) {
        setStepText(null);
        setBatchItems((cur) =>
          cur.map((it) =>
            it.id === itemId
              ? {
                  ...it,
                  error: err instanceof Error ? err.message : "Failed to parse file",
                  unknownFile: unknownFileFromError(err),
                  mappingOffer: mappingOfferFromError(err),
                  recipeAmbiguous: recipeAmbiguousFromError(err),
                }
              : it
          )
        );
      }
      throw err;
    } finally {
      endPreview();
    }
  };

  const previewWithMapping = async (
    itemId: string,
    mapping: Record<string, unknown>
  ): Promise<ImportPreviewResponse> => {
    const target = batchItems.find((it) => it.id === itemId);
    if (!target) throw new Error("This file is no longer in the list.");
    if (pendingPreviewsRef.current > 0) {
      throw new Error("Wait for the preview that is running to finish.");
    }
    bumpPreviewState();
    const version = previewStateVersionRef.current;
    beginPreview();
    // Keep the matching that is being previewed on the card even while the answer is pending:
    // a PAN change meanwhile must re-preview with this matching, not the older one.
    setBatchItems((cur) =>
      cur.map((it) =>
        it.id === itemId
          ? { ...it, mapping, mappingSource: "manual", recipeId: null, recipeAmbiguous: null }
          : it
      )
    );
    setError(null);
    setCommitResult(null);
    setStepText(`Reading ${maskPanText(target.fileName ?? target.file.name)} & matching folios…`);
    try {
      // The preview must be made with the PANs and links the commit will use: a changed account
      // name can bring back a choice from earlier or from another file, so ask again with those.
      let choices = target.preview
        ? choicesToSend(target.preview, panMap, accountOverrides)
        : { confs: {}, links: {} };
      let { res, filled } = await previewOnce(target, mapping, choices);
      if (version !== previewStateVersionRef.current) throw new Error(stalePreviewMessage);
      for (let turn = 0; turn < 3; turn += 1) {
        const wanted = choicesToSend(res, filled.panMap, accountOverrides);
        const notSent =
          Object.entries(wanted.confs).some(([key, pan]) => choices.confs[key] !== pan) ||
          Object.entries(wanted.links).some(([key, id]) => choices.links[key] !== id);
        if (!notSent) break;
        choices = wanted;
        try {
          ({ res, filled } = await previewOnce(target, mapping, choices));
          if (version !== previewStateVersionRef.current) throw new Error(stalePreviewMessage);
        } catch (err) {
          if (version !== previewStateVersionRef.current) throw new Error(stalePreviewMessage);
          // The remembered PAN isn't possible for this account: keep the preview and ask there.
          const conflict = ownerConflictFromError(err);
          const account = res.unconfirmed_accounts.find(
            (acc) => acc.account_key === conflict?.accountKey
          );
          if (!conflict || !account) throw err;
          setAccountErrors((prev) => ({ ...prev, [cardKey(account)]: conflict.message }));
          break;
        }
      }
      if (version !== previewStateVersionRef.current) throw new Error(stalePreviewMessage);
      setBatchItems((cur) =>
        cur.map((it) =>
          it.id === itemId
            ? {
                ...it,
                preview: res,
                previewVersion: version,
                error: null,
                unknownFile: null,
                mappingOffer: null,
                recipeAmbiguous: null,
                commitError: null,
                commitResult: null,
                conflictResolutions: initialConflictResolutions(res),
                depositoryAnswers: {},
                answerNotice: null,
                mappingSource: "manual",
                recipeId: null,
                mapping,
              }
            : it
        )
      );
      setExpandedIds((prev) => ({ ...prev, [itemId]: true }));
      const mergedPanMap = { ...panMap, ...filled.panMap };
      setPanMap((prev) => ({ ...prev, ...filled.panMap }));
      setCustomPanAccounts((prev) => ({ ...filled.customPan, ...prev }));
      setConfirmLostEdits(false);
      // Other previews may have been made before this matching change raised the state number;
      // ask again with the same choices so the whole batch carries the current number.
      await repreviewOtherBatchItems(itemId, version, mergedPanMap);
      if (version !== previewStateVersionRef.current) throw new Error(stalePreviewMessage);
      setStepText("Ready to review (1 file)");
      return res;
    } catch (err) {
      if (version !== previewStateVersionRef.current) throw new Error(stalePreviewMessage);
      const conflict = ownerConflictFromError(err);
      if (conflict) {
        const oldPreview = batchItems.find((it) => it.id === itemId)?.preview;
        const account =
          oldPreview?.unconfirmed_accounts.find((acc) => acc.account_key === conflict.accountKey) ??
          (oldPreview?.unconfirmed_accounts.length === 1
            ? oldPreview.unconfirmed_accounts[0]
            : null);
        if (account) {
          setAccountErrors((prev) => ({ ...prev, [cardKey(account)]: conflict.message }));
          setBatchItems((cur) =>
            cur.map((it) =>
              it.id === itemId
                ? { ...it, error: null, unknownFile: null, mappingOffer: null }
                : it
            )
          );
          setStepText("Ready to review (1 file)");
          return batchItems.find((it) => it.id === itemId)!.preview as ImportPreviewResponse;
        }
      }
      setBatchItems((cur) =>
        cur.map((it) =>
          it.id === itemId
            ? {
                ...it,
                // Keep the account cards of the old preview so a wrong PAN can be corrected there.
                preview: it.preview,
                error: err instanceof Error ? err.message : "Failed to parse file",
                unknownFile: unknownFileFromError(err) ?? it.unknownFile,
                mappingOffer: mappingOfferFromError(err) ?? it.mappingOffer,
                commitError: null,
                commitResult: null,
              }
            : it
        )
      );
      setStepText(null);
      throw err;
    } finally {
      endPreview();
    }
  };

  const handlePreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (files.length === 0 || pendingPreviewsRef.current > 0 || committing) return;
    bumpPreviewState();
    const version = previewStateVersionRef.current;
    beginPreview();
    setError(null);
    setCommitResult(null);
    setAccountErrors({});
    const results: BatchItem[] = [];
    const nextPanMap: Record<string, string> = {};
    const nextCustomPan: Record<string, boolean> = {};
    const nextExpanded: Record<string, boolean> = {};

    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const id = fileId(f);
        setStepText(
          files.length === 1
            ? `Reading ${maskPanText(f.name)} & matching folios…`
            : `Previewing file ${i + 1} of ${files.length}: ${maskPanText(f.name)}…`
        );
        try {
          const fd = new FormData();
          fd.append("file", f);
          if (password) fd.append("password", password);
          if (sourceKind) fd.append("source_kind", sourceKind);
          const res = await onPreview(fd);
          if (version !== previewStateVersionRef.current) return;

          for (const acc of res.unconfirmed_accounts) {
            if (!(cardKey(acc) in nextPanMap)) {
              // Another person's account: the owner must be picked, never filled in (#150).
              const candidate =
                acc.owner_conflict || acc.owner_choice_required
                  ? ""
                  : acc.existing_pan ||
                    acc.detected_pan ||
                    (pans.length === 1 ? pans[0].pan : "");
              nextPanMap[cardKey(acc)] = candidate;
              if (candidate && pans.length > 0 && !pans.some((p) => p.pan === candidate)) {
                nextCustomPan[cardKey(acc)] = true;
              }
            }
          }
          const isRecipe = !!res.recipe;
          results.push({
            id,
            file: f,
            fileName: f.name,
            preview: res,
            previewVersion: version,
            error: null,
            unknownFile: null,
            mappingOffer: null,
            recipeAmbiguous: null,
            conflictResolutions: initialConflictResolutions(res),
            depositoryAnswers: {},
            answerNotice: null,
            mappingSource: isRecipe
              ? "recipe"
              : res.source_kind === "column_mapping"
              ? "manual"
              : null,
            recipeId: res.recipe?.id ?? null,
            mapping: isRecipe ? null : res.column_mapping ?? null,
            commitResult: null,
            commitError: null,
          });
          if (
            files.length === 1 ||
            res.conflict_count > 0 ||
            res.question_count > 0 ||
            (res.skipped_before_count ?? 0) > 0 ||
            res.warnings.length > 0
          ) {
            nextExpanded[id] = true;
          }
        } catch (err) {
          if (version !== previewStateVersionRef.current) return;
          results.push({
            id,
            file: f,
            fileName: f.name,
            preview: null,
            error: err instanceof Error ? err.message : "Failed to parse file",
            unknownFile: unknownFileFromError(err),
            mappingOffer: mappingOfferFromError(err),
            recipeAmbiguous: recipeAmbiguousFromError(err),
            conflictResolutions: {},
            depositoryAnswers: {},
            commitResult: null,
            commitError: null,
          });
          nextExpanded[id] = true;
        }
      }
      if (version !== previewStateVersionRef.current) return;
      setBatchItems(results);
      setPanMap(nextPanMap);
      setCustomPanAccounts(nextCustomPan);
      setExpandedIds(nextExpanded);
      setAccountOverrides({});
      setPanBeforeLink({});
      setConfirmLostEdits(false);
      const ready = results.filter((r) => r.preview !== null).length;
      const failed = results.length - ready;
      setStepText(
        failed > 0
          ? `Ready to review (${ready} parsed, ${failed} failed)`
          : `Ready to review (${ready} file${ready === 1 ? "" : "s"})`
      );
      setPreviewFocusTick((n) => n + 1);
    } finally {
      endPreview();
    }
  };

  const startReread = async (importId: number, rereadPassword?: string) => {
    bumpPreviewState();
    const version = previewStateVersionRef.current;
    beginPreview();
    setError(null);
    setCommitResult(null);
    setAccountErrors({});
    try {
      const fd = new FormData();
      if (rereadPassword) fd.append("password", rereadPassword);
      const res = await onRereadImport(importId, fd);
      if (version !== previewStateVersionRef.current) return res;
      const id = `reread-${importId}-${Date.now()}`;
      const nextPanMap: Record<string, string> = {};
      const nextCustomPan: Record<string, boolean> = {};
      for (const acc of res.unconfirmed_accounts) {
        const candidate =
          acc.owner_conflict || (acc.owner_choice_required && !acc.confirmed_pan)
            ? ""
            : acc.confirmed_pan || acc.existing_pan || acc.detected_pan || "";
        nextPanMap[cardKey(acc)] = candidate;
        if (candidate && pans.length > 0 && !pans.some((p) => p.pan === candidate)) {
          nextCustomPan[cardKey(acc)] = true;
        }
      }
      const savedResolutions = (res.reread?.starting_conflict_resolutions ?? {}) as Record<
        string,
        string
      >;
      const initResolutions: Record<number, string> = {};
      for (const d of res.diff_events) {
        if (d.status === "conflict") {
          initResolutions[d.row_index ?? 0] = savedResolutions[String(d.row_index ?? 0)] || "skip";
        }
      }
      const initAnswers: Record<string, string> = {};
      for (const g of res.depository_groups ?? []) {
        const saved = res.reread?.starting_depository_answers?.[g.group_key];
        if (g.needs_answer && (saved === "add" || saved === "skip")) {
          initAnswers[g.group_key] = saved;
        }
      }
      const rereadMapping = res.column_mapping as
        | { used_recipe?: boolean; recipe_id?: string }
        | null
        | undefined;
      const rereadUsedRecipe = !!(res.recipe || rereadMapping?.used_recipe);
      const item: BatchItem = {
        id,
        file: new File([], res.filename),
        fileName: res.filename,
        preview: res,
        previewVersion: version,
        error: null,
        unknownFile: null,
        mappingOffer: null,
        conflictResolutions: initResolutions,
        depositoryAnswers: initAnswers,
        answerNotice: null,
        mappingSource: rereadUsedRecipe
          ? "recipe"
          : res.source_kind === "column_mapping"
          ? "manual"
          : null,
        recipeId: res.recipe?.id ?? rereadMapping?.recipe_id ?? null,
        mapping: res.column_mapping ?? null,
        commitResult: null,
        commitError: null,
        rereadImportId: importId,
        rereadPassword: rereadPassword || undefined,
      };
      setBatchItems([item]);
      setExpandedIds({ [id]: true });
      setPanMap(nextPanMap);
      setCustomPanAccounts(nextCustomPan);
      const savedLinks = (res.reread?.starting_account_overrides ?? {}) as Record<string, number>;
      setAccountOverrides(
        Object.fromEntries(
          res.unconfirmed_accounts
            .filter((acc) => acc.account_key in savedLinks)
            .map((acc) => [cardKey(acc), savedLinks[acc.account_key]])
        )
      );
      setPanBeforeLink({});
      setConfirmLostEdits(false);
      setDiffFilter({});
      setStepText("Ready to review (1 file)");
      setPreviewFocusTick((n) => n + 1);
      return res;
    } finally {
      endPreview();
    }
  };

  const handleCommit = async () => {
    const version = previewStateVersionRef.current;
    const hasOutdatedPreview = batchItems.some(
      (it) =>
        it.preview &&
        !it.preview.already_imported &&
        !it.commitResult &&
        it.previewVersion !== version
    );
    const commitTargets = batchItems.filter(
      (item) =>
        item.preview &&
        !item.preview.already_imported &&
        !item.commitResult &&
        item.previewVersion === version
    );
    if (
      commitTargets.length === 0 ||
      committing ||
      previewing ||
      pendingPreviewsRef.current > 0 ||
      hasOutdatedPreview
    ) {
      return;
    }
    if (batchMissingPoints(batchItems, panMap, accountOverrides, accountErrors).length > 0) return;
    if (lostEditMessages.length > 0 && !confirmLostEdits) return;

    setError(null);
    setCommitResult(null);
    setCommitting(true);
    let totalInserted = 0;
    let totalSkipped = 0;
    let totalSnapshots = 0;
    let totalSettled = 0;
    let succeededFiles = 0;
    let alreadyImportedFiles = 0;
    let failedCommits = 0;
    let waitingFiles = 0;
    const waitingIds = new Set<string>();
    const outdated: number[] = [];
    const updated = [...batchItems];

    try {
      for (let i = 0; i < updated.length; i++) {
        const item = updated[i];
        if (
          !item.preview ||
          item.preview.already_imported ||
          item.commitResult ||
          item.previewVersion !== version
        ) {
          continue;
        }
        setStepText(
          commitTargets.length === 1
            ? `Committing ${maskPanText(item.fileName ?? item.file.name)}…`
            : `Committing file ${succeededFiles + failedCommits + outdated.length + 1} of ${commitTargets.length}: ${maskPanText(item.fileName ?? item.file.name)}…`
        );
        try {
          const res = await onCommit(
            item.preview.preview_token,
            choicesForFile(item.preview, panMap),
            false,
            item.conflictResolutions,
            item.depositoryAnswers,
            choicesForFile(item.preview, accountOverrides),
            confirmLostEdits,
            true
          );
          updated[i] = { ...item, commitResult: res, commitError: null, previewNotice: null };
          totalInserted += res.inserted_events;
          totalSkipped += res.skipped_duplicates;
          totalSnapshots += res.inserted_snapshots;
          totalSettled += (res.settled_events ?? 0) + (res.settled_stored_rows ?? 0);
          succeededFiles += 1;
          if (res.already_imported) {
            alreadyImportedFiles += 1;
          } else if (
            res.import_file_id &&
            item.preview.source_kind === "column_mapping" &&
            item.mappingSource !== "recipe" &&
            !item.preview.recipe &&
            !(item.preview.column_mapping as { used_recipe?: boolean } | null)?.used_recipe
          ) {
            const committedId = res.import_file_id;
            const kindVal =
              typeof item.mapping?.kind === "string" ? item.mapping.kind : null;
            setManualCommits((prev) =>
              prev.some((c) => c.importFileId === committedId)
                ? prev
                : [
                    ...prev,
                    {
                      importFileId: committedId,
                      fileName: item.fileName ?? item.file.name,
                      kind: kindVal,
                    },
                  ]
            );
          }
        } catch (err) {
          if (previewOutdatedFromError(err)) {
            // The records changed after this preview. Read the file again once the batch has
            // added everything it can, so that the new preview is still right for the next click.
            outdated.push(i);
            updated[i] = { ...item, commitError: null };
          } else {
            failedCommits += 1;
            updated[i] = {
              ...item,
              commitError: err instanceof Error ? err.message : "Commit failed",
            };
            setExpandedIds((prev) => ({ ...prev, [item.id]: true }));
          }
        }
        setBatchItems([...updated]);
      }

      for (const i of outdated) {
        setStepText(`Reading ${maskPanText(updated[i].fileName ?? updated[i].file.name)} again…`);
        // The same choices and the answers that still fit; then it waits for a fresh Commit click.
        try {
          const current = updated[i].preview;
          if (!current) continue;
          const fd = new FormData();
          if (updated[i].rereadImportId == null) {
            fd.append("file", updated[i].file);
          }
          const pw =
            updated[i].rereadImportId != null
              ? updated[i].rereadPassword ?? password
              : password;
          if (pw) fd.append("password", pw);
          if (sourceKind && updated[i].rereadImportId == null) fd.append("source_kind", sourceKind);
          if (updated[i].rereadImportId == null) {
            const activeRecipeId =
              updated[i].mappingSource === "recipe"
                ? updated[i].recipeId ?? current.recipe?.id ?? null
                : null;
            if (activeRecipeId) {
              fd.append("recipe_id", activeRecipeId);
            } else {
              const itemMapping = updated[i].mapping ?? current.column_mapping ?? null;
              if (itemMapping) {
                fd.append("mapping", JSON.stringify(itemMapping));
              }
            }
          }
          const { confs, links } = choicesToSend(current, panMap, accountOverrides);
          if (Object.keys(confs).length > 0) {
            fd.append("pan_confirmations", JSON.stringify(confs));
          }
          if (Object.keys(links).length > 0) {
            fd.append("account_overrides", JSON.stringify(links));
          }
          if (updated[i].rereadImportId != null) {
            fd.append("use_saved_choices", "false");
            fd.append("conflict_resolutions", JSON.stringify(updated[i].conflictResolutions));
            fd.append("depository_answers", JSON.stringify(updated[i].depositoryAnswers));
          }
          const res =
            updated[i].rereadImportId != null
              ? await onRereadImport(updated[i].rereadImportId!, fd)
              : await onPreview(fd);
          const carried = carryPreviewAnswers(updated[i], res);
          updated[i] = {
            ...updated[i],
            preview: res,
            previewVersion: version,
            error: null,
            unknownFile: null,
            mappingOffer: null,
            commitError: null,
            commitResult: null,
            ...carried,
            previewNotice:
              succeededFiles > 0
                ? "A file you just imported changed what this one adds. Check it and press Commit again."
                : "Your records changed after this preview. Check the new one and press Commit again.",
          };
          waitingIds.add(updated[i].id);
          waitingFiles += 1;
          setExpandedIds((prev) => ({ ...prev, [updated[i].id]: true }));
        } catch (rereadErr) {
          failedCommits += 1;
          updated[i] = {
            ...updated[i],
            commitError:
              rereadErr instanceof Error ? rereadErr.message : "Commit failed",
          };
          setExpandedIds((prev) => ({ ...prev, [updated[i].id]: true }));
        }
        setBatchItems([...updated]);
      }

      if (succeededFiles > 0) {
        if (onBatchComplete) {
          await onBatchComplete();
        }
        const unreadable = batchItems
          .filter((it) => !it.preview && it.error !== null)
          .map((it) => it.fileName ?? it.file.name);
        const unreadableText =
          unreadable.length > 0 ? ` Could not read: ${unreadable.join(", ")}.` : "";
        if (succeededFiles === alreadyImportedFiles && waitingFiles === 0) {
          setCommitResult(
            (alreadyImportedFiles === 1
              ? "This file was already imported; nothing was added."
              : `${alreadyImportedFiles} files were already imported; nothing was added.`) +
              unreadableText
          );
        } else {
          const alreadyText =
            alreadyImportedFiles > 0
              ? ` ${alreadyImportedFiles} file${alreadyImportedFiles === 1 ? " was" : "s were"} already imported; nothing was added.`
              : "";
          const waitText =
            waitingFiles > 0
              ? ` ${waitingFiles} file${waitingFiles === 1 ? " waits" : "s wait"} for you to check and press Commit again.`
              : "";
          setCommitResult(
            `Committed ${succeededFiles} file${succeededFiles === 1 ? "" : "s"}: ` +
              `${totalInserted} transaction${totalInserted === 1 ? "" : "s"} inserted, ` +
                  `${totalSettled} depository row${totalSettled === 1 ? "" : "s"} settled broker trades, ` +
                  `${totalSkipped} duplicates skipped, ${totalSnapshots} snapshots saved.` +
              alreadyText +
              waitText +
              unreadableText
          );
        }
      }
      if (failedCommits > 0) {
        setBatchItems([...updated]);
        setError(
          `${failedCommits} file${failedCommits === 1 ? "" : "s"} failed to commit — see details below.`
        );
      } else if (waitingFiles > 0) {
        const remaining = updated.filter((it) => waitingIds.has(it.id));
        const remainingFileIds = new Set(remaining.map((it) => fileId(it.file)));
        setBatchItems(remaining);
        setFiles((prev) => prev.filter((f) => remainingFileIds.has(fileId(f))));
        setExpandedIds((prev) =>
          Object.fromEntries(
            Object.entries(prev).filter(([id]) => waitingIds.has(id))
          )
        );
        setAccountErrors({});
        setConfirmLostEdits(false);
      } else {
        setFiles([]);
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
        setBatchItems([]);
        setExpandedIds({});
        setAccountOverrides({});
        setPanBeforeLink({});
        setAccountErrors({});
        setConfirmLostEdits(false);
      }
      setStepText(null);
    } finally {
      setCommitting(false);
    }
  };

  const downloadCsvTemplate = () => {
    const blob = new Blob([importCsvTemplate], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "chavanni_import_template.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const mergedAccounts = (() => {
    const byKey = new Map<string, ImportPreviewResponse["unconfirmed_accounts"][number]>();
    for (const item of batchItems) {
      if (!item.preview) continue;
      for (const acc of item.preview.unconfirmed_accounts) {
        if (!byKey.has(cardKey(acc))) {
          byKey.set(cardKey(acc), acc);
        }
      }
    }
    return Array.from(byKey.values());
  })();

  const committableItems = batchItems.filter(
    (item) => item.preview && !item.preview.already_imported && !item.commitResult
  );
  const totalNew = batchItems.reduce((s, it) => s + (it.preview?.new_count || 0), 0);
  const totalDups = batchItems.reduce((s, it) => s + (it.preview?.duplicate_count || 0), 0);
  const totalConflicts = batchItems.reduce((s, it) => s + (it.preview?.conflict_count || 0), 0);
  const totalSkippedBefore = batchItems.reduce(
    (s, it) => s + (it.preview?.skipped_before_count || 0),
    0
  );
  const lostEditMessages = committableItems.flatMap(
    (it) => it.preview?.reread?.lost_edits.map((edit) => edit.message) ?? []
  );
  const needsLostEditConfirmation = lostEditMessages.length > 0 && !confirmLostEdits;
  const rereadNothingChanges =
    committableItems.length > 0 &&
    committableItems.every((it) => it.preview?.reread?.nothing_changes === true);
  const rereadHasChanges = committableItems.some(
    (it) =>
      !!it.preview?.reread && !it.preview.reread.nothing_changes && !it.preview.reread.unanswered
  );
  const totalSettles = batchItems.reduce((s, it) => s + (it.preview?.settles_count || 0), 0);
  const totalQuestions = batchItems.reduce((s, it) => s + (it.preview?.question_count || 0), 0);
  const totalSnaps = batchItems.reduce((s, it) => s + (it.preview?.snapshot_count || 0), 0);
  const missingPoints = batchMissingPoints(batchItems, panMap, accountOverrides, accountErrors);
  const failedPreviewCount = batchItems.filter((it) => it.error !== null).length;
  const totalCommitCount = committableItems.reduce((sum, item) => {
    if (!item.preview) return sum;
    const conflictCount = item.preview.diff_events.filter(
      (d) =>
        d.status === "conflict" &&
        (item.conflictResolutions[d.row_index ?? 0] || "skip") !== "skip"
    ).length;
    const addedQuestions = (item.preview.depository_groups ?? [])
      .filter((g) => g.needs_answer && item.depositoryAnswers[g.group_key] === "add")
      .reduce((n, g) => n + g.row_indices.length, 0);
    return sum + item.preview.new_count + conflictCount + addedQuestions;
  }, 0);

  const hasOutdatedPreview = batchItems.some(
    (it) =>
      it.preview &&
      !it.preview.already_imported &&
      !it.commitResult &&
      it.previewVersion !== previewStateVersion
  );
  const previewReady =
    committableItems.length > 0 &&
    !previewing &&
    !committing &&
    pendingPreviewsRef.current === 0 &&
    !hasOutdatedPreview;
  const commitBlockedReason = committing
    ? ""
    : previewing || pendingPreviewsRef.current > 0
    ? "Waiting for the preview to finish."
    : hasOutdatedPreview
    ? "The preview is out of date with your choices. Preview again."
    : committableItems.length === 0
    ? batchItems.some((it) => it.preview?.already_imported)
      ? ""
      : batchItems.length === 0
      ? "Preview a file before committing."
      : "No file could be read. Fix the file errors shown below."
    : "";
  const updatePassword = (value: string) => {
    bumpPreviewState();
    setPassword(value);
  };
  const updateSourceKind = (value: string) => {
    bumpPreviewState();
    setSourceKind(value);
  };
  const currentStep = batchItems.length > 0 ? 2 : commitResult ? 3 : 1;
  const panIdFor = (pan: string | undefined) =>
    pans.find((p) => p.pan === pan)?.pan_id ?? "";

  return {
    files,
    setFiles,
    dragActive,
    setDragActive,
    fileInputRef,
    password,
    setPassword: updatePassword,
    sourceKind,
    setSourceKind: updateSourceKind,
    stepText,
    batchItems,
    setBatchItems,
    expandedIds,
    setExpandedIds,
    diffFilter,
    setDiffFilter,
    panMap,
    setPanMap,
    accountErrors,
    customPanAccounts,
    setCustomPanAccounts,
    revealedPanInputs,
    setRevealedPanInputs,
    accountOverrides,
    setAccountOverrides,
    commitResult,
    manualCommits,
    dismissManualCommit,
    dismissAllManualCommits,
    previewFocusTick,
    previewing,
    previewSlow,
    committing,
    previewReady,
    previewStateVersion,
    commitBlockedReason,
    error,
    setError,
    runningJob,
    setRunningJob,
    guideOpen,
    setGuideOpen,
    confirmReverseId,
    setConfirmReverseId,
    undoResult,
    setUndoResult,
    confirmLostEdits,
    setConfirmLostEdits,
    lostEditMessages,
    needsLostEditConfirmation,
    rereadNothingChanges,
    rereadHasChanges,
    repreviewWithPanMap,
    setAnswers,
    choosePan,
    choosePanForAccounts,
    linkAccount,
    addFiles,
    removeFile,
    clearAllFiles,
    handlePreview,
    previewWithMapping,
    previewWithRecipe,
    startReread,
    handleCommit,
    downloadCsvTemplate,
    mergedAccounts,
    committableItems,
    totalNew,
    totalDups,
    totalConflicts,
    totalSkippedBefore,
    totalSettles,
    totalQuestions,
    totalSnaps,
    missingPoints,
    failedPreviewCount,
    totalCommitCount,
    currentStep,
    panIdFor,
  };
}

export type InboxImportState = ReturnType<typeof useInboxImport>;
