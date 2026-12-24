import { CheckCircle2, ChevronDown, ChevronRight, Eye, EyeOff } from "../ui/icons";
import React, { useEffect, useRef, useState } from "react";
import { accountNameWithOwner, maskPan, panOptionLabel } from "../../lib/pan";
import type { InboxImportState } from "../../hooks/useInboxImport";
import { PAN_PATTERN, cardKey, type AccountDto, type PanDto } from "../../lib/inbox";
import { InboxPreviewItem } from "./InboxPreviewItem";
import { sourceKindLabel } from "../../lib/sourceLabels";
import { maskPanText } from "../../lib/pan";
import { Badge, Button, Callout, Card, Checkbox, IconButton, Input, Select } from "../ui";

export const InboxPreview: React.FC<{
  s: InboxImportState;
  pans: PanDto[];
  accounts: AccountDto[];
  privacy: boolean;
}> = ({ s, pans, accounts, privacy }) => {
  const { accountErrors = {}, accountOverrides, batchItems, choosePan, choosePanForAccounts, committableItems, committing, commitBlockedReason = "", confirmLostEdits, customPanAccounts, diffFilter, expandedIds, failedPreviewCount, handleCommit, handleCustomPanChange, hasOutdatedPreview = false, linkAccount, lostEditMessages, mergedAccounts, missingPoints, needsLostEditConfirmation, panIdFor, panMap, previewFocusTick, previewing, previewReady, refreshPanInput, refreshPending, refreshPreview, rereadHasChanges, rereadNothingChanges, repreviewWithPanMap, revealedPanInputs, setAnswers, setConfirmLostEdits, setCustomPanAccounts, setDiffFilter, setExpandedIds, setRevealedPanInputs, totalCommitCount, totalConflicts, totalSkippedBefore, totalDups, totalNew, totalQuestions, totalSettles, totalSnaps } = s;
  const previewNotReady = previewReady === false;
  const previewRunning = refreshPending ?? previewing;
  const previewCurrent = !previewRunning && !hasOutdatedPreview;
  const previewHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const firstMissingRef = useRef<HTMLLIElement | null>(null);
  const panEditedDuringFocusRef = useRef<Record<string, boolean>>({});
  const missingCountRef = useRef(missingPoints.length);
  missingCountRef.current = missingPoints.length;
  const [sharedPan, setSharedPan] = useState("");

  const pendingSharedAccounts = mergedAccounts.filter((acc) => {
    const key = cardKey(acc);
    const panValue = panMap[key] || "";
    const validTypedPan = PAN_PATTERN.test(panValue) ? panValue : "";
    const knownPan =
      validTypedPan ||
      acc.existing_pan ||
      acc.detected_pan ||
      acc.confirmed_pan;
    return (
      acc.pan_required &&
      !acc.owner_conflict &&
      !acc.owner_choice_required &&
      !acc.linked_account_without_pan &&
      !customPanAccounts[key] &&
      !knownPan
    );
  });
  const pendingSharedKeys = new Set(pendingSharedAccounts.map(cardKey));
  const pendingSourceIds = new Set(
    batchItems
      .filter((it) =>
        (it.preview?.unconfirmed_accounts ?? []).some((a) =>
          pendingSharedKeys.has(cardKey(a))
        )
      )
      .map((it) => it.id)
  );
  const shareOnePan =
    pans.length === 0 &&
    pendingSharedAccounts.length > 1 &&
    pendingSourceIds.size === 1;
  const sharedKeys = shareOnePan ? pendingSharedKeys : new Set<string>();
  const applySharedPan = () => {
    const clean = sharedPan.trim().toUpperCase();
    if (!PAN_PATTERN.test(clean) || sharedKeys.size === 0) return;
    const nextMap = choosePanForAccounts([...sharedKeys], clean);
    setSharedPan("");
    void repreviewWithPanMap(nextMap);
  };
  useEffect(() => {
    if (!previewFocusTick) return;
    if (missingCountRef.current > 0 && firstMissingRef.current) {
      firstMissingRef.current.focus();
    } else {
      previewHeadingRef.current?.focus();
    }
  }, [previewFocusTick]);
  return (
            <Card className="p-4 sm:p-5 space-y-4 border-rule-strong">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-rule">
                <div>
                  <h2
                    id="inbox-preview-heading"
                    ref={previewHeadingRef}
                    tabIndex={-1}
                    className="text-lg font-semibold"
                  >
                    {batchItems.length === 1
                      ? `Diff preview: ${maskPanText(batchItems[0].fileName ?? batchItems[0].file.name)}`
                      : `Batch diff preview: ${batchItems.length} files`}
                  </h2>
                  <p className="text-sm text-ink-muted">
                    <span className="text-gain font-semibold">+{totalNew} new</span>,{" "}
                    {totalSettles > 0 && (
                      <>
                        <span className="text-accent font-semibold">
                          ≈ {totalSettles} settle broker trades
                        </span>
                        ,{" "}
                      </>
                    )}
                    {totalQuestions > 0 && (
                      <>
                        <span className="text-warning font-semibold">
                          ? {totalQuestions} need an answer
                        </span>
                        ,{" "}
                      </>
                    )}
                    <span>= {totalDups} duplicate</span>,{" "}
                    <span className={totalConflicts > 0 ? "text-warning font-semibold" : ""}>
                      ! {totalConflicts} conflict
                    </span>
                    {totalConflicts > 0 ? " (skip preselected)" : ""}
                    {totalSkippedBefore > 0 ? (
                      <>
                        , <span className="font-semibold">↺ {totalSkippedBefore} skipped before</span>
                      </>
                    ) : null}
                    , {totalSnaps} closing snapshots
                    {rereadNothingChanges
                      ? " · Nothing changes"
                      : rereadHasChanges
                      ? " · holdings change"
                      : ""}
                    {failedPreviewCount > 0 ? ` · ${failedPreviewCount} failed to parse` : ""}
                  </p>
                </div>

                <div className="flex flex-wrap items-start justify-end gap-3">
                  {missingPoints.length > 0 && (
                    <div role="alert" className="max-w-90">
                      <Callout tone="warning" title="Before you can commit:">
                      <ul className="list-disc pl-4 space-y-0.5 text-sm">
                        {missingPoints.map((point, idx) => (
                          <li
                            key={idx}
                            ref={idx === 0 ? firstMissingRef : undefined}
                            tabIndex={idx === 0 ? -1 : undefined}
                          >
                            {point}
                          </li>
                        ))}
                      </ul>
                      </Callout>
                    </div>
                  )}
                  {lostEditMessages.length > 0 && previewCurrent && (
                    <div className="max-w-64 p-2 rounded-box border border-warning bg-warning-soft">
                      <Checkbox
                        checked={confirmLostEdits}
                        disabled={committing || previewRunning}
                        onCheckedChange={setConfirmLostEdits}
                        aria-label="Confirm that the listed hand edits or deletions will be lost"
                        label={
                          <>
                            I understand {lostEditMessages.length} change
                            {lostEditMessages.length === 1 ? "" : "s"} I made by hand will be lost
                          </>
                        }
                      />
                    </div>
                  )}
                  {commitBlockedReason && (
                    <span
                      role="status"
                      className="max-w-64 text-sm text-ink-muted self-center"
                    >
                      {commitBlockedReason}
                    </span>
                  )}
                  {(hasOutdatedPreview || failedPreviewCount > 0) &&
                    !previewRunning &&
                    !committing &&
                    refreshPreview && (
                      <Button onClick={() => void refreshPreview()}>Preview again</Button>
                    )}
                  <Button
                    variant="primary"
                    title={commitBlockedReason || undefined}
                    disabled={
                      committableItems.length === 0 ||
                      committing ||
                      previewRunning ||
                      previewNotReady ||
                      hasOutdatedPreview ||
                      missingPoints.length > 0 ||
                      needsLostEditConfirmation
                    }
                    onClick={handleCommit}
                  >
                    {committing
                      ? "Committing…"
                      : previewRunning
                      ? "Waiting for preview…"
                      : committableItems.length === 0
                      ? batchItems.some((it) => it.preview?.already_imported)
                        ? "Already imported"
                        : "Nothing to commit yet"
                      : missingPoints.length > 0
                      ? `Fix ${missingPoints.length} missing point${missingPoints.length === 1 ? "" : "s"} first`
                      : hasOutdatedPreview
                      ? "Preview again to commit"
                      : needsLostEditConfirmation
                      ? `Confirm ${lostEditMessages.length} lost change${lostEditMessages.length === 1 ? "" : "s"} first`
                      : rereadNothingChanges
                      ? "Commit re-read (nothing changes)"
                      : rereadHasChanges && totalCommitCount === 0
                      ? "Commit changes"
                      : committableItems.length > 1
                      ? `Commit ${committableItems.length} files (${totalCommitCount} txns)`
                      : `Commit ${totalCommitCount} transaction${totalCommitCount === 1 ? "" : "s"}`}
                  </Button>
                </div>
              </div>

              {mergedAccounts.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-base font-semibold">
                    {mergedAccounts.some((acc) => {
                      const key = cardKey(acc);
                      const rawPan = panMap[key] || "";
                      const known =
                        (PAN_PATTERN.test(rawPan) ? rawPan : "") ||
                        acc.existing_pan ||
                        acc.detected_pan ||
                        acc.confirmed_pan;
                      return (
                        (acc.pan_required && !known) ||
                        acc.linked_account_without_pan ||
                        acc.owner_choice_required ||
                        acc.owner_conflict ||
                        !known ||
                        pans.length > 0 ||
                        !!customPanAccounts[key]
                      );
                    })
                      ? "Whose account is this?"
                      : "Accounts in this file"}
                  </h3>
                  {shareOnePan && (
                    <div className="p-3 rounded-box border border-rule-strong bg-surface space-y-2">
                      <div className="text-sm font-semibold">
                        One PAN for {pendingSharedAccounts.length} accounts in this file
                      </div>
                      <div className="text-xs text-ink-muted">
                        Enter it once and apply it to every account that still needs a PAN; you can change one account later.
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          size="sm"
                          mono
                          aria-label="PAN for all accounts in this file"
                          autoComplete="off"
                          disabled={committing}
                          value={sharedPan}
                          onChange={(e) => setSharedPan(e.target.value.toUpperCase())}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              applySharedPan();
                            }
                          }}
                          type={privacy ? "password" : "text"}
                          placeholder="ABCDE1234F"
                          className="w-32"
                        />
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={
                            !PAN_PATTERN.test(sharedPan.trim().toUpperCase()) ||
                            previewing ||
                            committing
                          }
                          onClick={applySharedPan}
                        >
                          Use for all
                        </Button>
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {mergedAccounts.map((acc) => {
                      const key = cardKey(acc);
                      const panValue = panMap[key] || "";
                      const panValid = PAN_PATTERN.test(panValue);
                      const knownPan =
                        (panValid ? panValue : "") ||
                        acc.existing_pan ||
                        acc.detected_pan ||
                        acc.confirmed_pan;
                      const needsPanAnswer =
                        (acc.pan_required && !knownPan) ||
                        acc.linked_account_without_pan ||
                        acc.owner_choice_required ||
                        acc.owner_conflict;
                      const sharedPending = sharedKeys.has(key) && !customPanAccounts[key];
                      const isCustom =
                        !!customPanAccounts[key] ||
                        pans.length === 0 ||
                        (!!panValue && !pans.some((p) => p.pan === panValue));
                      const showPanControl =
                        (needsPanAnswer ||
                          !knownPan ||
                          pans.length > 0 ||
                          !!customPanAccounts[key]) &&
                        !sharedPending;
                      const basePan =
                        acc.existing_pan || acc.detected_pan || acc.confirmed_pan;
                      const panChosen = panValid && panValue !== basePan;
                      return (
                        <div
                          key={key}
                          className="p-3 rounded-box border border-rule bg-surface space-y-2"
                        >
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                            <div className="min-w-0">
                              <div className="text-base font-semibold break-words">
                                {accountNameWithOwner(
                                  `${acc.institution} · ${acc.external_id}`,
                                  (panValid ? panValue : "") ||
                                    (acc.owner_choice_required ? "" : acc.existing_pan) ||
                                    acc.detected_pan ||
                                    acc.confirmed_pan
                                )}
                              </div>
                              <div className="text-xs text-ink-muted">
                                {acc.is_secondary_joint_copy
                                  ? "Secondary joint copy (skipped)"
                                  : acc.owner_choice_required
                                  ? "Choose whose file this is"
                                  : sharedPending
                                  ? "Use the shared PAN above"
                                  : needsPanAnswer
                                  ? "Confirm PAN before commit"
                                  : panChosen
                                  ? "PAN chosen before commit"
                                  : acc.existing_pan
                                  ? "Matched existing PAN"
                                  : acc.detected_pan
                                  ? "PAN detected in file"
                                  : "PAN confirmed"}
                              </div>
                              {batchItems.length > 1 && (
                                <div className="text-xs text-ink-muted break-all">
                                  File:{" "}
                                  {Array.from(
                                    new Set(
                                      batchItems
                                        .filter((it) =>
                                          (it.preview?.unconfirmed_accounts ?? []).some(
                                            (a) => cardKey(a) === cardKey(acc)
                                          )
                                        )
                                        .map((it) => maskPanText(it.fileName ?? it.file.name))
                                    )
                                  ).join(", ")}
                                </div>
                              )}
                            </div>
                            {!showPanControl ? (
                              <Button
                                variant="link"
                                size="sm"
                                disabled={previewing || committing}
                                onClick={() =>
                                  setCustomPanAccounts((p) => ({
                                    ...p,
                                    [key]: true,
                                  }))
                                }
                                aria-label={`Change PAN for ${acc.institution} ${acc.external_id}`}
                              >
                                Change
                              </Button>
                            ) : !isCustom ? (
                              <Select
                                label={`PAN for ${acc.institution} ${acc.external_id}`}
                                size="sm"
                                disabled={previewing || committing}
                                value={panIdFor(panMap[key] || "")}
                                onValueChange={(value) => {
                                  if (value === "__custom__") {
                                    setCustomPanAccounts((p) => ({
                                      ...p,
                                      [key]: true,
                                    }));
                                    if ((panMap[key] || "").trim() !== "") {
                                      void repreviewWithPanMap(choosePan(key, ""));
                                    }
                                  } else {
                                    const chosen = pans.find(
                                      (p) => p.pan_id === value
                                    );
                                    void repreviewWithPanMap(
                                      choosePan(key, chosen?.pan ?? "")
                                    );
                                  }
                                }}
                                mono
                                className="max-w-40"
                                options={[
                                  { value: "", label: "Select PAN…" },
                                  ...pans.map((p) => ({ value: p.pan_id, label: panOptionLabel(p) })),
                                  { value: "__custom__", label: "Other PAN…" },
                                ]}
                              />
                            ) : (
                              <div className="flex items-center gap-1">
                                <div className="w-28 shrink-0">
                                <Input
                                  size="sm"
                                  mono
                                  type={
                                    !privacy && revealedPanInputs[key]
                                      ? "text"
                                      : "password"
                                  }
                                  aria-label={`PAN for ${acc.institution} ${acc.external_id}`}
                                  autoComplete="off"
                                  disabled={committing}
                                  value={panMap[key] || ""}
                                  onFocus={() => {
                                    panEditedDuringFocusRef.current[key] = false;
                                  }}
                                  onChange={(e) => {
                                    panEditedDuringFocusRef.current[key] = true;
                                    const value = e.target.value.toUpperCase();
                                    if (handleCustomPanChange) {
                                      handleCustomPanChange(key, value);
                                    } else {
                                      choosePan(key, value);
                                    }
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      void refreshPanInput?.(key, true);
                                    }
                                  }}
                                  onBlur={() => {
                                    const untouched = panEditedDuringFocusRef.current[key] === false;
                                    delete panEditedDuringFocusRef.current[key];
                                    if (!untouched) {
                                      if (refreshPanInput) {
                                        void refreshPanInput(key);
                                      } else {
                                        void repreviewWithPanMap(panMap);
                                      }
                                    }
                                  }}
                                  placeholder="ABCDE1234F"
                                />
                                </div>
                                {(privacy || !revealedPanInputs[key]) &&
                                  (panMap[key] || "").length >= 4 && (
                                    <span
                                      className="font-mono-code text-xs text-ink-muted"
                                      aria-label="PAN hidden"
                                    >
                                      {maskPan(panMap[key])}
                                    </span>
                                  )}
                                {!privacy && (
                                  <IconButton
                                    size="sm"
                                    onClick={() =>
                                      setRevealedPanInputs((r) => ({
                                        ...r,
                                        [key]: !r[key],
                                      }))
                                    }
                                    label={revealedPanInputs[key] ? "Hide PAN" : "Reveal PAN"}
                                    aria-pressed={!!revealedPanInputs[key]}
                                  >
                                    {revealedPanInputs[key] ? (
                                      <EyeOff aria-hidden />
                                    ) : (
                                      <Eye aria-hidden />
                                    )}
                                  </IconButton>
                                )}
                                {pans.length > 0 && (
                                  <Button
                                    variant="link"
                                    size="sm"
                                    disabled={previewing || committing}
                                    onClick={() =>
                                      setCustomPanAccounts((p) => ({
                                        ...p,
                                        [key]: false,
                                      }))
                                    }
                                  >
                                    List
                                  </Button>
                                )}
                              </div>
                            )}
                          </div>

                          {accountErrors[key] && (
                            <Callout tone="error">{accountErrors[key]}</Callout>
                          )}

                          {!acc.is_secondary_joint_copy && accounts.length > 0 && (
                            <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                              <span>Link to existing account</span>
                              <Select
                                label="Link to existing account"
                                size="sm"
                                value={String(accountOverrides[key] ?? "")}
                                disabled={previewing || committing}
                                onValueChange={(value) =>
                                  linkAccount(
                                    key,
                                    accounts.find((a) => a.id === Number(value)) ?? null
                                  )
                                }
                                className="max-w-52"
                                options={[
                                  { value: "", label: "Auto (create or match)" },
                                  ...accounts.map((a) => ({
                                    value: String(a.id),
                                    label: `${a.institution} · ${a.external_id} (${a.owner_pan ? maskPan(a.owner_pan) : "No PAN"})`,
                                  })),
                                ]}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-3">
                {batchItems.map((item) => {
                  const isOpen = !!expandedIds[item.id];
                  const prev = item.preview;
                  return (
                    <div
                      key={item.id}
                      className="border border-rule rounded-box bg-surface overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedIds((p) => ({ ...p, [item.id]: !p[item.id] }))
                        }
                        className="w-full px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-surface-hover"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {isOpen ? (
                            <ChevronDown className="w-4 h-4 shrink-0 text-ink-muted" />
                          ) : (
                            <ChevronRight className="w-4 h-4 shrink-0 text-ink-muted" />
                          )}
                          <span className="font-semibold text-base truncate">
                            {maskPanText(item.fileName ?? item.file.name)}
                          </span>
                          {prev && (
                            <span className="text-xs text-ink-muted">
                              {sourceKindLabel(prev.source_kind)} · +{prev.new_count} new
                              {prev.settles_count > 0 ? `, ≈ ${prev.settles_count} settle trades` : ""}
                              {prev.question_count > 0 ? `, ? ${prev.question_count} to answer` : ""}
                              {(prev.skipped_before_count ?? 0) > 0
                                ? `, ↺ ${prev.skipped_before_count} skipped before`
                                : ""}, ={" "}
                              {prev.duplicate_count} dup, ! {prev.conflict_count} conflict
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-xs shrink-0">
                          {item.error && (
                            <Badge tone="error">Parse error</Badge>
                          )}
                          {item.answerNotice && (
                            <Badge tone="warning" title={item.answerNotice}>
                              Answer reset
                            </Badge>
                          )}
                          {item.commitError && (
                            <Badge tone="error">Commit error</Badge>
                          )}
                          {item.commitResult && (
                            <Badge tone="gain">
                              <CheckCircle2 />
                              Committed +{item.commitResult.inserted_events}
                              {(item.commitResult.settled_events ?? 0) +
                                (item.commitResult.settled_stored_rows ?? 0) >
                              0
                                ? ` · settled ${(item.commitResult.settled_events ?? 0) + (item.commitResult.settled_stored_rows ?? 0)}`
                                : ""}
                            </Badge>
                          )}
                          {prev?.already_imported && (
                            <Badge variant="outline">Already imported</Badge>
                          )}
                        </div>
                      </button>


                      {isOpen && (
                        <InboxPreviewItem
                          item={item}
                          privacy={privacy}
                          setAnswers={setAnswers}
                          setDiffFilter={setDiffFilter}
                          diffFilter={diffFilter}
                          previewWithMapping={s.previewWithMapping}
                          previewWithRecipe={s.previewWithRecipe}
                          previewBusy={previewing || committing}
                          commitBusy={committing}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </Card>
  );
};
