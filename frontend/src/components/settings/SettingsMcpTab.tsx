import { Check, Copy, Pause, Play, Plus, ShieldCheck, Trash2 } from "../ui/icons";
import React, { useEffect, useRef, useState } from "react";
import type { components } from "../../api/schema";
import { Badge, Button, Callout, Card, Checkbox, Input, Select, Switch } from "../ui";
import { formatIst, formatIstDate } from "../../lib/istDate";
import { maskPan, maskPanText } from "../../lib/pan";
import { SettingsMcpConfig } from "./SettingsMcpConfig";

type SettingsSummaryResponse = components["schemas"]["SettingsSummaryResponse"];
type McpTokenDto = components["schemas"]["McpTokenDto"];
type McpTokenCreatedResponse = components["schemas"]["McpTokenCreatedResponse"];
type PanDto = components["schemas"]["PanDto"];
type PreferencesUpdateResponse = components["schemas"]["PreferencesUpdateResponse"];

export type McpPreset = "read_only" | "submit_only" | "ai_agent";

const PRESET_OPTIONS: Array<{
  id: McpPreset;
  label: string;
  permissionsLabel: string;
  description: string;
}> = [
  {
    id: "read_only",
    label: "Read only",
    permissionsLabel: "read",
    description: "Can answer portfolio questions via read-only tools. Cannot submit or propose changes.",
  },
  {
    id: "submit_only",
    label: "Submit only",
    permissionsLabel: "submit",
    description:
      "Can submit statement-v1 payloads to Inbox for your approval. Cannot read your portfolio.",
  },
  {
    id: "ai_agent",
    label: "AI agent",
    permissionsLabel: "read, submit, propose",
    description:
      "Can read your portfolio, submit statements, and propose corporate actions or bulk transaction edits and deletions. Every write waits in Inbox.",
  },
];

function formatPermissions(perms?: string[]): string {
  const list = perms && perms.length > 0 ? perms : ["read"];
  return list.join(", ");
}

function formatLastSeen(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "Last seen just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return mins <= 1 ? "Last seen just now" : `Last seen ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Last seen ${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `Last seen ${days} day${days === 1 ? "" : "s"} ago`;
}

