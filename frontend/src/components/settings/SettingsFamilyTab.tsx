import React, { useEffect } from "react";
import type { components } from "../../api/schema";
import { PanText } from "../common/PanText";
import { Badge, Button, Card, Checkbox, Field, Input, NativeSelect } from "../ui";
import { accountNameWithOwner, maskPan, maskPanText } from "../../lib/pan";

type PanDto = components["schemas"]["PanDto"];
type AccountDto = components["schemas"]["AccountDto"];

function isBrokerAccount(a: AccountDto): boolean {
  if (a.kind === "broker") return true;
  if (a.kind !== "demat") return false;
  const inst = (a.institution || "").trim().toUpperCase();
  return inst !== "CDSL" && inst !== "NSDL";
}

export const SettingsFamilyTab: React.FC<{
  pans: PanDto[];
  accounts: AccountDto[];
  focusAccountId?: number | null;
  focusInstrumentId?: number | null;
  privacy: boolean;
  panForm: { pan: string; label: string; isPrimary: boolean };
  setPanForm: React.Dispatch<React.SetStateAction<{ pan: string; label: string; isPrimary: boolean }>>;
  acctPanDraft: Record<number, string>;
  setAcctPanDraft: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  onUpsertPan: (pan: string, label: string, isPrimary: boolean) => Promise<void>;
  onReassignAccountPan: (accountId: number, ownerPan: string) => Promise<void>;
  onSetAccountLink: (
    accountId: number,
    dematAccountId: number | "outside" | null,
    targetKind?: "demat" | "folio" | "separate",
    instrumentId?: number | null
  ) => Promise<void>;
  setErrMsg: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMsg: React.Dispatch<React.SetStateAction<string | null>>;
}> = ({
  pans,
  accounts,
  focusAccountId,
  focusInstrumentId,
  privacy,
  panForm,
  setPanForm,
  acctPanDraft,
  setAcctPanDraft,
  onUpsertPan,
  onReassignAccountPan,
  onSetAccountLink,
  setErrMsg,
  setStatusMsg,
}) => {
  useEffect(() => {
    if (focusAccountId === null || focusAccountId === undefined) return;
    const row = document.querySelector(`[data-account-id="${focusAccountId}"]`);
    if (!row) return;
    const fundChoice =
      focusInstrumentId !== null && focusInstrumentId !== undefined
        ? (row.querySelector(
            `[data-folio-instrument-id="${focusInstrumentId}"]`
          ) as HTMLElement | null)
        : null;
    (fundChoice ?? (row.querySelector("select") as HTMLElement | null))?.scrollIntoView({
      block: "center",
      inline: "center",
    });
    (fundChoice ?? (row.querySelector("select") as HTMLElement | null))?.focus();
  }, [focusAccountId, focusInstrumentId, accounts]);

  return (
        <div className="space-y-5">
          <Card className="p-5 space-y-3">
            <h2 className="text-lg font-semibold">Add or rename family PAN</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setErrMsg(null);
                try {
                  await onUpsertPan(panForm.pan, panForm.label, panForm.isPrimary);
                  setPanForm({ pan: "", label: "", isPrimary: false });
                  setStatusMsg("Family PAN saved.");
                } catch (err) {
                  setErrMsg(err instanceof Error ? err.message : "Failed to save PAN");
                }
              }}
              className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end"
            >
              <Field label="PAN (10 chars)">
                <Input
                  required
                  mono
                  maxLength={10}
                  value={panForm.pan}
                  onChange={(e) => setPanForm({ ...panForm, pan: e.target.value.toUpperCase() })}
                  placeholder="ABCDE1234F"
                />
              </Field>
              <Field label="Member label" className="sm:col-span-2">
                <Input
                  required
                  value={panForm.label}
                  onChange={(e) => setPanForm({ ...panForm, label: e.target.value })}
                  placeholder="e.g. Aarav (Primary)"
                />
              </Field>
              <div className="flex items-center gap-3">
                <Checkbox
                  label="Primary"
                  checked={panForm.isPrimary}
                  onCheckedChange={(checked) => setPanForm({ ...panForm, isPrimary: checked })}
                />
                <Button type="submit" variant="primary">
                  Save PAN
                </Button>
              </div>
            </form>

            {pans.length === 0 ? (
              <div className="rounded-box border border-rule bg-surface-sunken p-4 text-base text-ink-muted leading-relaxed">
                No family members yet. Import a statement or add a PAN above; each person will be
                listed here with their PAN and label.
              </div>
            ) : (
              <div className="border border-rule rounded-box overflow-x-auto" tabIndex={0}>
                <table className="cv-ledger-table">
                  <thead>
                    <tr>
                      <th>PAN</th>
                      <th>Label</th>
                      <th>Role</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pans.map((p) => (
                      <tr key={p.pan_id}>
                        <td className="font-semibold">
                          <PanText pan={p.pan} privacy={privacy} />
                        </td>
                        <td>{maskPanText(p.label)}</td>
                        <td>
                          {p.is_primary ? (
                            <Badge tone="accent">Primary</Badge>
                          ) : (
                            "Member"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card className="p-5 space-y-3">
            <h2 className="text-lg font-semibold">Accounts &amp; Folios: who owns what</h2>
            <p className="text-sm text-ink-muted leading-snug">
              Reassigning an NPS account moves all active accounts of that PRAN together (Tier I
              and Tier II).
            </p>
            {accounts.length === 0 ? (
              <div className="rounded-box border border-rule bg-surface-sunken p-4 text-base text-ink-muted leading-relaxed">
                No accounts or folios yet. Import a statement or add a holding to create one; you
                can change which person owns each account here.
              </div>
            ) : (
            <div className="border border-rule rounded-box overflow-x-auto" tabIndex={0}>
              <table className="cv-ledger-table">
                <thead>
                  <tr>
                    <th>Kind</th>
                    <th>Institution</th>
                    <th>Account / Folio</th>
                    <th>Owner PAN</th>
                    <th>Settles into</th>
                    <th>Reassign</th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.map((a) => (
                    <tr
                      key={a.id}
                      data-account-id={a.id}
                      className={
                        focusAccountId === a.id
                          ? "outline outline-2 outline-accent outline-offset-[-2px]"
                          : undefined
                      }
                    >
                      <td>{a.kind}</td>
                      <td className="font-semibold">{a.institution}</td>
                      <td className="font-mono-code text-sm">
                        {accountNameWithOwner(a.external_id, a.owner_pan)}
                      </td>
                      <td className="text-sm">
                        <PanText pan={a.owner_pan} privacy={privacy} empty="Unassigned" />
                      </td>
                      <td className="text-sm">
                        {isBrokerAccount(a) ? (
                          <div className="space-y-1">
                            <div>
                              {a.settles_into_source === "outside" ||
                              (a.settles_into_account_id !== null && a.settles_into_label) ? (
                                <>
                                  Settles into:{" "}
                                  <span className="font-semibold">
                                    {a.settles_into_source === "outside"
                                      ? "A demat that isn't in Chavanni"
                                      : a.settles_into_label}
                                  </span>{" "}
                                  ({a.settles_into_source === "user" ||
                                  a.settles_into_source === "outside"
                                    ? "your choice"
                                    : a.settles_into_source === "files"
                                      ? "from your files"
                                      : "only demat"})
                                </>
                              ) : (
                                <>Settles into: not known</>
                              )}
                            </div>
                            {(a.settles_into_source === "user" ||
                              a.settles_into_source === "outside") &&
                              (a.stored_link_account_id !== null ||
                                a.stored_link_outside_demat === true) &&
                              a.proven_link_account_id !== null &&
                              a.proven_link_account_id !== a.stored_link_account_id && (
                                <div className="text-xs text-warning">
                                  Your files show {a.proven_link_label}; your choice is used.
                                </div>
                              )}
                            <NativeSelect
                              size="sm"
                              className="min-w-30"
                              aria-label={`Settles into for ${a.institution} ${a.external_id}`}
                              value={
                                a.settles_into_source === "outside"
                                  ? "outside"
                                  : a.settles_into_account_id !== null
                                    ? String(a.settles_into_account_id)
                                    : ""
                              }
                              onChange={async (e) => {
                                const next =
                                  e.target.value === ""
                                    ? null
                                    : e.target.value === "outside"
                                      ? "outside"
                                      : Number(e.target.value);
                                setErrMsg(null);
                                try {
                                  await onSetAccountLink(a.id, next, "demat");
                                  setStatusMsg(
                                    next === null
                                      ? `Cleared the demat choice for ${a.institution} · ${a.external_id}.`
                                      : next === "outside"
                                        ? `Set ${a.institution} · ${a.external_id} to a demat outside Chavanni.`
                                        : `Set the demat for ${a.institution} · ${a.external_id}.`
                                  );
                                } catch (err) {
                                  setErrMsg(err instanceof Error ? err.message : "Failed to save the link");
                                }
                              }}
                            >
                              <option
                                value=""
                                disabled={
                                  a.settles_into_source !== "user" &&
                                  a.settles_into_source !== "outside"
                                }
                              >
                                {a.settles_into_source === "files"
                                  ? "From your files"
                                  : a.settles_into_source === "only"
                                    ? "Only demat"
                                    : "Not known"}
                              </option>
                              {(a.demat_choices ?? []).map((c) => (
                                <option key={c.account_id} value={c.account_id}>
                                  {c.label}
                                </option>
                              ))}
                              <option value="outside">A demat that isn&apos;t in Chavanni</option>
                            </NativeSelect>
                            {(a.folio_links ?? []).map((fl) => (
                              <div key={fl.instrument_id} className="space-y-1">
                                <div>
                                  Fund folio for {fl.instrument_name}:{" "}
                                  {fl.separate_units ? (
                                    <span className="font-semibold">these are separate units</span>
                                  ) : fl.settles_into_folio_account_id !== null &&
                                    fl.settles_into_folio_label ? (
                                    <>
                                      <span className="font-semibold">
                                        {fl.settles_into_folio_label}
                                      </span>{" "}
                                      (your choice)
                                    </>
                                  ) : (
                                    <>not linked</>
                                  )}
                                </div>
                                {fl.blocked && (
                                  <div className="text-xs text-warning">
                                    Not used: {fl.blocked_reason ?? "the records contradict this choice."}
                                  </div>
                                )}
                                <NativeSelect
                              size="sm"
                                  className="min-w-30"
                                  aria-label={`Fund folio for ${a.institution} ${a.external_id} ${fl.instrument_name}`}
                                  data-folio-instrument-id={fl.instrument_id}
                                  value={
                                    fl.separate_units
                                      ? "__separate__"
                                      : fl.stored_folio_account_id !== null
                                        ? String(fl.stored_folio_account_id)
                                        : ""
                                  }
                                  onChange={async (e) => {
                                    const raw = e.target.value;
                                    setErrMsg(null);
                                    try {
                                      if (raw === "__separate__") {
                                        await onSetAccountLink(
                                          a.id,
                                          null,
                                          "separate",
                                          fl.instrument_id
                                        );
                                        setStatusMsg(
                                          `Marked the fund units in ${a.institution} · ${a.external_id} (${fl.instrument_name}) as separate.`
                                        );
                                      } else if (raw === "") {
                                        await onSetAccountLink(a.id, null, "folio", fl.instrument_id);
                                        setStatusMsg(
                                          `Cleared the fund folio link for ${a.institution} · ${a.external_id} (${fl.instrument_name}).`
                                        );
                                      } else {
                                        await onSetAccountLink(
                                          a.id,
                                          Number(raw),
                                          "folio",
                                          fl.instrument_id
                                        );
                                        setStatusMsg(
                                          `Set the fund folio for ${a.institution} · ${a.external_id} (${fl.instrument_name}).`
                                        );
                                      }
                                    } catch (err) {
                                      setErrMsg(err instanceof Error ? err.message : "Failed to save the link");
                                    }
                                  }}
                                >
                                  <option value="">Not linked</option>
                                  {(fl.folio_choices ?? []).map((c) => (
                                    <option key={c.account_id} value={c.account_id}>
                                      {c.label}
                                    </option>
                                  ))}
                                  <option value="__separate__">These are separate units</option>
                                </NativeSelect>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-ink-muted">—</span>
                        )}
                      </td>
                      <td>
                        <div className="flex items-center gap-1.5">
                          <NativeSelect
                              size="sm"
                              fullWidth={false}
                              mono
                            aria-label={`Owner PAN for ${a.institution} ${a.external_id}`}
                            value={acctPanDraft[a.id] ?? a.owner_pan ?? ""}
                            onChange={(e) =>
                              setAcctPanDraft({ ...acctPanDraft, [a.id]: e.target.value })
                            }

                          >
                            <option value="">Select PAN…</option>
                            {pans.map((p) => (
                              <option key={p.pan_id} value={p.pan}>
                                {maskPan(p.pan)} ({maskPanText(p.label)})
                              </option>
                            ))}
                          </NativeSelect>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={async () => {
                              const target = acctPanDraft[a.id] ?? a.owner_pan;
                              if (!target) return;
                              setErrMsg(null);
                              try {
                                await onReassignAccountPan(a.id, target);
                                setStatusMsg(
                                  a.kind === "nps"
                                    ? `Updated PAN for ${a.institution} · ${a.external_id}. All NPS accounts of this PRAN were moved together.`
                                    : `Updated PAN for ${a.institution} · ${a.external_id}.`
                                );
                              } catch (err) {
                                setErrMsg(
                                  err instanceof Error ? err.message : "Failed to reassign PAN"
                                );
                              }
                            }}
                          >
                            Apply
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
          </Card>
        </div>
  );
};
