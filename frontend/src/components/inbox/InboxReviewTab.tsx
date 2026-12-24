import {
  AlertTriangle,
  Bot,
  Check,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  Undo2,
  X,
} from "../ui/icons";
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { components } from "../../api/schema";
import { ApiError, apiJson } from "../../lib/api";
import { formatIst } from "../../lib/istDate";
import { isBalanceAsset } from "../../lib/manualAccounts";
import { maskPan, maskPanText } from "../../lib/pan";
import { maskInrText } from "../../lib/privacy";
import { sourceKindLabel } from "../../lib/sourceLabels";
import { Money } from "../money/Money";
import { PanText } from "../common/PanText";
import { ResultMessage } from "../common/ResultMessage";
import { Badge, Button, Card, Checkbox, Input, NativeSelect } from "../ui";
import type { Tone } from "../ui";

type PanDto = components["schemas"]["PanDto"];
type ReviewItemSummaryDto = components["schemas"]["ReviewItemSummaryDto"];
type ReviewItemListResponse = components["schemas"]["ReviewItemListResponse"];
type ReviewItemDetailDto = components["schemas"]["ReviewItemDetailDto"];
type ReviewPreviewResponse = components["schemas"]["ReviewPreviewResponse"];
type ReviewChangeSetOpEffectDto = components["schemas"]["ReviewChangeSetOpEffectDto"];

function opStatusBadge(status: string, excluded = false): { label: string; tone: Tone } {
  if (status === "stale" && excluded) {
    return {
      label: "Skipped (changed)",
      tone: "neutral",
    };
  }
  if (status === "ready") {
    return {
      label: "Ready",
      tone: "gain",
    };
  }
  if (status === "stale") {
    return {
      label: "Changed since proposed",
      tone: "warning",
    };
  }
  if (status === "blocked") {
    return {
      label: "Blocked",
      tone: "loss",
    };
  }
  return {
    label: "Skipped",
    tone: "neutral",
  };
}

function stateTone(state: string): Tone {
  if (state === "pending") return "accent";
  if (state === "applied") return "gain";
  if (state === "rejected" || state === "failed") return "loss";
  return "neutral";
}

function isPreviewStaleError(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 409) return false;
  const body = err.body as { code?: unknown } | undefined;
  return body?.code === "preview_stale" || /preview.*out of date/i.test(err.message);
}

function isPasswordRequiredError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  return (err.body as { code?: unknown } | undefined)?.code === "password_required";
}

const AMOUNT_FIELDS = new Set([
  "price",
  "amount",
  "fees",
  "employee_amount",
  "employer_amount",
  "voluntary_amount",
  "taxable_corpus",
]);
/** A stored value of a proposed edit or deletion, exact, or masked in privacy mode. */
function rowValue(
  op: ReviewChangeSetOpEffectDto,
  field: string,
  value: unknown,
  privacy: boolean
): string {
  if (value === null || value === undefined || value === "") return "—";
  // The units of a balance asset can be rupees too.
  const isAmount =
    AMOUNT_FIELDS.has(field) || (field === "quantity" && isBalanceAsset(op.instrument_kind ?? ""));
  return privacy && isAmount ? "₹ •••••" : String(value);
}

/** A connected app wrote this, so any number in it can be an amount. */
function reasonText(reason: string, privacy: boolean): string {
  return privacy ? reason.replace(/\d[\d,.]*/g, "•••") : reason;
}

/** A title, label or quote a connected app may have written. A split keeps its ratio and date. */
function appText(
  text: string | null | undefined,
  changeSetKind: string | null | undefined,
  privacy: boolean
): string {
  const safe = maskPanText(text);
  if (changeSetKind === "transaction") return reasonText(safe, privacy);
  return privacy ? maskInrText(safe) : safe;
}