export const SettingsMcpTab: React.FC<{
  summary: SettingsSummaryResponse | null;
  mcpTokens: McpTokenDto[];
  pans: PanDto[];
  sampleMode?: boolean;
  tokenLabel: string;
  setTokenLabel: React.Dispatch<React.SetStateAction<string>>;
  createdToken: McpTokenCreatedResponse | null;
  setCreatedToken: React.Dispatch<React.SetStateAction<McpTokenCreatedResponse | null>>;
  tokenExpiry: string;
  setTokenExpiry: React.Dispatch<React.SetStateAction<string>>;
  tokenPanIds: string[];
  setTokenPanIds: React.Dispatch<React.SetStateAction<string[]>>;
  confirmRevokeId: number | null;
  setConfirmRevokeId: React.Dispatch<React.SetStateAction<number | null>>;
  copiedKey: string | null;
  copyFailedKey: string | null;
  copyText: (key: string, text: string) => Promise<void>;
  httpConfigSnippet: string;
  stdioConfigSnippet: string;
  onCreateMcpToken: (
    label: string,
    expiresInDays: number | null,
    panIds: string[] | null,
    preset?: McpPreset,
    autoApplyCas?: boolean
  ) => Promise<McpTokenCreatedResponse>;
  onToggleAutoApplyCas?: (id: number, enabled: boolean) => Promise<void>;
  onPauseMcpToken?: (id: number) => Promise<void>;
  onResumeMcpToken?: (id: number) => Promise<void>;
  onRevokeMcpToken: (id: number) => Promise<void>;
  onUpdatePreferences: (
    prefs: Record<string, string>,
    confirmBackupSecondDir?: boolean
  ) => Promise<PreferencesUpdateResponse>;
  setErrMsg: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMsg: React.Dispatch<React.SetStateAction<string | null>>;
}> = ({
  summary,
  mcpTokens,
  pans,
  sampleMode = false,
  tokenLabel,
  setTokenLabel,
  createdToken,
  setCreatedToken,
  tokenExpiry,
  setTokenExpiry,
  tokenPanIds,
  setTokenPanIds,
  confirmRevokeId,
  setConfirmRevokeId,
  copiedKey,
  copyFailedKey,
  copyText,
  httpConfigSnippet,
  stdioConfigSnippet,
  onCreateMcpToken,
  onToggleAutoApplyCas,
  onPauseMcpToken,
  onResumeMcpToken,
  onRevokeMcpToken,
  onUpdatePreferences,
  setErrMsg,
  setStatusMsg,
}) => {
  const [tokenPreset, setTokenPreset] = useState<McpPreset>("read_only");
  const [autoApplyCas, setAutoApplyCas] = useState(false);
  const [busyTokenId, setBusyTokenId] = useState<number | null>(null);
  const newTokenRef = useRef<HTMLDivElement>(null);
  const shownToken = useRef(createdToken?.token);
  useEffect(() => {
    if (!createdToken || createdToken.token === shownToken.current) return;
    shownToken.current = createdToken.token;
    // It is shown only once, and the form above can push it off the screen.
    newTokenRef.current?.scrollIntoView({ block: "center" });
    newTokenRef.current?.focus({ preventScroll: true });
  }, [createdToken]);
  const presetHasSubmit = tokenPreset === "submit_only" || tokenPreset === "ai_agent";

  return (
    <div className="space-y-5">
      <Card className="p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-72">
            <h2 className="text-lg font-semibold flex flex-wrap items-center gap-2">
              <span>Connected apps &amp; AI</span>
              <Badge tone="gain">Inbox approval required for changes</Badge>
            </h2>
            <p className="text-sm text-ink-muted mt-1">
              Allows AI clients and connected apps to connect via MCP at{" "}
              <span className="font-mono-code text-ink">
                {summary?.mcp_http_url || "/mcp"}
              </span>{" "}
              and REST at{" "}
              <span className="font-mono-code text-ink">/api/ext</span> using a Bearer
              token. Also available standalone via{" "}
              <span className="font-mono-code">chavanni mcp --http --port 8766</span>, which listens
              on this machine only and serves plain HTTP; put a TLS proxy in front before using it
              from another machine.
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm mt-1.5">
              <a
                href="https://github.com/shantanugoel/chavanni/blob/main/docs/extending/connected-apps.md"
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-accent"
              >
                Connected apps &amp; API docs
              </a>
              <a
                href="https://github.com/shantanugoel/chavanni/blob/main/docs/cli-and-mcp.md"
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-accent"
              >
                CLI &amp; MCP docs
              </a>
            </div>
          </div>

          <Switch
            checked={!!summary?.mcp_http_enabled}
            disabled={sampleMode}
            label={summary?.mcp_http_enabled ? "Enabled" : "Disabled"}
            aria-label="Toggle Network Streamable HTTP MCP"
            onCheckedChange={async (nextBool) => {
              setErrMsg(null);
              try {
                await onUpdatePreferences({ mcp_http_enabled: nextBool ? "true" : "false" });
                setStatusMsg(
                  nextBool
                    ? "Connected apps & MCP HTTP access enabled."
                    : "Connected apps & MCP HTTP access disabled."
                );
              } catch (err) {
                setErrMsg(err instanceof Error ? err.message : "Failed to update preference");
              }
            }}
          />
        </div>
        <Callout tone="warning" role="note">
          <strong>Privacy note:</strong> any app or AI token with <strong>read</strong> permission
          can read your portfolio and send those figures elsewhere. Tokens with{" "}
          <strong>submit</strong> or <strong>propose</strong> wait in{" "}
          <strong>Inbox → To review</strong> unless you explicitly turn on{" "}
          <strong>Auto-apply CAS</strong> for that token (for email apps, DKIM is verified by the
          email app while Chavanni enforces the other 5 checks server-side).
        </Callout>
      </Card>

      {/* Create Bearer Token */}
      <Card className="p-5 space-y-3">
        <div>
          <h3 className="text-md font-semibold">Issue API &amp; MCP token</h3>
          <p className="text-sm text-ink-muted mt-0.5">
            The same Bearer token works for Connected Apps REST (
            <span className="font-mono-code text-ink">/api/ext/*</span>) and remote
            MCP (<span className="font-mono-code text-ink">/mcp</span>). Local stdio
            MCP does not need a token.
          </p>
        </div>
        {sampleMode && (
          <p className="text-sm text-warning">
            API &amp; MCP tokens belong to your real installation and cannot be created or changed
            in Sample Data mode.
          </p>
        )}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setErrMsg(null);
            try {
              const res = await onCreateMcpToken(
                tokenLabel,
                tokenExpiry === "" ? null : Number(tokenExpiry),
                tokenPanIds.length > 0 ? tokenPanIds : null,
                tokenPreset,
                presetHasSubmit ? autoApplyCas : false
              );
              setCreatedToken(res);
              setTokenLabel("");
              setTokenExpiry("365");
              setTokenPanIds([]);
              setTokenPreset("read_only");
              setAutoApplyCas(false);
            } catch (err) {
              setErrMsg(err instanceof Error ? err.message : "Failed to create token");
            }
          }}
          className="space-y-3"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="text"
              required
              disabled={sampleMode}
              value={tokenLabel}
              onChange={(e) => setTokenLabel(e.target.value)}
              placeholder="Client name (e.g. Laptop Claude Code)"
              className="flex-1 !w-auto !min-w-56"
            />
            <span className="inline-flex items-center gap-1.5 text-sm text-ink-muted">
              <span>Expires</span>
              {/* "never" stands in for the empty value, which means the token never expires. */}
              <Select
                label="Token expiry"
                className="!w-auto"
                disabled={sampleMode}
                value={tokenExpiry === "" ? "never" : tokenExpiry}
                onValueChange={(next) => setTokenExpiry(next === "never" ? "" : next)}
                options={[
                  { value: "30", label: "in 30 days" },
                  { value: "90", label: "in 90 days" },
                  { value: "365", label: "in 1 year" },
                  { value: "never", label: "never" },
                ]}
              />
            </span>
            <Button type="submit" variant="primary" disabled={sampleMode} icon={<Plus />}>
              Create token
            </Button>
          </div>

          <fieldset className="text-sm space-y-1.5" disabled={sampleMode}>
            <legend className="text-ink-muted font-semibold mb-1">
              Permission preset
            </legend>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              {PRESET_OPTIONS.map((opt) => (
                <label
                  key={opt.id}
                  className={`flex items-start gap-2 p-2.5 rounded-box border cursor-pointer ${
                    tokenPreset === opt.id
                      ? "border-accent bg-accent-soft"
                      : "border-rule"
                  }`}
                >
                  <input
                    type="radio"
                    name="mcp-token-preset"
                    value={opt.id}
                    checked={tokenPreset === opt.id}
                    onChange={() => setTokenPreset(opt.id)}
                    className="mt-0.5 accent-accent"
                  />
                  <div>
                    <div className="font-semibold text-ink">
                      {opt.label}{" "}
                      <span className="font-mono-code text-xs font-normal text-ink-muted">
                        ({opt.permissionsLabel})
                      </span>
                    </div>
                    <p className="text-xs text-ink-muted mt-0.5">
                      {opt.description}
                    </p>
                  </div>
                </label>
              ))}
            </div>
          </fieldset>

          {presetHasSubmit && (
            <div className="p-2.5 rounded-box border border-rule bg-surface">
              <Checkbox
                label="Auto-apply verified CAS PDFs (off by default)"
                description="Only applies when all 6 checks pass: core CAS PDF parser, password-protected PDF unlocked by a saved secret in Settings, all accounts already known with zero conflicts/duplicates/blocking warnings, every PAN in scope, active unpaused token, and (for email) DKIM verified by the email app from an aligned CAS issuer domain. Anything else waits in Inbox → To review."
                disabled={sampleMode}
                checked={autoApplyCas}
                onCheckedChange={setAutoApplyCas}
              />
            </div>
          )}

          <fieldset className="text-sm" disabled={sampleMode}>
            <legend className="text-ink-muted mb-1">
              Which PANs can this token read?{" "}
              {tokenPanIds.length === 0 ? (
                <span className="text-ink">All PANs</span>
              ) : (
                <span className="text-ink">
                  Only the {tokenPanIds.length} ticked below
                </span>
              )}
            </legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {pans.map((p) => (
                <Checkbox
                  key={p.pan_id}
                  label={`${maskPanText(p.label)} · ${maskPan(p.pan)}`}
                  disabled={sampleMode}
                  checked={tokenPanIds.includes(p.pan_id)}
                  onCheckedChange={(checked) =>
                    setTokenPanIds((prev) =>
                      checked ? [...prev, p.pan_id] : prev.filter((id) => id !== p.pan_id)
                    )
                  }
                />
              ))}
            </div>
            <p className="mt-1 text-ink-muted">
              Leave all unticked to allow every PAN. A limited token cannot see, or ask for, any
              other PAN in any tool.
            </p>
          </fieldset>
        </form>

        {createdToken && (
          <div
            ref={newTokenRef}
            role="group"
            aria-label="Your new token, shown once"
            tabIndex={-1}
            className="p-3.5 rounded-box border border-gain bg-gain-soft space-y-2"
          >
            <div className="flex items-center justify-between gap-2 text-sm font-semibold text-gain">
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4" />
                Copy your new API &amp; MCP Bearer token now (shown once):
              </span>
              <Button
                size="sm"
                onClick={() => copyText("tok", createdToken.token)}
                icon={
                  copiedKey === "tok" ? (
                    <Check className="text-gain" aria-hidden="true" />
                  ) : (
                    <Copy aria-hidden="true" />
                  )
                }
              >
                {copiedKey === "tok" ? "Copied" : "Copy"}
              </Button>
            </div>
            {copyFailedKey === "tok" && (
              <p role="status" className="text-xs text-warning">
                Couldn&apos;t copy automatically — select the token and copy it by hand.
              </p>
            )}
            <div className="font-mono-code text-base p-2.5 rounded-box bg-surface-raised border border-rule select-all break-all">
              {createdToken.token}
            </div>
            <div className="text-sm text-ink-muted">
              Permissions:{" "}
              <span className="font-mono-code text-ink">
                {formatPermissions(createdToken.permissions)}
              </span>
              .{" "}
              {createdToken.expires_at
                ? `Expires ${formatIstDate(createdToken.expires_at)}.`
                : "Never expires."}{" "}
              {createdToken.allowed_pans
                ? `Limited to ${createdToken.allowed_pans.map((p) => maskPanText(p.label)).join(", ")}.`
                : "Can read all PANs."}
            </div>
          </div>
        )}

        <div className="border border-rule rounded-box overflow-x-auto" tabIndex={0}>
          <table className="cv-ledger-table">
            <thead>
              <tr>
                <th>Label</th>
                <th>Prefix</th>
                <th>Permissions</th>
                <th>Auto-apply CAS</th>
                <th>App activity</th>
                <th>Expires</th>
                <th>PANs</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {mcpTokens.length === 0 ? (
                <tr>
                  <td colSpan={9} className="text-center py-4 text-ink-muted">
                    No API &amp; MCP tokens issued yet. Create one above for connected apps or
                    remote MCP clients.
                  </td>
                </tr>
              ) : (
                mcpTokens.map((t) => {
                  const isRevoked = Boolean(t.revoked_at);
                  const isExpired = !isRevoked && Boolean(t.expired);
                  const isPaused = !isRevoked && !isExpired && Boolean(t.paused_at);
                  const hasSubmit = (t.permissions ?? []).includes("submit");
                  const run = t.last_run;
                  const runErrors = run?.errors ?? [];
                  return (
                    <tr key={t.id}>
                      <td className="font-semibold">{t.label}</td>
                      <td className="font-mono-code text-sm">{t.token_prefix}…</td>
                      <td className="font-mono-code text-xs">
                        {formatPermissions(t.permissions)}
                      </td>
                      <td className="text-sm">
                        {hasSubmit && !isRevoked && !isExpired && onToggleAutoApplyCas ? (
                          <Switch
                            checked={Boolean(t.auto_apply_cas)}
                            disabled={sampleMode || busyTokenId === t.id}
                            label={t.auto_apply_cas ? "On" : "Off"}
                            aria-label={`Auto-apply CAS for ${t.label}`}
                            onCheckedChange={async (nextVal) => {
                              setErrMsg(null);
                              setBusyTokenId(t.id);
                              try {
                                await onToggleAutoApplyCas(t.id, nextVal);
                                setStatusMsg(
                                  `Auto-apply CAS ${nextVal ? "enabled" : "disabled"} for '${t.label}'.`
                                );
                              } catch (err) {
                                setErrMsg(
                                  err instanceof Error
                                    ? err.message
                                    : "Failed to update auto-apply setting"
                                );
                              } finally {
                                setBusyTokenId(null);
                              }
                            }}
                          />
                        ) : (
                          <span className="text-ink-muted">—</span>
                        )}
                      </td>
                      <td className="text-sm">
                        {run ? (
                          <div className="space-y-0.5">
                            <div title={formatIst(run.last_run_at)}>
                              {formatLastSeen(run.last_run_at)}
                            </div>
                            {run.coverage && (
                              <div className="text-xs text-ink-muted">
                                {run.coverage}
                              </div>
                            )}
                            {runErrors.length > 0 && (
                              <div className="text-xs text-warning font-medium">
                                {runErrors.length} error{runErrors.length === 1 ? "" : "s"}:{" "}
                                {runErrors.join("; ")}
                              </div>
                            )}
                          </div>
                        ) : t.last_used_at ? (
                          <span className="font-mono-figure text-sm">
                            {formatIst(t.last_used_at)}
                          </span>
                        ) : (
                          <span className="text-ink-muted">—</span>
                        )}
                      </td>
                      <td className="font-mono-figure text-sm">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>{t.expires_at ? formatIstDate(t.expires_at) : "No expiry"}</span>
                          {t.expiring_soon && !isRevoked && !isExpired && !isPaused && (
                            <Badge tone="warning">Expiring soon</Badge>
                          )}
                        </div>
                      </td>
                      <td className="text-sm">
                        {t.allowed_pans
                          ? t.allowed_pans.map((p) => maskPanText(p.label)).join(", ")
                          : "All PANs"}
                      </td>
                      <td>
                        {isRevoked ? (
                          <span className="text-ink-muted">Revoked</span>
                        ) : isExpired ? (
                          <span className="text-loss font-semibold">Expired</span>
                        ) : isPaused ? (
                          <span className="text-warning font-semibold">Paused</span>
                        ) : (
                          <span className="text-gain font-semibold">Active</span>
                        )}
                      </td>
                      <td>
                        {!isRevoked && (
                          <div className="flex flex-wrap items-center gap-2">
                            {!isExpired &&
                              (isPaused
                                ? onResumeMcpToken && (
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      icon={<Play />}
                                      disabled={sampleMode || busyTokenId === t.id}
                                      onClick={async () => {
                                        setErrMsg(null);
                                        setBusyTokenId(t.id);
                                        try {
                                          await onResumeMcpToken(t.id);
                                          setStatusMsg(`Resumed API & MCP token '${t.label}'.`);
                                        } catch (err) {
                                          setErrMsg(
                                            err instanceof Error
                                              ? err.message
                                              : "Failed to resume token"
                                          );
                                        } finally {
                                          setBusyTokenId(null);
                                        }
                                      }}
                                    >
                                      Resume
                                    </Button>
                                  )
                                : onPauseMcpToken && (
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      icon={<Pause />}
                                      disabled={sampleMode || busyTokenId === t.id}
                                      onClick={async () => {
                                        setErrMsg(null);
                                        setBusyTokenId(t.id);
                                        try {
                                          await onPauseMcpToken(t.id);
                                          setStatusMsg(`Paused API & MCP token '${t.label}'.`);
                                        } catch (err) {
                                          setErrMsg(
                                            err instanceof Error
                                              ? err.message
                                              : "Failed to pause token"
                                          );
                                        } finally {
                                          setBusyTokenId(null);
                                        }
                                      }}
                                    >
                                      Pause
                                    </Button>
                                  ))}
                            {confirmRevokeId === t.id ? (
                              <span className="inline-flex items-center gap-1.5 text-xs">
                                <Button
                                  variant="danger"
                                  size="sm"
                                  disabled={sampleMode}
                                  onClick={async () => {
                                    setErrMsg(null);
                                    try {
                                      await onRevokeMcpToken(t.id);
                                      setConfirmRevokeId(null);
                                      setStatusMsg(`Revoked API & MCP token '${t.label}'.`);
                                    } catch (err) {
                                      setErrMsg(
                                        err instanceof Error
                                          ? err.message
                                          : "Failed to revoke token"
                                      );
                                    }
                                  }}
                                >
                                  Revoke
                                </Button>
                                <Button variant="ghost" size="sm" onClick={() => setConfirmRevokeId(null)}>
                                  Cancel
                                </Button>
                              </span>
                            ) : (
                              <Button
                                variant="danger-quiet"
                                size="sm"
                                icon={<Trash2 />}
                                disabled={sampleMode}
                                onClick={() => setConfirmRevokeId(t.id)}
                              >
                                Revoke
                              </Button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <SettingsMcpConfig
        httpConfigSnippet={httpConfigSnippet}
        stdioConfigSnippet={stdioConfigSnippet}
        copiedKey={copiedKey}
        copyFailedKey={copyFailedKey}
        copyText={copyText}
      />
    </div>
  );
};
