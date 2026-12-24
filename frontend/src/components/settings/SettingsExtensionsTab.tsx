import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Eye,
  Play,
  Puzzle,
  Shield,
  Sliders,
  Trash2,
  Upload,
} from "../ui/icons";
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { components } from "../../api/schema";
import { apiJson, dataModeHeaders } from "../../lib/api";
import { ToggleSwitch } from "../common/ToggleSwitch";
import { PluginCardView } from "../overview/OverviewPluginCards";
import { BrokerRecipesCard } from "./BrokerRecipesCard";
import { Badge, Button, Callout, Card, Checkbox, Dialog, Input, NativeSelect } from "../ui";

type SettingsSummaryResponse = components["schemas"]["SettingsSummaryResponse"];
type PreferencesUpdateResponse = components["schemas"]["PreferencesUpdateResponse"];
type PluginDto = components["schemas"]["PluginDto"];
type PluginsListResponse = components["schemas"]["PluginsListResponse"];
type PluginPreviewResponse = components["schemas"]["PluginPreviewResponse"];
type PluginActionResponse = components["schemas"]["PluginActionResponse"];
type PluginGlobalToggleResponse = components["schemas"]["PluginGlobalToggleResponse"];

export interface JobRunResultPayload {
  job_name: string;
  status: string;
  summary: Record<string, unknown>;
}

export interface SettingsExtensionsTabProps {
  summary: SettingsSummaryResponse | null;
  sampleMode: boolean;
  privacy?: boolean;
  onUpdatePreferences: (
    prefs: Record<string, string>,
    confirmBackupSecondDir?: boolean
  ) => Promise<PreferencesUpdateResponse>;
  onRunJob: (jobName: string) => Promise<JobRunResultPayload | void>;
  onOpenMcpTab: () => void;
  onRefresh?: () => Promise<void>;
  setErrMsg: (msg: string | null) => void;
  setStatusMsg: (msg: string | null) => void;
}

function formatProposerOutcome(res: JobRunResultPayload | void): {
  isError: boolean;
  message: string;
} {
  if (!res || !res.summary || typeof res.summary !== "object") {
    return { isError: false, message: "Built-in corporate-action proposer finished." };
  }
  const s = res.summary;
  if (s.skipped === true) {
    return {
      isError: false,
      message:
        typeof s.reason === "string" && s.reason
          ? s.reason
          : "Built-in corporate-action proposer is off.",
    };
  }
  const scanned = typeof s.feed_rows_scanned === "number" ? s.feed_rows_scanned : 0;
  const hasCreatedCounts =
    typeof s.proposals_created === "number" || typeof s.notices_created === "number";
  const proposals = hasCreatedCounts
    ? typeof s.proposals_created === "number"
      ? s.proposals_created
      : 0
    : typeof s.proposals_submitted === "number"
    ? s.proposals_submitted
    : 0;
  const notices = hasCreatedCounts
    ? typeof s.notices_created === "number"
      ? s.notices_created
      : 0
    : typeof s.notices_submitted === "number"
    ? s.notices_submitted
    : 0;
  const alreadyInInbox =
    (typeof s.proposals_deduplicated === "number" ? s.proposals_deduplicated : 0) +
    (typeof s.notices_deduplicated === "number" ? s.notices_deduplicated : 0);
  const syncSkipped = s.sync_skipped === true;
  const syncOk = s.sync_ok;
  const syncError = typeof s.sync_error === "string" && s.sync_error ? s.sync_error : null;

  const proposalLabel = `${proposals} proposal${proposals === 1 ? "" : "s"}`;
  const noticeLabel = `${notices} notice${notices === 1 ? "" : "s"}`;
  const rowLabel = `${scanned} corporate-action row${scanned === 1 ? "" : "s"}`;
  const localRowLabel = `${scanned} local corporate-action row${scanned === 1 ? "" : "s"}`;
  const alreadySuffix = alreadyInInbox > 0 ? ` (${alreadyInInbox} already in Inbox)` : "";
  const countSentence =
    proposals > 0 || notices > 0
      ? `: ${proposalLabel} and ${noticeLabel} added to Inbox${alreadySuffix}.`
      : alreadyInInbox > 0
      ? ` — no new corporate actions added (${alreadyInInbox} already in Inbox).`
      : " — no matching corporate actions found for your holdings.";

  if (syncSkipped) {
    if (scanned === 0 && proposals === 0 && notices === 0 && alreadyInInbox === 0) {
      return {
        isError: false,
        message:
          "Corporate-action data sync is off (0 rows scanned). Turn on Corporate-action data sync in Settings → Sync & Backups to fetch NSE/BSE notices.",
      };
    }
    return {
      isError: false,
      message: `Corporate-action data sync is off. Scanned ${localRowLabel}${countSentence}`,
    };
  }

  if (syncOk === false) {
    const errPart = syncError ? ` (${syncError})` : "";
    return {
      isError: true,
      message: `Corporate-action sync had an error${errPart}. Scanned ${rowLabel}${countSentence}`,
    };
  }

  return {
    isError: false,
    message: `Scanned ${rowLabel}${countSentence}`,
  };
}

