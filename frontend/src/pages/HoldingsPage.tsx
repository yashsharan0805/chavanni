import React, { useMemo, useState } from "react";
import { Download, Plus, Upload } from "../components/ui/icons";
import type { components } from "../api/schema";
import { HoldingsEventsTab } from "../components/holdings/HoldingsEventsTab";
import { HoldingsLotsTab } from "../components/holdings/HoldingsLotsTab";
import { HoldingsPositionsTab, type PosFilter } from "../components/holdings/HoldingsPositionsTab";
import { useHoldingsEvents } from "../hooks/useHoldingsEvents";
import { ShortfallNotice } from "../components/common/ShortfallNotice";
import type { EventEditPayload } from "../lib/eventEdit";
import type { HoldingsSubTab } from "../lib/holdingsPanel";
import { BankAccountsTab } from "../components/holdings/BankAccountsTab";
import NpsPanel from "../components/nps/NpsPanel";
import { Button, Callout, Tabs, buttonClass } from "../components/ui";

type RecentEventDto = components["schemas"]["RecentEventDto"];
type LotDto = components["schemas"]["LotDto"];
type HoldingDto = components["schemas"]["HoldingDto"];
type UnmatchedSaleDto = components["schemas"]["UnmatchedSaleDto"];
type HoldingsSummaryResponse = components["schemas"]["HoldingsSummaryResponse"];
type AccountDto = components["schemas"]["AccountDto"];

export interface HoldingsPageProps {
  holdings: HoldingDto[];
  lots: LotDto[];
  events: RecentEventDto[];
  unmatchedSales: UnmatchedSaleDto[];
  selectedPan?: string;
  selectedInstrumentId?: number | null;
  bucket?: string;
  subTab: HoldingsSubTab;
  onSelectSubTab: (tab: HoldingsSubTab) => void;
  privacy: boolean;
  sampleMode?: boolean;
  onSelectInstrument: (id: number | null) => void;
  onOpenManualPanel: () => void;
  onOpenInbox: (sourceKind?: string) => void;
  onAddSavings: (account?: components["schemas"]["BankAccountDto"]) => void;
  onEditEvent: (eventId: number, payload: EventEditPayload) => Promise<void>;
  onDeleteEvent: (eventId: number, confirmShortfall?: boolean) => Promise<void>;
  onBulkDeleteEvents: (eventIds: number[], confirmShortfall?: boolean) => Promise<void>;
  onRemoveInstrument: (instrumentId: number, ignoreFutureImports: boolean) => Promise<void>;
  summary?: HoldingsSummaryResponse | null;
  accounts?: AccountDto[];
  onDataChanged?: () => Promise<void>;
  notice?: string | null;
}

