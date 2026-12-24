import { AlertTriangle, ChevronDown, ChevronRight, Trash2 } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import { Button, Checkbox } from "../ui";

type HoldingDetailResponse = components["schemas"]["HoldingDetailResponse"];

export const HoldingDetailDangerZone: React.FC<{
  detail: HoldingDetailResponse;
  selectedPan?: string;
  dangerOpen: boolean;
  setDangerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  removeConfirmOpen: boolean;
  setRemoveConfirmOpen: React.Dispatch<React.SetStateAction<boolean>>;
  ignoreOnImport: boolean;
  setIgnoreOnImport: React.Dispatch<React.SetStateAction<boolean>>;
  mutBusy: boolean;
  setMutBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setMutErr: React.Dispatch<React.SetStateAction<string | null>>;
  onRemoveInstrument: (instrumentId: number, ignoreFutureImports: boolean) => Promise<void>;
}> = ({
  detail,
  selectedPan,
  dangerOpen,
  setDangerOpen,
  removeConfirmOpen,
  setRemoveConfirmOpen,
  ignoreOnImport,
  setIgnoreOnImport,
  mutBusy,
  setMutBusy,
  setMutErr,
  onRemoveInstrument,
}) => (
  <>
          {/* Collapsible Danger Zone */}
          <div className="pt-2 border-t border-rule space-y-2">
            <Button
              variant="ghost-danger"
              size="sm"
              onClick={() => setDangerOpen((v) => !v)}
              icon={dangerOpen ? <ChevronDown /> : <ChevronRight />}
            >
              <span>Danger zone · Remove holding</span>
            </Button>

            {dangerOpen &&
              (!removeConfirmOpen ? (
                <Button
                  variant="danger-quiet"
                  size="sm"
                  onClick={() => setRemoveConfirmOpen(true)}
                  icon={<Trash2 />}
                  className="w-full"
                >
                  <span>Remove holding &amp; all transactions</span>
                </Button>
              ) : (
                <div className="p-2.5 rounded-box border border-loss bg-loss-soft space-y-2 text-sm">
                  <div className="font-semibold flex items-center gap-1.5 text-loss">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Remove all {detail.events.length} transaction
                      {detail.events.length === 1 ? "" : "s"} for {detail.holding.name}?
                    </span>
                  </div>
                  <p className="text-xs text-ink-muted">
                    Clears this holding{selectedPan ? " for the PAN in scope" : ""} from
                    calculations and reconciliation snapshots. The old row stays in your history
                    and a correcting entry is added instead of overwriting it.
                  </p>
                  {detail.events.some((e) => e.nps_scheme_change) && (
                    <p className="text-xs font-semibold text-warning">
                      This includes an NPS scheme change: every leg of that change (including its
                      rows on the other scheme) is reversed together.
                    </p>
                  )}
                  <Checkbox
                    checked={ignoreOnImport}
                    onCheckedChange={setIgnoreOnImport}
                    label="Ignore in future CAS / broker imports"
                  />
                  <p className="text-xs text-ink-muted leading-snug">
                    {ignoreOnImport
                      ? "Future imports will skip this holding. To get it back, restore it in Settings → System & Backups → Ignored Instruments, then undo every import that holds these rows (Inbox → Import history) and import the files again, or enter the transactions by hand. A holding entered by hand has no import to undo."
                      : "Importing the same file again will say Already imported; these rows do not come back. To get them back, undo every import that holds these rows (Inbox → Import history) and import the files again, or enter the transactions by hand. A holding entered by hand has no import to undo."}
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={mutBusy}
                      onClick={async () => {
                        setMutBusy(true);
                        setMutErr(null);
                        try {
                          await onRemoveInstrument(detail.holding.instrument_id, ignoreOnImport);
                          setRemoveConfirmOpen(false);
                        } catch (err) {
                          setMutErr(
                            err instanceof Error ? err.message : "Failed to remove holding"
                          );
                        } finally {
                          setMutBusy(false);
                        }
                      }}
                    >
                      {mutBusy ? "Removing…" : `Remove all ${detail.events.length}`}
                    </Button>
                    <Button size="sm" onClick={() => setRemoveConfirmOpen(false)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ))}
          </div>
  </>
  );