export const SettingsExtensionsTab: React.FC<SettingsExtensionsTabProps> = ({
  summary,
  sampleMode,
  privacy = false,
  onUpdatePreferences,
  onRunJob,
  onOpenMcpTab,
  onRefresh,
  setErrMsg,
  setStatusMsg,
}) => {
  const [proposerBusy, setProposerBusy] = useState(false);
  const [pluginsEnabled, setPluginsEnabled] = useState(true);
  const [plugins, setPlugins] = useState<PluginDto[]>([]);
  const [loadingPlugins, setLoadingPlugins] = useState(true);
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);
  const [globalBusy, setGlobalBusy] = useState(false);
  const [uploading, setUploading] = useState(false);

  // Settings form expansion & draft values per plugin.
  const [openSettingsId, setOpenSettingsId] = useState<string | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<
    Record<string, Record<string, string | number | boolean>>
  >({});

  // Logs drawer expansion per plugin.
  const [openLogsId, setOpenLogsId] = useState<string | null>(null);

  // Preview / Enable consent modal state.
  const [modalPlugin, setModalPlugin] = useState<PluginDto | null>(null);
  const [modalMode, setModalMode] = useState<"preview" | "enable">("preview");
  const [previewData, setPreviewData] = useState<PluginPreviewResponse | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewErr, setPreviewErr] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const proposerEnabled =
    (summary?.preferences?.builtin_ca_proposer_enabled ?? "true") !== "false";
  const coverage = summary?.corporate_action_coverage ?? null;

  const loadPlugins = useCallback(async () => {
    try {
      const res = await apiJson<PluginsListResponse>("/api/extensions/plugins");
      setPluginsEnabled(res.plugins_enabled);
      setPlugins(res.plugins);
      setSettingsDraft((prev) => {
        const next = { ...prev };
        for (const p of res.plugins) {
          next[p.id] = { ...(p.settings_values as Record<string, string | number | boolean>) };
        }
        return next;
      });
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Failed to load plugins");
    } finally {
      setLoadingPlugins(false);
    }
  }, [setErrMsg]);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  const runPreview = async (plugin: PluginDto, mode: "preview" | "enable") => {
    setModalPlugin(plugin);
    setModalMode(mode);
    setPreviewData(null);
    setPreviewErr(null);
    setPreviewBusy(true);
    try {
      const res = await apiJson<PluginPreviewResponse>(
        `/api/extensions/plugins/${encodeURIComponent(plugin.id)}/preview`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ settings: settingsDraft[plugin.id] ?? null }),
        }
      );
      setPreviewData(res);
    } catch (err) {
      setPreviewErr(err instanceof Error ? err.message : "Preview failed");
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleGlobalToggle = async (next: boolean) => {
    setGlobalBusy(true);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiJson<PluginGlobalToggleResponse>("/api/extensions/plugins/global", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      setPluginsEnabled(res.plugins_enabled);
      setStatusMsg(
        res.plugins_enabled
          ? "Sandboxed WASM plugins turned on."
          : "All WASM plugins turned off. Overview plugin cards are hidden and scheduled runs are paused."
      );
      await onRefresh?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Failed to update plugin switch");
    } finally {
      setGlobalBusy(false);
    }
  };

  const handleTogglePlugin = async (plugin: PluginDto, next: boolean) => {
    if (next && !plugin.enabled) {
      // Open consent + preview modal before enabling a plugin.
      setModalPlugin(plugin);
      setModalMode("enable");
      setPreviewData(null);
      setPreviewErr(null);
      return;
    }
    setBusyPluginId(plugin.id);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiJson<PluginActionResponse>(
        `/api/extensions/plugins/${encodeURIComponent(plugin.id)}/toggle`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: next }),
        }
      );
      setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? res.plugin : p)));
      setStatusMsg(
        next ? `${plugin.name} enabled.` : `${plugin.name} turned off and its cards removed.`
      );
      await onRefresh?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : `Failed to update ${plugin.name}`);
    } finally {
      setBusyPluginId(null);
    }
  };

  const confirmEnablePlugin = async (plugin: PluginDto) => {
    setBusyPluginId(plugin.id);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiJson<PluginActionResponse>(
        `/api/extensions/plugins/${encodeURIComponent(plugin.id)}/toggle`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: true }),
        }
      );
      setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? res.plugin : p)));
      setModalPlugin(null);
      // Clear busy in the same render, so focus can return to the plugin's switch.
      setBusyPluginId(null);
      if (res.run == null) {
        setStatusMsg(`${plugin.name} enabled (paused while global plugins switch is off).`);
      } else if (!res.run.ok && !res.run.skipped) {
        setErrMsg(`${plugin.name} enabled, but the initial run failed: ${res.run.error ?? "error"}`);
      } else {
        setStatusMsg(`${plugin.name} enabled and ran successfully.`);
      }
      await onRefresh?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : `Failed to enable ${plugin.name}`);
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleRunNow = async (plugin: PluginDto) => {
    setBusyPluginId(plugin.id);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiJson<PluginActionResponse>(
        `/api/extensions/plugins/${encodeURIComponent(plugin.id)}/run`,
        { method: "POST" }
      );
      setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? res.plugin : p)));
      if (res.run && !res.run.ok) {
        setErrMsg(`${plugin.name} run failed: ${res.run.error ?? "error"}`);
      } else {
        setStatusMsg(
          `${plugin.name} finished in ${res.run?.duration_ms ?? 0} ms (${res.run?.cards_count ?? 0} card).`
        );
      }
      await onRefresh?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : `Failed to run ${plugin.name}`);
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleSaveSettings = async (plugin: PluginDto) => {
    setBusyPluginId(plugin.id);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiJson<PluginActionResponse>(
        `/api/extensions/plugins/${encodeURIComponent(plugin.id)}/settings`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ settings: settingsDraft[plugin.id] ?? {} }),
        }
      );
      setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? res.plugin : p)));
      setSettingsDraft((prev) => ({
        ...prev,
        [plugin.id]: { ...(res.plugin.settings_values as Record<string, string | number | boolean>) },
      }));
      if (res.run && !res.run.ok && !res.run.skipped) {
        setErrMsg(
          `Saved ${plugin.name} settings, but refreshing the Overview card failed: ${res.run.error ?? "error"}`
        );
      } else if (res.run && res.run.ok && !res.run.skipped) {
        setStatusMsg(`Saved ${plugin.name} settings and refreshed Overview card.`);
      } else if (!plugin.enabled) {
        setStatusMsg(`Saved ${plugin.name} settings. Enable the plugin to show its Overview card.`);
      } else if (!pluginsEnabled) {
        setStatusMsg(`Saved ${plugin.name} settings. Turn on Plugins to refresh the Overview card.`);
      } else {
        setStatusMsg(`Saved ${plugin.name} settings.`);
      }
      await onRefresh?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : `Failed to save ${plugin.name} settings`);
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleUploadZip = async (file: File) => {
    setUploading(true);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/extensions/plugins/upload", {
        method: "POST",
        headers: dataModeHeaders(),
        body: form,
        credentials: "same-origin",
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof payload?.detail === "string" ? payload.detail : `Upload failed (${res.status})`);
      }
      const installed = payload as PluginDto;
      setStatusMsg(
        `Installed "${installed.name}" (Unverified). Preview it on sample data before turning it on.`
      );
      await loadPlugins();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Failed to install plugin ZIP");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleRemovePlugin = async (plugin: PluginDto) => {
    setBusyPluginId(plugin.id);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      await apiJson<{ removed: string }>(
        `/api/extensions/plugins/${encodeURIComponent(plugin.id)}`,
        { method: "DELETE" }
      );
      setPlugins((prev) => prev.filter((p) => p.id !== plugin.id));
      setStatusMsg(`Removed "${plugin.name}".`);
      await onRefresh?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : `Failed to remove ${plugin.name}`);
    } finally {
      setBusyPluginId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* 1. Global WASM Plugin Kill Switch */}
      <Card className="p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-accent" aria-hidden="true" />
              <h2 className="text-md font-semibold">Sandboxed WASM plugins</h2>
            </div>
            <p className="text-sm text-ink-muted leading-relaxed">
              Plugins run offline inside an isolated WebAssembly sandbox with no network,
              filesystem, or secret access. Every plugin starts switched off — preview it on
              sample data before enabling.{" "}
              <a
                href="https://github.com/shantanugoel/chavanni/blob/main/docs/extending/wasm-plugins.md"
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-accent"
              >
                How to build a plugin
              </a>
            </p>
          </div>
          <div data-testid="plugins-global-toggle">
            <ToggleSwitch
              checked={pluginsEnabled}
              disabled={globalBusy}
              label={pluginsEnabled ? "Plugins on" : "All plugins off"}
              ariaLabel="Enable sandboxed WASM plugins"
              onChange={(next) => void handleGlobalToggle(next)}
            />
          </div>
        </div>

        {!pluginsEnabled && (
          <div
            data-testid="plugins-global-off-banner"
            className="flex items-start gap-2 p-3 rounded-box border border-warning/60 bg-warning-soft text-sm text-ink"
          >
            <AlertTriangle
              className="w-4 h-4 text-warning shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <span>
              All plugins are turned off. Plugin cards are hidden from Overview and scheduled runs
              are paused without erasing your plugin settings.
            </span>
          </div>
        )}
      </Card>

      {/* 2. Sandboxed Plugins List + Local .zip Upload */}
      <section className="space-y-3" aria-label="Installed WASM plugins">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-md font-semibold text-ink">
            Available plugins
          </h3>
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip"
              data-testid="plugin-zip-upload"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleUploadZip(file);
              }}
            />
            <Button
              icon={<Upload />}
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploading ? "Installing…" : "Install local plugin (.zip)"}
            </Button>
          </div>
        </div>

        {loadingPlugins ? (
          <Card className="p-5 text-sm text-ink-muted">
            Loading plugins…
          </Card>
        ) : (
          <div className="space-y-3">
            {plugins.map((plugin) => {
              const isBusy = busyPluginId === plugin.id;
              const settingsOpen = openSettingsId === plugin.id;
              const logsOpen = openLogsId === plugin.id;
              const draft = settingsDraft[plugin.id] ?? {};

              return (
                <Card
                  key={plugin.id}
                  data-testid={`plugin-row-${plugin.id}`}
                  className="p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1 max-w-2xl">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-md font-semibold text-ink">
                          {plugin.name}
                        </h4>
                        <span className="text-xs font-mono-code text-ink-muted">
                          v{plugin.version}
                        </span>
                        {plugin.source === "bundled" ? (
                          <Badge>
                            Bundled
                          </Badge>
                        ) : (
                          <Badge tone="warning">
                            Unverified
                          </Badge>
                        )}
                        <Badge tone={plugin.status === "active" ? "gain" : plugin.status === "paused" ? "warning" : "neutral"}>
                          {plugin.status === "active"
                            ? "Active"
                            : plugin.status === "paused"
                            ? "Paused"
                            : "Off"}
                        </Badge>
                      </div>
                      <p className="text-sm text-ink-muted leading-relaxed">
                        {plugin.description}
                      </p>
                      <ul className="pt-1 space-y-0.5 text-xs text-ink-muted list-disc pl-4">
                        {plugin.permissions_summary.map((line, idx) => (
                          <li key={idx}>{line}</li>
                        ))}
                      </ul>
                    </div>

                    <div data-testid={`plugin-toggle-${plugin.id}`}>
                      <ToggleSwitch
                        checked={plugin.enabled}
                        disabled={isBusy}
                        label={plugin.enabled ? "On" : "Off"}
                        ariaLabel={`Toggle ${plugin.name} plugin`}
                        onChange={(next) => void handleTogglePlugin(plugin, next)}
                      />
                    </div>
                  </div>

                  {plugin.status === "paused" && plugin.pause_reason && (
                    <div className="flex items-start gap-2 p-2.5 rounded-box border border-warning/60 bg-warning-soft text-sm text-ink">
                      <AlertTriangle
                        className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <span>
                        {plugin.pause_reason === "restored_from_backup"
                          ? "Paused automatically after a backup restore. Review and click Resume & run to re-enable."
                          : plugin.pause_reason}
                      </span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      size="sm"
                      icon={<Eye />}
                      disabled={isBusy}
                      onClick={() => void runPreview(plugin, "preview")}
                    >
                      Preview on sample data
                    </Button>

                    {plugin.enabled && (
                      <Button
                        size="sm"
                        icon={<Play />}
                        disabled={isBusy || !pluginsEnabled}
                        onClick={() => void handleRunNow(plugin)}
                      >

                          {isBusy
                            ? "Running…"
                            : plugin.status === "paused"
                            ? "Resume & run"
                            : "Run now"}
                        
</Button>
                    )}

                    {plugin.settings_schema.length > 0 && (
                      <Button
                        size="sm"
                        onClick={() =>
                          setOpenSettingsId(settingsOpen ? null : plugin.id)
                        }
                      >
                        <Sliders className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Settings</span>
                        {settingsOpen ? (
                          <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                      </Button>
                    )}

                    <Button
                      size="sm"
                      onClick={() => setOpenLogsId(logsOpen ? null : plugin.id)}
                    >
                      <span>Last run &amp; logs</span>
                      {logsOpen ? (
                        <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </Button>

                    {plugin.source === "unverified" && (
                      <Button
                        variant="danger-quiet"
                        size="sm"
                        icon={<Trash2 />}
                        className="ml-auto"
                        disabled={isBusy}
                        onClick={() => void handleRemovePlugin(plugin)}
                      >
                        Remove
                      </Button>
                    )}
                  </div>

                  {settingsOpen && plugin.settings_schema.length > 0 && (
                    <div
                      data-testid={`plugin-settings-${plugin.id}`}
                      className="p-4 rounded-box border border-rule bg-surface space-y-3"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {plugin.settings_schema.map((spec) => {
                          const inputId = `plugin-${plugin.id}-${spec.key}`;
                          const val = draft[spec.key] ?? spec.default;
                          return (
                            <div key={spec.key} className="space-y-1">
                              {spec.type !== "boolean" && (
                                <label
                                  htmlFor={inputId}
                                  className="block text-sm font-semibold text-ink"
                                >
                                  {spec.label}
                                </label>
                              )}
                              {spec.type === "boolean" ? (
                                <Checkbox
                                  label={spec.label}
                                  checked={Boolean(val)}
                                  onCheckedChange={(checked) =>
                                    setSettingsDraft((prev) => ({
                                      ...prev,
                                      [plugin.id]: {
                                        ...(prev[plugin.id] ?? {}),
                                        [spec.key]: checked,
                                      },
                                    }))}
                                />
                              ) : spec.type === "select" ? (
                                <NativeSelect
                                  id={inputId}
                                  value={String(val)}
                                  onChange={(e) =>
                                    setSettingsDraft((prev) => ({
                                      ...prev,
                                      [plugin.id]: {
                                        ...(prev[plugin.id] ?? {}),
                                        [spec.key]: e.target.value,
                                      },
                                    }))
                                  }
                                >
                                  {(spec.options ?? []).map((opt) => (
                                    <option key={opt} value={opt}>
                                      {opt}
                                    </option>
                                  ))}
                                </NativeSelect>
                              ) : (
                                <Input
                                  id={inputId}
                                  type={spec.type === "string" ? "text" : "number"}
                                  step={spec.type === "decimal" ? "any" : "1"}
                                  min={spec.min != null ? String(spec.min) : undefined}
                                  max={spec.max != null ? String(spec.max) : undefined}
                                  maxLength={spec.max_length ?? undefined}
                                  value={String(val)}
                                  onChange={(e) =>
                                    setSettingsDraft((prev) => ({
                                      ...prev,
                                      [plugin.id]: {
                                        ...(prev[plugin.id] ?? {}),
                                        [spec.key]:
                                          spec.type === "integer"
                                            ? e.target.value === ""
                                              ? ""
                                              : Number(e.target.value)
                                            : e.target.value,
                                      },
                                    }))
                                  }
                                />
                              )}
                              {spec.help && (
                                <p className="text-xs text-ink-muted">
                                  {spec.help}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      <div className="flex justify-end">
                        <Button
                          variant="primary"
                          disabled={isBusy}
                          onClick={() => void handleSaveSettings(plugin)}
                        >
                          {isBusy ? "Saving…" : "Save settings"}
                        </Button>
                      </div>
                    </div>
                  )}

                  {logsOpen && (
                    <div className="p-3 rounded-box border border-rule bg-surface text-sm space-y-2">
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-ink-muted">
                        <span>
                          Last run:{" "}
                          <strong className="text-ink">
                            {plugin.last_run_at ?? "Never"}
                          </strong>
                        </span>
                        {plugin.last_run_duration_ms != null && (
                          <span>
                            Duration:{" "}
                            <strong className="text-ink">
                              {plugin.last_run_duration_ms} ms
                            </strong>
                          </span>
                        )}
                        {plugin.last_run_fuel != null && (
                          <span>
                            Fuel:{" "}
                            <strong className="text-ink">
                              {plugin.last_run_fuel.toLocaleString()}
                            </strong>
                          </span>
                        )}
                      </div>
                      {plugin.last_error && (
                        <div className="text-error font-mono-code text-xs">
                          Error: {plugin.last_error}
                        </div>
                      )}
                      {plugin.last_logs && plugin.last_logs.length > 0 ? (
                        <pre className="p-2 rounded-box bg-surface-sunken text-xs font-mono-code overflow-x-auto whitespace-pre-wrap">
                          {plugin.last_logs.join("\n")}
                        </pre>
                      ) : (
                        <div className="text-xs text-ink-muted">
                          No logs recorded yet.
                        </div>
                      )}
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. Built-in Extensions (Corporate-action proposer) */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <div className="flex items-center gap-2">
              <Puzzle className="w-4 h-4 text-accent" aria-hidden="true" />
              <h2 className="text-md font-semibold">Corporate-action proposer</h2>
              <Badge>
                Built-in
              </Badge>
            </div>
            <p className="text-sm text-ink-muted leading-relaxed">
              Reads downloaded NSE corporate-action files and BSE-only bhavcopy data to propose
              splits, bonuses, ISIN changes, and &ldquo;Needs details&rdquo; notices in{" "}
              <strong>Inbox → Review</strong>. Every proposal waits for your approval and never
              edits your ledger on its own.
            </p>
          </div>
          <ToggleSwitch
            checked={proposerEnabled}
            label={proposerEnabled ? "On" : "Off"}
            ariaLabel="Built-in corporate-action proposer"
            onChange={async (next) => {
              setErrMsg(null);
              setStatusMsg(null);
              try {
                await onUpdatePreferences({
                  builtin_ca_proposer_enabled: next ? "true" : "false",
                });
                setStatusMsg(
                  next
                    ? "Built-in corporate-action proposer turned on."
                    : "Built-in corporate-action proposer turned off. Waiting items, applied actions, and core exchange data sync are unaffected."
                );
              } catch (err) {
                setErrMsg(err instanceof Error ? err.message : "Failed to update proposer setting");
              }
            }}
          />
        </div>

        {coverage && (
          <div
            data-testid="ca-coverage-summary"
            className="p-3 rounded-box border border-rule bg-surface text-sm space-y-1"
          >
            <div className="font-semibold text-ink">{coverage.summary_text}</div>
            <div className="text-xs text-ink-muted">
              Core exchange data sync is{" "}
              <strong>{coverage.sync_enabled ? "enabled" : "off"}</strong> in{" "}
              <strong>Settings → Sync &amp; Backups</strong>.
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            icon={<Play />}
            disabled={proposerBusy || sampleMode || !proposerEnabled}
            title={
              sampleMode
                ? "Not available with sample data"
                : !proposerEnabled
                ? "Turn the built-in proposer on first"
                : undefined
            }
            onClick={async () => {
              setProposerBusy(true);
              setErrMsg(null);
              setStatusMsg(null);
              try {
                const res = await onRunJob("propose-corporate-actions");
                const outcome = formatProposerOutcome(res);
                if (outcome.isError) {
                  setErrMsg(outcome.message);
                } else {
                  setStatusMsg(outcome.message);
                }
              } catch (err) {
                setErrMsg(err instanceof Error ? err.message : "Proposer run failed");
              } finally {
                setProposerBusy(false);
              }
            }}
          >
            {proposerBusy ? "Running…" : "Run proposer now"}
          </Button>

          <Button
            variant="link"
            size="sm"
            onClick={onOpenMcpTab}
          >
            Replace with an AI agent in Connected apps &amp; AI →
          </Button>
        </div>
      </Card>

      {/* 4. Broker Recipes */}
      <BrokerRecipesCard onMessage={(m) => { setErrMsg(null); setStatusMsg(m); }} />

      {/* Preview / Enable Consent Dialog */}
      {modalPlugin && (
        <Dialog
          open
          onOpenChange={(next) => {
            if (!next) setModalPlugin(null);
          }}
          title={
            modalMode === "enable"
              ? `Enable ${modalPlugin.name}?`
              : `Sample preview · ${modalPlugin.name}`
          }
          description={
            <>
              {modalMode === "enable"
                ? "Once enabled, it runs on your real holdings, now and every day. The preview here uses sample data."
                : "Runs on sample data. Your real portfolio is not read."}
              {modalPlugin.source === "unverified" && (
                <span className="mt-1 block font-semibold text-warning">
                  Unverified: Chavanni has not checked this plugin. Enable it only if you trust who made it.
                </span>
              )}
            </>
          }
          className="w-[min(42rem,calc(100vw-2rem))]"
          footer={
            <>
              <Button
                onClick={() => setModalPlugin(null)}
              >
                Close
              </Button>
              <Button
                icon={<Eye />}
                disabled={previewBusy}
                onClick={() => void runPreview(modalPlugin, modalMode)}
              >
                {previewData ? "Re-run sample preview" : "Preview on sample data"}
              </Button>

              {modalMode === "enable" && (
                <Button
                  variant="primary"
                  disabled={busyPluginId === modalPlugin.id}
                  onClick={() => void confirmEnablePlugin(modalPlugin)}
                >
                  {busyPluginId === modalPlugin.id ? "Enabling…" : "Enable & run now"}
                </Button>
              )}
            </>
          }
        >
          <div className="space-y-4">
            <div className="p-3 rounded-box border border-rule bg-surface space-y-1">
              <div className="text-sm font-semibold text-ink">
                Permissions
              </div>
              <ul className="space-y-0.5 text-sm text-ink-muted list-disc pl-4">
                {modalPlugin.permissions_summary.map((line, idx) => (
                  <li key={idx}>{line}</li>
                ))}
              </ul>
            </div>

            {previewBusy && (
              <div className="p-4 text-sm text-ink-muted">
                Running plugin in isolated sandbox…
              </div>
            )}
            {previewErr && (
              <Callout tone="error">
                {previewErr}
              </Callout>
            )}
            {previewData && (
              <div className="space-y-3" data-testid="plugin-preview-output">
                <div className="text-xs text-ink-muted">
                  Sample date {previewData.run_date} · {previewData.duration_ms} ms ·{" "}
                  {previewData.fuel_consumed.toLocaleString()} fuel
                </div>
                {previewData.cards.map((card) => (
                  <PluginCardView
                    key={card.key}
                    card={card}
                    privacy={privacy}
                    pluginName={modalPlugin.name}
                    pluginSource={modalPlugin.source}
                  />
                ))}
                {previewData.alerts.length > 0 && (
                  <div className="p-3 rounded-box border border-rule bg-surface text-sm">
                    <strong>Sample alerts ({previewData.alerts.length}):</strong>{" "}
                    {previewData.alerts.map((a) => String(a.title ?? "")).join("; ")}
                  </div>
                )}
              </div>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
};