export const InboxReviewTab: React.FC<{
  pans: PanDto[];
  privacy: boolean;
  reviewQueueVersion?: string;
  onMutated?: () => Promise<void> | void;
  onQueueStatus?: (pendingCount: number, version: string) => void;
}> = ({ pans, privacy, reviewQueueVersion = "", onMutated, onQueueStatus }) => {
  const [items, setItems] = useState<ReviewItemSummaryDto[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<ReviewItemDetailDto | null>(null);
  const [preview, setPreview] = useState<ReviewPreviewResponse | null>(null);
  const [ownerChoices, setOwnerChoices] = useState<Record<string, unknown>>({});
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [staleMessage, setStaleMessage] = useState<string | null>(null);
  const [done, setDone] = useState<{ verb: string; item: ReviewItemDetailDto } | null>(null);
  const [pdfPassword, setPdfPassword] = useState("");
  const [passwordRequired, setPasswordRequired] = useState(false);
  const detailReqSeqRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const showDetailWhenLoaded = useRef(false);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await apiJson<ReviewItemListResponse>("/api/review-items?state=all");
      setItems(res.items);
      onQueueStatus?.(res.pending_count, res.review_queue_version);
      setSelectedId((prev) => {
        if (prev !== null && res.items.some((it) => it.id === prev)) return prev;
        const firstPending = res.items.find((it) => it.state === "pending");
        return firstPending ? firstPending.id : res.items[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load review queue.");
    } finally {
      setLoadingList(false);
    }
  }, [onQueueStatus]);

  useEffect(() => {
    void loadList();
  }, [loadList, reviewQueueVersion]);

  const loadDetailAndPreview = useCallback(
    async (itemId: number, choicesOverride?: Record<string, unknown>) => {
      const reqId = ++detailReqSeqRef.current;
      setLoadingDetail(true);
      setError(null);
      setStaleMessage(null);
      setPasswordRequired(false);
      setPdfPassword("");
      try {
        const d = await apiJson<ReviewItemDetailDto>(`/api/review-items/${itemId}`);
        if (detailReqSeqRef.current !== reqId) return;
        setDetail(d);
        const choices = choicesOverride ?? (d.owner_choices as Record<string, unknown>) ?? {};
        setOwnerChoices(choices);
        if (d.state === "pending") {
          const p = await apiJson<ReviewPreviewResponse>(`/api/review-items/${itemId}/preview`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ owner_choices: choices }),
          });
          if (detailReqSeqRef.current !== reqId) return;
          setPreview(p);
          setOwnerChoices((p.owner_choices as Record<string, unknown>) ?? choices);
        } else {
          setPreview(null);
        }
      } catch (err) {
        if (detailReqSeqRef.current !== reqId) return;
        const msg = err instanceof Error ? err.message : "Failed to load item preview.";
        setDone(null);
        if (isPasswordRequiredError(err)) {
          setPasswordRequired(true);
          setPreview(null);
        }
        setError(msg);
      } finally {
        if (detailReqSeqRef.current === reqId) {
          setLoadingDetail(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (selectedId !== null) {
      void loadDetailAndPreview(selectedId);
    } else {
      setDetail(null);
      setPreview(null);
    }
  }, [selectedId, loadDetailAndPreview]);

  // On a phone the detail is below the whole list, so go to it after a tap on an item.
  const showDetail = () => {
    const pane = detailRef.current;
    if (!pane || !listRef.current || pane.offsetTop <= listRef.current.offsetTop) return;
    pane.scrollIntoView({ block: "start" });
    pane.focus({ preventScroll: true });
  };

  const selectItem = (id: number) => {
    if (selectedId === id && detail?.id === id) {
      showDetail();
      return;
    }
    showDetailWhenLoaded.current = true;
    setSelectedId(id);
  };

  useEffect(() => {
    if (!showDetailWhenLoaded.current || detail?.id !== selectedId) return;
    showDetailWhenLoaded.current = false;
    showDetail();
  }, [detail, selectedId]);

  // The pressed button is gone once the item changes state; keep the keyboard where it was.
  useEffect(() => {
    if (done && document.activeElement === document.body) {
      detailRef.current?.focus({ preventScroll: true });
    }
  }, [done]);

  const refreshPreview = async (
    nextChoices?: Record<string, unknown>,
    passwordOverride?: string
  ) => {
    if (!detail) return;
    const reqId = ++detailReqSeqRef.current;
    const choices = nextChoices ?? ownerChoices;
    const effPassword = passwordOverride !== undefined ? passwordOverride : pdfPassword;
    setBusyAction("preview");
    setError(null);
    setStaleMessage(null);
    try {
      const p = await apiJson<ReviewPreviewResponse>(`/api/review-items/${detail.id}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_choices: choices,
          ...(effPassword ? { password: effPassword } : {}),
        }),
      });
      if (detailReqSeqRef.current !== reqId) return;
      setPasswordRequired(false);
      setPreview(p);
      setOwnerChoices((p.owner_choices as Record<string, unknown>) ?? choices);
    } catch (err) {
      if (detailReqSeqRef.current !== reqId) return;
      const msg = err instanceof Error ? err.message : "Failed to refresh preview.";
      setDone(null);
      if (isPasswordRequiredError(err)) {
        setPasswordRequired(true);
      }
      setError(msg);
    } finally {
      if (detailReqSeqRef.current === reqId) {
        setBusyAction(null);
        setLoadingDetail(false);
      }
    }
  };

  const handleApprove = async () => {
    if (!detail || !preview) return;
    setBusyAction("approve");
    setError(null);
    setStaleMessage(null);
    setDone(null);
    try {
      const updated = await apiJson<ReviewItemDetailDto>(`/api/review-items/${detail.id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preview_revision: preview.preview_revision,
          owner_choices: ownerChoices,
          ...(pdfPassword ? { password: pdfPassword } : {}),
        }),
      });
      setDetail(updated);
      setPreview(null);
      setPdfPassword("");
      setPasswordRequired(false);
      setDone({ verb: "Approved", item: updated });
      await loadList();
      await onMutated?.();
    } catch (err) {
      if (isPreviewStaleError(err)) {
        setStaleMessage(
          err instanceof Error
            ? err.message
            : "This preview is out of date. Refresh preview to review the latest impact."
        );
      } else {
        setError(err instanceof Error ? err.message : "Failed to approve item.");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleReject = async () => {
    if (!detail) return;
    setBusyAction("reject");
    setError(null);
    setDone(null);
    try {
      const updated = await apiJson<ReviewItemDetailDto>(`/api/review-items/${detail.id}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      setDetail(updated);
      setPreview(null);
      setDone({ verb: "Rejected", item: updated });
      await loadList();
      await onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reject item.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleReopen = async () => {
    if (!detail) return;
    setBusyAction("reopen");
    setError(null);
    setDone(null);
    try {
      const updated = await apiJson<ReviewItemDetailDto>(`/api/review-items/${detail.id}/reopen`, {
        method: "POST",
      });
      setDetail(updated);
      setDone({ verb: "Reopened", item: updated });
      await loadList();
      await loadDetailAndPreview(updated.id);
      await onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reopen item.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleUndo = async () => {
    if (!detail) return;
    setBusyAction("undo");
    setError(null);
    setDone(null);
    try {
      const updated = await apiJson<ReviewItemDetailDto>(`/api/review-items/${detail.id}/undo`, {
        method: "POST",
      });
      setDetail(updated);
      setDone({ verb: "Undid", item: updated });
      await loadList();
      await onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to undo item.");
    } finally {
      setBusyAction(null);
    }
  };

  const pendingItems = items.filter((it) => it.state === "pending");
  const resolvedItems = items.filter((it) => it.state !== "pending");

  const stmtPrev = preview?.statement_preview ?? null;
  const csPrev = preview?.change_set_preview ?? null;
  const csOps: ReviewChangeSetOpEffectDto[] = csPrev?.operations ?? [];
  const isTxnChangeSet =
    detail?.change_set_kind === "transaction" ||
    csOps.some((o) => o.op === "transaction_edit" || o.op === "transaction_delete");
  const editOps = csOps.filter((o) => o.op === "transaction_edit");
  const deleteOps = csOps.filter((o) => o.op === "transaction_delete");

  const excludedIndices: number[] = Array.isArray(ownerChoices.excluded_indices)
    ? (ownerChoices.excluded_indices as number[])
    : [];
  const excludedSet = new Set(excludedIndices);
  const selectedStaleCount = csOps.filter(
    (o) => o.status === "stale" && !excludedSet.has(o.index)
  ).length;

  const toggleOpIndex = (op: ReviewChangeSetOpEffectDto) => {
    if (!detail || detail.state !== "pending") return;
    const nextSet = new Set(excludedSet);
    const shouldExclude = !nextSet.has(op.index);
    const indicesToToggle = [op.index];
    if (op.linked_group_id) {
      for (const peer of csOps) {
        if (peer.linked_group_id === op.linked_group_id && peer.index !== op.index) {
          indicesToToggle.push(peer.index);
        }
      }
    }
    for (const idx of indicesToToggle) {
      if (shouldExclude) {
        nextSet.add(idx);
      } else {
        nextSet.delete(idx);
      }
    }
    const nextChoices: Record<string, unknown> = {
      ...ownerChoices,
      excluded_indices: Array.from(nextSet).sort((a, b) => a - b),
      confirm_shortfall: false,
      confirmed_shortfalls_signature: "",
    };
    setOwnerChoices(nextChoices);
    void refreshPreview(nextChoices);
  };

  const untickAllStaleRows = () => {
    if (!detail || detail.state !== "pending") return;
    const nextSet = new Set(excludedSet);
    for (const op of csOps) {
      if (op.status === "stale") {
        nextSet.add(op.index);
        if (op.linked_group_id) {
          for (const peer of csOps) {
            if (peer.linked_group_id === op.linked_group_id) {
              nextSet.add(peer.index);
            }
          }
        }
      }
    }
    const nextChoices: Record<string, unknown> = {
      ...ownerChoices,
      excluded_indices: Array.from(nextSet).sort((a, b) => a - b),
      confirm_shortfall: false,
      confirmed_shortfalls_signature: "",
    };
    setOwnerChoices(nextChoices);
    void refreshPreview(nextChoices);
  };

  const panConfirmations =
    (ownerChoices.pan_confirmations as Record<string, string> | undefined) ?? {};
  const depositoryAnswers =
    (ownerChoices.depository_answers as Record<string, string> | undefined) ?? {};
  const conflictResolutions =
    (ownerChoices.conflict_resolutions as Record<string, string> | undefined) ?? {};
  const missingPan = Boolean(
    (stmtPrev?.unconfirmed_accounts ?? []).some(
      (u) => !u.is_secondary_joint_copy && u.pan_required && !panConfirmations[u.account_key]
    )
  );
  const missingDepository = Boolean(
    (stmtPrev?.depository_groups ?? []).some(
      (g) => g.needs_answer && !depositoryAnswers[g.group_key]
    )
  );
  const canApprove =
    detail?.state === "pending" &&
    preview !== null &&
    !loadingDetail &&
    !staleMessage &&
    busyAction === null &&
    (detail.kind === "statement" ? !missingPan && !missingDepository : Boolean(csPrev?.can_apply));

  return (
    <div className="space-y-4">
      {error && (
        <ResultMessage tone="error" onDismiss={() => setError(null)}>
          {error}
        </ResultMessage>
      )}
      {done && (
        <ResultMessage tone="success" onDismiss={() => setDone(null)}>
          {done.verb} &quot;{appText(done.item.title, done.item.change_set_kind, privacy)}&quot;.
        </ResultMessage>
      )}

      {loadingList && items.length === 0 ? (
        <Card className="p-6 text-base text-ink-muted">
          Loading review queue…
        </Card>
      ) : items.length === 0 ? (
        <Card className="p-6 text-center space-y-2">
          <p className="text-md font-semibold">Nothing waiting for review</p>
          <p className="text-sm text-ink-muted max-w-lg mx-auto">
            Statements, corporate action proposals, and bulk transaction edits or deletions
            submitted by connected AI assistants appear here so you can inspect the exact impact
            before anything touches your ledger.
          </p>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Queue list */}
          <div ref={listRef} className="lg:col-span-4 space-y-4">
            <Card as="section" aria-label="Pending review items" className="p-3 space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
                Pending ({pendingItems.length})
              </h2>
              {pendingItems.length === 0 ? (
                <p className="text-sm text-ink-muted py-2">
                  All caught up — no pending items.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {pendingItems.map((it) => (
                    <li key={it.id}>
                      <button
                        type="button"
                        onClick={() => selectItem(it.id)}
                        className={`w-full text-left p-2.5 rounded-box border motion-colors ${
                          selectedId === it.id
                            ? "border-accent bg-accent-soft"
                            : "border-rule hover:border-rule-strong"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-base font-semibold break-words">
                            {appText(it.title, it.change_set_kind, privacy)}
                          </span>
                          <Badge
                            className="shrink-0"
                            tone={it.needs_details || it.inferred_from_prices ? "warning" : stateTone(it.state)}
                          >
                            {it.needs_details
                              ? "Needs details"
                              : it.inferred_from_prices
                                ? "Inferred from prices"
                                : it.kind === "statement"
                                  ? "Statement"
                                  : it.change_set_kind === "transaction"
                                    ? "Transactions"
                                    : "Change set"}
                          </Badge>
                        </div>
                        <div className="mt-1 text-xs text-ink-muted flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span>{it.producer_label}</span>
                          <span>·</span>
                          <span>{it.summary}</span>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {resolvedItems.length > 0 && (
              <Card as="section" aria-label="Resolved review items" className="p-3 space-y-2">
                <h2 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
                  Resolved ({resolvedItems.length})
                </h2>
                <ul className="space-y-1.5">
                  {resolvedItems.map((it) => (
                    <li key={it.id}>
                      <button
                        type="button"
                        onClick={() => selectItem(it.id)}
                        className={`w-full text-left p-2.5 rounded-box border motion-colors ${
                          selectedId === it.id
                            ? "border-accent bg-accent-soft"
                            : "border-rule hover:border-rule-strong"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-base font-medium break-words">
                            {appText(it.title, it.change_set_kind, privacy)}
                          </span>
                          <Badge tone={stateTone(it.state)} className="shrink-0 capitalize">
                            {it.state}
                          </Badge>
                        </div>
                        <div className="mt-1 text-xs text-ink-muted">
                          {it.producer_label} · {formatIst(it.resolved_at || it.updated_at)}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </div>

          {/* Detail & Preview pane */}
          <div ref={detailRef} tabIndex={-1} className="cv-scroll-below-top-bar lg:col-span-8">
            {!detail ? (
              <Card className="p-6 text-base text-ink-muted">
                Select an item to review its preview.
              </Card>
            ) : (
              <Card className="p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule pb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-semibold break-words">
                        {appText(detail.title, detail.change_set_kind, privacy)}
                      </h2>
                      <Badge tone={stateTone(detail.state)} className="shrink-0 capitalize">
                        {detail.state}
                      </Badge>
                      {detail.transcribed_by_agent && (
                        <Badge tone="warning">
                          <Bot aria-hidden="true" />
                          Transcribed by an agent
                        </Badge>
                      )}
                      {detail.needs_details && (
                        <Badge tone="warning">
                          Needs details
                        </Badge>
                      )}
                      {detail.inferred_from_prices && (
                        <Badge tone="warning">
                          Inferred from prices
                        </Badge>
                      )}
                    </div>
                    <p className="text-sm text-ink-muted">
                      Submitted by <strong className="text-ink">{detail.producer_label}</strong>{" "}
                      on {formatIst(detail.created_at)}
                      {detail.source_count > 1 && ` · ${detail.source_count} submissions merged`}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {detail.state === "pending" && (
                      <>
                        <Button
                          size="sm"
                          icon={<RefreshCw />}
                          disabled={busyAction !== null}
                          onClick={() => void refreshPreview()}
                        >
                          Refresh preview
                        </Button>
                        <Button
                          variant="danger-quiet"
                          icon={<X />}
                          disabled={busyAction !== null}
                          onClick={() => void handleReject()}
                        >

                            {busyAction === "reject"
                              ? "Dismissing…"
                              : detail.needs_details
                                ? "Dismiss"
                                : detail.inferred_from_prices && (detail.options?.length ?? 0) > 1
                                  ? "Neither / Dismiss"
                                  : "Reject"}
                          
</Button>
                        {!detail.needs_details && (
                          <Button
                            variant="primary"
                            icon={<Check />}
                            disabled={!canApprove}
                            onClick={() => void handleApprove()}
                          >
                            {busyAction === "approve" ? "Approving…" : "Approve"}
                          </Button>
                        )}
                      </>
                    )}
                    {detail.state === "applied" && (
                      <Button
                        variant="danger-quiet"
                        icon={<Undo2 />}
                        disabled={busyAction !== null}
                        onClick={() => void handleUndo()}
                      >
                        {busyAction === "undo" ? "Undoing…" : "Undo"}
                      </Button>
                    )}
                    {(detail.state === "rejected" ||
                      detail.state === "undone" ||
                      detail.state === "failed") && (
                      <Button
                        icon={<RotateCcw />}
                        disabled={busyAction !== null}
                        onClick={() => void handleReopen()}
                      >
                        {busyAction === "reopen" ? "Reopening…" : "Reopen"}
                      </Button>
                    )}
                  </div>
                </div>

                {staleMessage && (
                  <div
                    role="alert"
                    className="p-3 rounded-box border border-warning bg-warning-soft text-sm flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="flex items-center gap-2 text-warning font-medium">
                      <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>{staleMessage}</span>
                    </span>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => void refreshPreview()}
                    >
                      Refresh preview
                    </Button>
                  </div>
                )}

                {detail.out_of_scope_pan && (
                  <div
                    role="status"
                    className="p-3 rounded-box border border-warning bg-warning-soft text-sm flex items-start gap-2"
                  >
                    <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      <strong>Out-of-scope PAN:</strong> this statement includes a PAN outside the
                      submitting token&apos;s read scope. Confirm the account owner below before
                      approving.
                    </span>
                  </div>
                )}

                {detail.needs_details && (
                  <div
                    role="status"
                    className="p-3.5 rounded-box border border-warning/60 bg-warning-soft text-sm space-y-2"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle
                        className="w-4 h-4 text-warning shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <div className="space-y-1">
                        <div className="font-semibold">
                          This corporate action needs full terms before it can be recorded
                        </div>
                        {Boolean(detail.options?.[0]?.operations?.[0]?.purpose_text) && (
                          <div className="font-mono-code text-sm bg-surface px-2 py-1 rounded-box border border-rule">
                            {String(detail.options?.[0]?.operations?.[0]?.purpose_text)}
                          </div>
                        )}
                        <p className="text-ink-muted">
                          {String(
                            detail.options?.[0]?.operations?.[0]?.guidance ??
                              "Open this holding to enter the exact terms from the official circular, or ask an AI agent connected via MCP to propose the full details."
                          )}
                        </p>
                      </div>
                    </div>
                    {(detail.target_instrument_id ?? csPrev?.target_instrument_id) && (
                      <div>
                        <a
                          href={`/holdings?instrument=${detail.target_instrument_id ?? csPrev?.target_instrument_id}`}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-box bg-accent text-accent-ink text-sm font-semibold hover:bg-accent-hover"
                        >
                          <span>Open holding →</span>
                        </a>
                      </div>
                    )}
                  </div>
                )}

                {(() => {
                  const selectedOptId = String(
                    ownerChoices.selected_option_id || detail.options?.[0]?.id || ""
                  );
                  const selectedOpt = (detail.options ?? []).find((o) => o.id === selectedOptId);
                  const activeWarnings = selectedOpt
                    ? selectedOpt.warnings ?? []
                    : detail.proposal_warnings ?? [];
                  if (activeWarnings.length === 0) return null;
                  return (
                    <div
                      role="alert"
                      className="p-3 rounded-box border border-warning bg-warning-soft text-sm space-y-1"
                    >
                      {activeWarnings.map((w, idx) => (
                        <div key={idx} className="flex items-start gap-2">
                          <AlertTriangle
                            className="w-4 h-4 text-warning shrink-0 mt-0.5"
                            aria-hidden="true"
                          />
                          <span>{w}</span>
                        </div>
                      ))}
                    </div>
                  );
                })()}

                {loadingDetail && (
                  <div className="text-base text-ink-muted py-4">
                    Computing preview…
                  </div>
                )}

                {/* Change-set options & evidence */}
                {detail.kind === "change_set" && (detail.options?.length ?? 0) > 1 && (
                  <fieldset className="p-3 rounded-box border border-rule space-y-2">
                    <legend className="px-1 text-sm font-semibold text-ink-muted">
                      Choose which proposal to apply
                    </legend>
                    {(detail.options ?? []).map((opt) => {
                      const selected =
                        String(ownerChoices.selected_option_id || detail.options?.[0]?.id) ===
                        opt.id;
                      return (
                        <label
                          key={opt.id}
                          className={`flex items-start gap-2.5 p-2 rounded-box border cursor-pointer ${
                            selected
                              ? "border-accent bg-accent-soft"
                              : "border-rule"
                          }`}
                        >
                          <input
                            type="radio"
                            name={`review-option-${detail.id}`}
                            checked={selected}
                            disabled={detail.state !== "pending"}
                            onChange={() => {
                              const next = { ...ownerChoices, selected_option_id: opt.id };
                              setOwnerChoices(next);
                              if (detail.state === "pending") {
                                void refreshPreview(next);
                              }
                            }}
                            className="mt-0.5 accent-accent"
                          />
                          <div className="text-sm">
                            <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                              <span>{appText(opt.label, detail.change_set_kind, privacy)}</span>
                              {opt.inferred_from_prices && (
                                <Badge tone="warning">
                                  Inferred from prices
                                </Badge>
                              )}
                            </div>
                            {opt.producer_label && (
                              <div className="text-xs text-ink-muted">
                                Proposed by {opt.producer_label}
                              </div>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </fieldset>
                )}

                {detail.kind === "change_set" && (detail.evidence?.length ?? 0) > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
                      Evidence
                    </h3>
                    {(detail.evidence ?? []).map((ev, idx) => (
                      <blockquote
                        key={idx}
                        className="p-3 rounded-box border-l-2 border-accent bg-surface text-sm space-y-1"
                      >
                        <div className="flex flex-wrap items-center gap-2 font-semibold">
                          <span>{appText(ev.source, detail.change_set_kind, privacy)}</span>
                          {ev.url && (
                            <a
                              href={ev.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs text-accent hover:underline font-normal"
                            >
                              <span>Open source</span>
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                        {ev.quote && (
                          <p className="text-ink-muted italic">
                            &ldquo;{appText(ev.quote, detail.change_set_kind, privacy)}&rdquo;
                          </p>
                        )}
                      </blockquote>
                    ))}
                  </div>
                )}

                {/* Resolved summary for transaction change sets */}
                {detail.state !== "pending" &&
                  detail.kind === "change_set" &&
                  detail.change_set_kind === "transaction" &&
                  detail.applied_result && (
                    <div className="p-3 rounded-box border border-rule bg-surface text-sm space-y-1">
                      <div className="font-semibold">
                        Batch outcome (proposed by {detail.producer_label})
                      </div>
                      <div className="text-ink-muted">
                        Edited {String(detail.applied_result.edited_count ?? 0)} · Deleted{" "}
                        {String(detail.applied_result.deleted_count ?? 0)} · Skipped{" "}
                        {String(detail.applied_result.skipped_count ?? 0)}
                      </div>
                    </div>
                  )}

                {/* Change-set preview */}
                {csPrev && (
                  <div className="space-y-4">
                    {(csPrev.warnings ?? []).length > 0 && (
                      <div className="p-3 rounded-box border border-warning/60 bg-warning-soft text-sm space-y-1">
                        {(csPrev.warnings ?? []).map((w, i) => (
                          <p key={i}>{w}</p>
                        ))}
                      </div>
                    )}
                    {(csPrev.blocking_errors ?? []).length > 0 && (
                      <div
                        role="alert"
                        className="p-3 rounded-box border border-loss bg-loss-soft text-loss text-sm space-y-1"
                      >
                        {(csPrev.blocking_errors ?? []).map((e, i) => (
                          <p key={i}>{e}</p>
                        ))}
                      </div>
                    )}

                    {/* Overall impact KPI strip */}
                    {csPrev.overall_impact && (
                      <div className="space-y-1.5">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
                          <div className="p-2.5 rounded-box border border-rule bg-surface">
                            <div className="text-2xs uppercase text-ink-muted">
                              Holdings affected
                            </div>
                            <div className="text-lg font-semibold">
                              {csPrev.overall_impact.holdings_affected}
                            </div>
                          </div>
                          <div className="p-2.5 rounded-box border border-rule bg-surface">
                            <div className="text-2xs uppercase text-ink-muted">
                              Cost basis
                            </div>
                            <div className="text-sm font-semibold">
                              <Money value={csPrev.overall_impact.before_cost} privacy={privacy} /> →{" "}
                              <Money value={csPrev.overall_impact.after_cost} privacy={privacy} />
                            </div>
                          </div>
                          <div className="p-2.5 rounded-box border border-rule bg-surface">
                            <div className="text-2xs uppercase text-ink-muted">
                              Realized gains
                            </div>
                            <div className="text-sm font-semibold">
                              <Money
                                value={csPrev.overall_impact.before_realized_gain}
                                privacy={privacy}
                              />{" "}
                              →{" "}
                              <Money
                                value={csPrev.overall_impact.after_realized_gain}
                                privacy={privacy}
                              />
                            </div>
                          </div>
                          <div className="p-2.5 rounded-box border border-rule bg-surface">
                            <div className="text-2xs uppercase text-ink-muted">
                              Estimated tax
                            </div>
                            <div className="text-sm font-semibold">
                              <Money
                                value={csPrev.overall_impact.before_estimated_tax}
                                privacy={privacy}
                              />{" "}
                              →{" "}
                              <Money
                                value={csPrev.overall_impact.after_estimated_tax}
                                privacy={privacy}
                              />
                            </div>
                          </div>
                        </div>
                        {csPrev.overall_impact.has_incomplete_gains && (
                          <p className="text-xs text-warning">
                            Some disposals in affected FYs are incomplete (missing cost, purchase
                            date, or unmatched units), so realized gain and tax totals are partial
                            estimates.
                          </p>
                        )}
                      </div>
                    )}

                    {/* Shortfall warning banner + explicit consent */}
                    {csPrev.requires_shortfall_confirmation && (
                      <div
                        role="alert"
                        className="p-3 rounded-box border border-warning bg-warning-soft text-sm space-y-2"
                      >
                        <div className="flex items-start gap-2 font-medium text-warning">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                          <span>
                            {csPrev.shortfall_message ||
                              "Approving this creates a unit shortfall on one or more disposals."}
                          </span>
                        </div>
                        {(csPrev.shortfalls ?? []).length > 0 && (
                          <ul className="pl-6 list-disc text-sm space-y-0.5">
                            {(csPrev.shortfalls ?? []).map((sf, idx) => (
                              <li key={idx}>
                                {sf.trade_date} · {sf.instrument_name} ({sf.account_label}):{" "}
                                <span className="font-mono-code font-semibold">
                                  {sf.units_short}
                                </span>{" "}
                                units short
                              </li>
                            ))}
                          </ul>
                        )}
                        <label className="flex items-center gap-2 pt-1 cursor-pointer font-semibold">
                          <Checkbox
                            checked={Boolean(ownerChoices.confirm_shortfall)}
                            disabled={busyAction !== null}
                            onCheckedChange={(checked) => {
                              const nextChoices: Record<string, unknown> = {
                                ...ownerChoices,
                                confirm_shortfall: checked,
                                confirmed_shortfalls_signature: checked
                                  ? csPrev.shortfalls_signature || ""
                                  : "",
                              };
                              setOwnerChoices(nextChoices);
                              void refreshPreview(nextChoices);
                            }}
                          />
                          <span>Confirm unit shortfall and approve anyway</span>
                        </label>
                      </div>
                    )}

                    {/* Transaction change-set sections (Proposed edits & Proposed deletions) */}
                    {isTxnChangeSet ? (
                      <div className="space-y-4">
                        {selectedStaleCount > 0 && (
                          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-box border border-warning/60 bg-warning-soft text-sm">
                            <span>
                              {selectedStaleCount} selected transaction
                              {selectedStaleCount === 1 ? "" : "s"} changed since proposed.
                            </span>
                            <Button
                              size="sm"
                              disabled={busyAction !== null}
                              onClick={untickAllStaleRows}
                            >
                              Untick all changed rows
                            </Button>
                          </div>
                        )}

                        {editOps.length > 0 && (
                          <section aria-label="Proposed edits" className="space-y-1.5">
                            <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
                              Proposed edits ({editOps.length})
                            </h3>
                            <ul className="space-y-2">
                              {editOps.map((op) => {
                                const checked = !excludedSet.has(op.index);
                                const badge = opStatusBadge(op.status, !checked);
                                return (
                                  <li
                                    key={op.index}
                                    className="p-3 rounded-box border border-rule bg-surface space-y-1.5 text-sm"
                                  >
                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                      <label className="flex items-start gap-2 cursor-pointer">
                                        <Checkbox
                                          aria-label={`Include edit for transaction #${op.event_id}`}
                                          checked={checked}
                                          disabled={detail.state !== "pending" || busyAction !== null}
                                          onCheckedChange={() => toggleOpIndex(op)}
                                        />
                                        <div>
                                          <div className="font-semibold">
                                            <span className="font-mono-code">#{op.event_id}</span>{" "}
                                            · {op.trade_date} ·{" "}
                                            <span className="font-mono-code">{op.event_type}</span>{" "}
                                            · {op.instrument_name || "Transaction"}
                                          </div>
                                          {op.account_label && (
                                            <div className="text-xs text-ink-muted">
                                              {op.account_label}
                                              {op.owner_pan_masked && (
                                                <>
                                                  {" · "}
                                                  <PanText
                                                    pan={op.owner_pan_masked}
                                                    privacy={privacy}
                                                  />
                                                </>
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      </label>
                                      <Badge tone={badge.tone} className="shrink-0">
                                        {badge.label}
                                      </Badge>
                                    </div>
                                    {(op.field_diffs ?? []).length > 0 && (
                                      <div className="pl-6 flex flex-wrap gap-2 text-sm">
                                        {(op.field_diffs ?? []).map((d, di) => (
                                          <Badge key={di} code>
                                            <span className="text-ink-muted">
                                              {d.field}:
                                            </span>{" "}
                                            <span className="line-through text-ink-muted">
                                              {rowValue(op, d.field, d.before, privacy)}
                                            </span>{" "}
                                            →{" "}
                                            <span className="font-semibold text-ink">
                                              {rowValue(op, d.field, d.after, privacy)}
                                            </span>
                                            {d.derived && (
                                              <span className="ml-1 text-2xs text-ink-muted">
                                                (derived)
                                              </span>
                                            )}
                                          </Badge>
                                        ))}
                                      </div>
                                    )}
                                    {op.reason && (
                                      <p className="pl-6 text-xs text-ink-muted">
                                        Reason: {reasonText(op.reason, privacy)}
                                      </p>
                                    )}
                                    {op.status !== "ready" && op.status !== "skipped" && (
                                      <p className="pl-6 text-xs text-loss">
                                        {op.message}
                                      </p>
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          </section>
                        )}

                        {deleteOps.length > 0 && (
                          <section
                            aria-label="Proposed deletions"
                            className="p-3 rounded-box border border-loss/40 bg-loss-soft/30 space-y-2"
                          >
                            <h3 className="text-sm font-semibold uppercase tracking-wider text-loss">
                              Proposed deletions ({deleteOps.length})
                            </h3>
                            <ul className="space-y-2">
                              {deleteOps.map((op) => {
                                const checked = !excludedSet.has(op.index);
                                const badge = opStatusBadge(op.status, !checked);
                                const cur = op.current_values as Record<string, unknown> | null;
                                return (
                                  <li
                                    key={op.index}
                                    className="p-3 rounded-box border border-loss/30 bg-surface space-y-1.5 text-sm"
                                  >
                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                      <label className="flex items-start gap-2 cursor-pointer">
                                        <Checkbox
                                          aria-label={`Include deletion for transaction #${op.event_id}`}
                                          checked={checked}
                                          disabled={detail.state !== "pending" || busyAction !== null}
                                          onCheckedChange={() => toggleOpIndex(op)}
                                        />
                                        <div>
                                          <div className="font-semibold">
                                            <span className="font-mono-code">#{op.event_id}</span>{" "}
                                            · {op.trade_date} ·{" "}
                                            <span className="font-mono-code">{op.event_type}</span>{" "}
                                            · {op.instrument_name || "Transaction"}
                                          </div>
                                          {op.account_label && (
                                            <div className="text-xs text-ink-muted">
                                              {op.account_label}
                                              {op.owner_pan_masked && (
                                                <>
                                                  {" · "}
                                                  <PanText
                                                    pan={op.owner_pan_masked}
                                                    privacy={privacy}
                                                  />
                                                </>
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      </label>
                                      <Badge tone={badge.tone} className="shrink-0">
                                        {badge.label}
                                      </Badge>
                                    </div>
                                    {cur && (
                                      <div className="pl-6 flex flex-wrap gap-3 text-xs font-mono-code text-ink-muted">
                                        <span>Qty: {rowValue(op, "quantity", cur.quantity, privacy)}</span>
                                        <span>Price: {rowValue(op, "price", cur.price, privacy)}</span>
                                        <span>Amount: {rowValue(op, "amount", cur.amount, privacy)}</span>
                                        <span>Fees: {rowValue(op, "fees", cur.fees, privacy)}</span>
                                      </div>
                                    )}
                                    {(op.linked_event_ids ?? []).length > 0 && (
                                      <p className="pl-6 text-xs text-warning">
                                        Linked NPS scheme change: also deletes leg{" "}
                                        {(op.linked_event_ids ?? [])
                                          .map((id) => `#${id}`)
                                          .join(", ")}
                                        .
                                      </p>
                                    )}
                                    {op.reason && (
                                      <p className="pl-6 text-xs text-ink-muted">
                                        Reason: {reasonText(op.reason, privacy)}
                                      </p>
                                    )}
                                    {op.status !== "ready" && op.status !== "skipped" && (
                                      <p className="pl-6 text-xs text-loss">
                                        {op.message}
                                      </p>
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          </section>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
                          Proposed operations ({csOps.length})
                        </h3>
                        <ul className="space-y-1.5 text-sm">
                          {csOps.map((op) => (
                            <li
                              key={op.index}
                              className="p-2.5 rounded-box border border-rule bg-surface flex flex-wrap items-center justify-between gap-2"
                            >
                              <span className="font-medium">{op.description}</span>
                              <span
                                className={`text-xs font-semibold ${
                                  op.status === "ready"
                                    ? "text-gain"
                                    : "text-loss"
                                }`}
                              >
                                {op.message}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Per-FY realized gains & estimated tax impact */}
                    {(csPrev.gains_impacts ?? []).length > 0 && (
                      <div className="space-y-1.5">
                        <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
                          Realized gains &amp; estimated tax impact
                        </h3>
                        <div
                          className="border border-rule rounded-box overflow-x-auto"
                          tabIndex={0}
                        >
                          <table className="cv-ledger-table text-sm">
                            <thead>
                              <tr>
                                <th>FY</th>
                                <th>Owner</th>
                                <th className="num">Before gain</th>
                                <th className="num">After gain</th>
                                <th className="num">Gain change</th>
                                <th className="num">Before tax</th>
                                <th className="num">After tax</th>
                                <th className="num">Tax change</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(csPrev.gains_impacts ?? []).map((gi) => (
                                <tr key={`${gi.fy}-${gi.owner_pan_masked}`}>
                                  <td className="font-mono-code font-medium">{gi.fy}</td>
                                  <td>
                                    <PanText pan={gi.owner_pan_masked} privacy={privacy} />
                                  </td>
                                  <td className="num">
                                    <Money value={gi.before_realized_gain} privacy={privacy} />
                                  </td>
                                  <td className="num font-semibold">
                                    <Money value={gi.after_realized_gain} privacy={privacy} />
                                  </td>
                                  <td className="num">
                                    <Money value={gi.delta_realized_gain} privacy={privacy} />
                                  </td>
                                  <td className="num">
                                    <Money value={gi.before_estimated_tax} privacy={privacy} />
                                  </td>
                                  <td className="num font-semibold">
                                    <Money value={gi.after_estimated_tax} privacy={privacy} />
                                  </td>
                                  <td className="num">
                                    <Money value={gi.delta_estimated_tax} privacy={privacy} />
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {(csPrev.account_impacts ?? []).length > 0 && (
                      <div className="space-y-1.5">
                        <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
                          Before → After impact (as of {csPrev.as_of})
                        </h3>
                        <div className="border border-rule rounded-box overflow-x-auto" tabIndex={0}>
                          <table className="cv-ledger-table text-sm">
                            <thead>
                              <tr>
                                <th>Account</th>
                                <th>Owner</th>
                                <th>Instrument</th>
                                <th className="num">Before units / bal</th>
                                <th className="num">After units / bal</th>
                                <th className="num">Change</th>
                                <th className="num">Before cost</th>
                                <th className="num">After cost</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(csPrev.account_impacts ?? []).map((imp) => (
                                <tr key={`${imp.account_id}-${imp.instrument_id}`}>
                                  <td className="font-medium">{imp.account_label}</td>
                                  <td>
                                    {imp.owner_pan_masked ? (
                                      <PanText pan={imp.owner_pan_masked} privacy={privacy} />
                                    ) : (
                                      <span className="text-ink-muted">Unassigned</span>
                                    )}
                                  </td>
                                  <td>
                                    <div className="font-medium">{imp.instrument_name}</div>
                                    {imp.isin && (
                                      <div className="font-mono-code text-xs text-ink-muted">
                                        {imp.isin}
                                      </div>
                                    )}
                                    {imp.impact_kind === "custom" &&
                                      (imp.before_value || imp.after_value) && (
                                        <div className="text-xs text-ink-muted">
                                          Stated value:{" "}
                                          <Money
                                            value={imp.before_value ?? "0.00"}
                                            privacy={privacy}
                                          />{" "}
                                          →{" "}
                                          <Money
                                            value={imp.after_value ?? "0.00"}
                                            privacy={privacy}
                                          />
                                        </div>
                                      )}
                                  </td>
                                  <td className="num font-mono-code">
                                    {imp.impact_kind === "cash" ? (
                                      <Money value={imp.before_units} privacy={privacy} />
                                    ) : (
                                      imp.before_units
                                    )}
                                  </td>
                                  <td className="num font-mono-code font-semibold">
                                    {imp.impact_kind === "cash" ? (
                                      <Money value={imp.after_units} privacy={privacy} />
                                    ) : (
                                      imp.after_units
                                    )}
                                  </td>
                                  <td className="num font-mono-code">
                                    {imp.impact_kind === "cash" ? (
                                      <Money value={imp.delta_units} privacy={privacy} />
                                    ) : (
                                      imp.delta_units
                                    )}
                                  </td>
                                  <td className="num">
                                    <Money value={imp.before_cost} privacy={privacy} />
                                  </td>
                                  <td className="num">
                                    <Money value={imp.after_cost} privacy={privacy} />
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Statement preview */}
                {detail.kind === "statement" &&
                  (detail.auto_apply_reasons ?? []).length > 0 && (
                    <div
                      role="note"
                      className="p-3 rounded-box border border-warning/60 bg-warning-soft text-sm space-y-1"
                    >
                      <div className="font-semibold">Waited for manual review:</div>
                      <ul className="list-disc pl-4 space-y-0.5">
                        {(detail.auto_apply_reasons ?? []).map((reason, idx) => (
                          <li key={idx}>{reason}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                {detail.kind === "statement" && detail.state === "pending" && passwordRequired && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void refreshPreview(ownerChoices, pdfPassword);
                    }}
                    className="p-3 rounded-box border border-rule bg-surface space-y-2 text-sm"
                  >
                    <div className="font-semibold">This PDF is password-protected</div>
                    <p className="text-ink-muted">
                      Enter the statement password to preview and approve it (never saved to disk).
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        size="sm"
                        type="password"
                        value={pdfPassword}
                        onChange={(e) => setPdfPassword(e.target.value)}
                        placeholder="Statement PDF password"
                        aria-label="Statement PDF password"
                        className="flex-1 !min-w-[200px]"
                      />
                      <Button
                        variant="primary"
                        size="sm"
                        type="submit"
                        disabled={!pdfPassword || busyAction !== null}
                      >
                        Unlock &amp; preview
                      </Button>
                    </div>
                  </form>
                )}

                {stmtPrev && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
                      <div className="p-2.5 rounded-box border border-rule bg-surface">
                        <div className="text-2xs uppercase text-ink-muted">New rows</div>
                        <div className="text-lg font-semibold">{stmtPrev.new_count}</div>
                      </div>
                      <div className="p-2.5 rounded-box border border-rule bg-surface">
                        <div className="text-2xs uppercase text-ink-muted">Duplicates</div>
                        <div className="text-lg font-semibold">{stmtPrev.duplicate_count}</div>
                      </div>
                      <div className="p-2.5 rounded-box border border-rule bg-surface">
                        <div className="text-2xs uppercase text-ink-muted">Conflicts</div>
                        <div className="text-lg font-semibold">{stmtPrev.conflict_count}</div>
                      </div>
                      <div className="p-2.5 rounded-box border border-rule bg-surface">
                        <div className="text-2xs uppercase text-ink-muted">Balances</div>
                        <div className="text-lg font-semibold">{stmtPrev.snapshot_count}</div>
                      </div>
                    </div>

                    {(stmtPrev.warnings ?? []).length > 0 && (
                      <div className="p-3 rounded-box border border-warning/60 bg-warning-soft text-sm space-y-1">
                        {(stmtPrev.warnings ?? []).map((w, i) => (
                          <p key={i}>{w}</p>
                        ))}
                      </div>
                    )}

                    {(stmtPrev.unconfirmed_accounts ?? []).some(
                      (u) => u.pan_required || Boolean(panConfirmations[u.account_key])
                    ) && (
                      <div className="p-3 rounded-box border border-rule space-y-2">
                        <h3 className="text-sm font-semibold">Confirm account owners</h3>
                        {(stmtPrev.unconfirmed_accounts ?? [])
                          .filter(
                            (u) => u.pan_required || Boolean(panConfirmations[u.account_key])
                          )
                          .map((u) => (
                            <div
                              key={u.account_key}
                              className="flex flex-wrap items-center justify-between gap-2 text-sm"
                            >
                              <div>
                                <div>
                                  <strong>{u.institution}</strong> · {u.external_id}
                                </div>
                                {u.pan_required_message && (
                                  <div className="text-xs text-ink-muted">
                                    {u.pan_required_message}
                                  </div>
                                )}
                              </div>
                              <NativeSelect
                                size="sm"
                                fullWidth={false}
                                aria-label={`PAN for ${u.institution} ${u.external_id}`}
                                value={panConfirmations[u.account_key] || ""}
                                onChange={(e) => {
                                  const nextConf = {
                                    ...panConfirmations,
                                    [u.account_key]: e.target.value,
                                  };
                                  const nextChoices = {
                                    ...ownerChoices,
                                    pan_confirmations: nextConf,
                                  };
                                  setOwnerChoices(nextChoices);
                                  void refreshPreview(nextChoices);
                                }}
                              >
                                <option value="">Choose PAN…</option>
                                {pans.map((p) => (
                                  <option key={p.pan_id} value={p.pan}>
                                    {maskPanText(p.label)} ({maskPan(p.pan)})
                                  </option>
                                ))}
                              </NativeSelect>
                            </div>
                          ))}
                      </div>
                    )}

                    {(stmtPrev.depository_groups ?? []).some(
                      (g) => g.needs_answer || Boolean(depositoryAnswers[g.group_key])
                    ) && (
                      <div className="p-3 rounded-box border border-rule space-y-2">
                        <h3 className="text-sm font-semibold">
                          Depository settlement questions
                        </h3>
                        {(stmtPrev.depository_groups ?? [])
                          .filter((g) => g.needs_answer || Boolean(depositoryAnswers[g.group_key]))
                          .map((g) => (
                            <div
                              key={g.group_key}
                              className="flex flex-wrap items-center justify-between gap-2 text-sm"
                            >
                              <div>
                                <div className="font-medium">{g.instrument_name}</div>
                                {g.question_prompt && (
                                  <div className="text-xs text-ink-muted">
                                    {g.question_prompt}
                                  </div>
                                )}
                              </div>
                              <NativeSelect
                                size="sm"
                                fullWidth={false}
                                aria-label={`Depository answer for ${g.instrument_name}`}
                                value={depositoryAnswers[g.group_key] || ""}
                                onChange={(e) => {
                                  const nextAns = {
                                    ...depositoryAnswers,
                                    [g.group_key]: e.target.value,
                                  };
                                  const nextChoices = {
                                    ...ownerChoices,
                                    depository_answers: nextAns,
                                  };
                                  setOwnerChoices(nextChoices);
                                  void refreshPreview(nextChoices);
                                }}
                              >
                                <option value="">Choose…</option>
                                <option value="add">Add units ({g.add_units})</option>
                                <option value="skip">Skip ({g.skip_units})</option>
                              </NativeSelect>
                            </div>
                          ))}
                      </div>
                    )}

                    <div className="border border-rule rounded-box overflow-x-auto" tabIndex={0}>
                      <table className="cv-ledger-table text-sm">
                        <thead>
                          <tr>
                            <th>Status</th>
                            <th>Date</th>
                            <th>Type</th>
                            <th>Instrument</th>
                            <th>Account</th>
                            <th className="num">Qty</th>
                            <th className="num">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(stmtPrev.diff_events ?? []).slice(0, 100).map((ev) => (
                            <tr key={ev.row_index}>
                              <td className="capitalize font-semibold">
                                <div>{ev.status}</div>
                                {ev.status === "conflict" && (
                                  <NativeSelect
                                    size="sm"
                                    fullWidth={false}
                                    aria-label={`Conflict resolution for row ${ev.row_index}`}
                                    value={conflictResolutions[String(ev.row_index)] || "skip"}
                                    onChange={(e) => {
                                      const nextRes = {
                                        ...conflictResolutions,
                                        [String(ev.row_index)]: e.target.value,
                                      };
                                      const nextChoices = {
                                        ...ownerChoices,
                                        conflict_resolutions: nextRes,
                                      };
                                      setOwnerChoices(nextChoices);
                                      void refreshPreview(nextChoices);
                                    }}
                                  >
                                    <option value="skip">Skip</option>
                                    {ev.conflicting_event_id !== null &&
                                      ev.conflicting_event_id !== undefined && (
                                        <option value="replace_existing">Replace existing</option>
                                      )}
                                    <option value="keep_both">Keep both</option>
                                  </NativeSelect>
                                )}
                              </td>
                              <td className="font-mono-code">{ev.trade_date}</td>
                              <td className="font-mono-code">{ev.event_type}</td>
                              <td>
                                <div className="font-medium">{ev.instrument_name}</div>
                                {ev.isin && (
                                  <div className="font-mono-code text-xs text-ink-muted">
                                    {ev.isin}
                                  </div>
                                )}
                              </td>
                              <td>{ev.account_label}</td>
                              <td className="num font-mono-code">{ev.quantity}</td>
                              <td className="num">
                                <Money value={ev.amount} privacy={privacy} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="text-xs text-ink-muted">
                      Source format: {sourceKindLabel(stmtPrev.source_kind)}
                    </p>
                  </div>
                )}
              </Card>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default InboxReviewTab;