export const HoldingsPage: React.FC<HoldingsPageProps> = ({
  holdings,
  lots,
  events,
  unmatchedSales,
  selectedPan,
  selectedInstrumentId = null,
  bucket = "all",
  subTab,
  onSelectSubTab,
  privacy,
  sampleMode = false,
  onSelectInstrument,
  onOpenManualPanel,
  onOpenInbox,
  onAddSavings,
  onEditEvent,
  onDeleteEvent,
  onBulkDeleteEvents,
  summary = null,
  accounts = [],
  onDataChanged,
  notice = null,
}) => {
  const ownerByAccount = useMemo(
    () => new Map(accounts.map((a) => [a.id, a.owner_pan])),
    [accounts]
  );
  // Kept here so the chosen filter is still set after a visit to another tab.
  const [posFilter, setPosFilter] = useState<PosFilter>("all");
  const ev = useHoldingsEvents({
    events,
    subTab,
    privacy,
    scopeKey: `${selectedPan ?? ""}|${bucket}`,
    onDeleteEvent,
  });
  const {
    actionMsg,
    actionErr,
    deleteShortfall,
    setDeleteShortfall,
    actionBusy,
    setActionBusy,
    setActionErr,
    setActionMsg,
    setSelectedEventIds,
    setConfirmBulkDelete,
  } = ev;

  return (
    <div className="space-y-4">
      <h1 className="sr-only">Holdings</h1>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          label="Holdings views"
          value={subTab}
          onValueChange={onSelectSubTab}
          items={[
            { value: "positions", label: `Positions (${holdings.length})` },
            { value: "lots", label: `Open lots (${lots.length})` },
            { value: "events", label: `Ledger events (${events.length})` },
            { value: "bank", label: "Bank accounts" },
          ]}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" icon={<Plus />} onClick={onOpenManualPanel}>
            Add transaction / asset
          </Button>
          <Button icon={<Upload />} onClick={() => onOpenInbox()}>
            Import CAS / Excel
          </Button>
          <a
            href="/api/export/ledger.zip"
            download={sampleMode ? "chavanni_sample_ledger.zip" : "chavanni_ledger.zip"}
            title="Complete importable ledger archive: portfolio, history, corporate actions, tax-class choices and settings"
            className={buttonClass("secondary", "md")}
          >
            <Download />
            <span>Full ledger archive</span>
          </a>
          <a
            href={
              selectedPan
                ? `/api/export/ledger.csv?pan_id=${encodeURIComponent(selectedPan)}`
                : "/api/export/ledger.csv"
            }
            download={sampleMode ? "chavanni_sample_ledger.csv" : "chavanni_ledger.csv"}
            title="Current ledger events as CSV"
            className={buttonClass("secondary", "md")}
          >
            <Download />
            <span>Export CSV</span>
          </a>
        </div>
      </div>

      {notice && (
        <div role="status">
          <Callout tone="success">{notice}</Callout>
        </div>
      )}
      {subTab !== "bank" && (bucket === "all" || bucket === "nps") && (
        <NpsPanel privacy={privacy} selectedPan={selectedPan} onChanged={onDataChanged} />
      )}

      {actionMsg && (
        <div role="status">
          <Callout tone="success">{actionMsg}</Callout>
        </div>
      )}
      {actionErr && (
        <Callout tone="error">{actionErr}</Callout>
      )}
      {deleteShortfall && (
        <ShortfallNotice
          shortfalls={deleteShortfall.shortfalls}
          message={deleteShortfall.message}
          busy={actionBusy}
          confirmLabel="Delete anyway"
          onConfirm={async () => {
            setActionBusy(true);
            setActionErr(null);
            try {
              if (deleteShortfall.eventId !== undefined) {
                await onDeleteEvent(deleteShortfall.eventId, true);
                setSelectedEventIds((prev) => {
                  const next = new Set(prev);
                  next.delete(deleteShortfall.eventId as number);
                  return next;
                });
                setActionMsg(`Deleted transaction #${deleteShortfall.eventId}.`);
              } else {
                const ids = deleteShortfall.eventIds ?? [];
                await onBulkDeleteEvents(ids, true);
                setSelectedEventIds(new Set());
                setConfirmBulkDelete(false);
                setActionMsg(`Deleted ${ids.length} selected transaction(s).`);
              }
              setDeleteShortfall(null);
            } catch (err) {
              setActionErr(
                err instanceof Error ? err.message : "Failed to delete transaction"
              );
            } finally {
              setActionBusy(false);
            }
          }}
          onCancel={() => setDeleteShortfall(null)}
        />
      )}

      {subTab === "bank" && (
        <BankAccountsTab
          selectedPan={selectedPan}
          privacy={privacy}
          refreshKey={events}
          onUpload={() => onOpenInbox("chavanni_csv")}
          onAddSavings={onAddSavings}
          onSelectInstrument={onSelectInstrument}
        />
      )}

      {subTab === "positions" && (
        <HoldingsPositionsTab
          holdings={holdings}
          unmatchedSales={unmatchedSales}
          selectedInstrumentId={selectedInstrumentId}
          privacy={privacy}
          onSelectInstrument={onSelectInstrument}
          posFilter={posFilter}
          onPosFilter={setPosFilter}
          summary={summary}
          ownerByAccount={ownerByAccount}
        />
      )}

      {subTab === "lots" && (
        <HoldingsLotsTab lots={lots} privacy={privacy} onSelectInstrument={onSelectInstrument} />
      )}

      {subTab === "events" && (
        <HoldingsEventsTab
          ev={ev}
          onEditEvent={onEditEvent}
          onSelectInstrument={onSelectInstrument}
          onBulkDeleteEvents={onBulkDeleteEvents}
        />
      )}
    </div>
  );
};
