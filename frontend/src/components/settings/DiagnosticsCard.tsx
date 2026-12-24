import { ChevronDown, ChevronRight, Download, FileText, RefreshCw } from "../ui/icons";
import React, { useCallback, useState } from "react";
import type { components } from "../../api/schema";
import { apiJson, dataModeHeaders } from "../../lib/api";
import { Button, Card } from "../ui";

type DiagnosticsResponse = components["schemas"]["DiagnosticsResponse"];

export const DiagnosticsCard: React.FC = () => {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [data, setData] = useState<DiagnosticsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchDiagnostics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiJson<DiagnosticsResponse>("/api/settings/diagnostics?lines=200");
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load diagnostics");
    } finally {
      setLoading(false);
    }
  }, []);

  const toggleLogs = async () => {
    if (expanded) {
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (!data) {
      await fetchDiagnostics();
    }
  };

  const downloadDiagnostics = async () => {
    setDownloading(true);
    setError(null);
    try {
      const res = await fetch("/api/settings/diagnostics/download?lines=1000", {
        method: "GET",
        headers: { ...dataModeHeaders() },
      });
      if (!res.ok) {
        let detail = `Download failed (${res.status})`;
        try {
          const body = await res.json();
          if (body?.detail) detail = String(body.detail);
        } catch {
          // ignore
        }
        throw new Error(detail);
      }
      const blob = await res.blob();
      const filename =
        res.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] ||
        "chavanni-diagnostics.txt";
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not download diagnostics");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Card className="p-5 space-y-3 text-base">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 max-w-2xl">
          <h2 className="text-md font-semibold flex items-center gap-1.5">
            <FileText className="w-4 h-4 text-accent" />
            <span>Diagnostics &amp; Logs</span>
          </h2>
          <p className="text-sm text-ink-muted leading-relaxed">
            Inspect recent server and scheduler logs or download a plain-text diagnostics report
            for troubleshooting. PANs, PRANs, tokens, cookies, passphrases, recovery keys, and
            home directory paths are automatically redacted.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            aria-expanded={expanded}
            onClick={toggleLogs}
          >
            {expanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
            <span>{expanded ? "Hide recent logs" : "View recent logs"}</span>
          </Button>
          <Button
            variant="primary"
            icon={<Download />}
            disabled={downloading}
            onClick={downloadDiagnostics}
          >
            {downloading ? "Preparing…" : "Download diagnostics (.txt)"}
          </Button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-box border border-error/50 bg-error-soft px-2.5 py-1.5 text-sm text-error break-words"
        >
          {error}
        </div>
      )}

      {expanded && (
        <div className="space-y-2.5 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-box border border-rule bg-surface-sunken px-3 py-2 text-xs text-ink-muted">
            {data ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  <strong className="text-ink">Chavanni</strong> v{data.app_version}
                </span>
                <span>
                  Schema v{data.schema_version}
                  {data.db_schema_version != null ? ` (DB v${data.db_schema_version})` : ""}
                </span>
                <span>Python {data.python_version}</span>
                <span>
                  {data.os} ({data.arch})
                </span>
                <span>Mode: {data.launch_mode}</span>
                <span>Source: {data.log_source_label}</span>
              </div>
            ) : (
              <span>{loading ? "Loading environment details…" : "Logs not loaded."}</span>
            )}
            <Button size="sm" icon={<RefreshCw className={loading ? "animate-spin" : undefined} />}
              disabled={loading}
              onClick={fetchDiagnostics}
            >
              {data ? "Refresh" : "Retry"}
            </Button>
          </div>

          <pre
            tabIndex={0}
            aria-label="Recent diagnostic logs"
            className="max-h-[300px] overflow-auto rounded-box border border-rule bg-surface-sunken p-3 font-mono-code text-xs leading-relaxed text-ink whitespace-pre-wrap break-words"
          >
            {loading && !data
              ? "Loading recent logs…"
              : data && data.lines.length > 0
              ? data.lines.join("\n")
              : "No recent log lines captured yet."}
          </pre>

          {data && (
            <div className="text-xs text-ink-muted">
              Showing {data.lines.length} of {data.total_available} available line
              {data.total_available === 1 ? "" : "s"}
              {data.truncated ? " (download diagnostics for up to 1,000 lines)" : ""}.
            </div>
          )}
        </div>
      )}
    </Card>
  );
};
