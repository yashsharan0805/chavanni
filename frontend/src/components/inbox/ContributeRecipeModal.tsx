import React, { useRef, useState } from "react";
import { Download, ExternalLink, X } from "lucide-react";
import { apiJson } from "../../lib/api";
import type { ContributeRecipeResponse, ContributedFormatContext } from "../../lib/inbox";
import { maskPanText } from "../../lib/pan";
import { useFocusTrap } from "../../hooks/useFocusTrap";

function downloadBlob(filename: string, data: BlobPart, mimeType: string) {
  const blob = new Blob([data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export const ContributeRecipeModal: React.FC<{
  context: ContributedFormatContext;
  onClose: () => void;
}> = ({ context, onClose }) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(true, dialogRef, onClose);

  const [broker, setBroker] = useState("");
  const [reportName, setReportName] = useState("");
  const [downloadHint, setDownloadHint] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ContributeRecipeResponse | null>(null);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!broker.trim() || !reportName.trim()) {
      setError("Enter both the broker name and report name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiJson<ContributeRecipeResponse>(
        `/api/imports/${context.importFileId}/contribute-recipe`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            broker: broker.trim(),
            report_name: reportName.trim(),
            download_hint: downloadHint.trim(),
          }),
        }
      );
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate recipe");
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadRecipe = () => {
    if (!result) return;
    downloadBlob(result.recipe_filename, result.recipe_toml, "text/plain; charset=utf-8");
  };

  const handleDownloadSample = () => {
    if (!result) return;
    const sampleBytes = base64ToBytes(result.sample_base64);
    downloadBlob(result.sample_filename, sampleBytes, result.sample_mime_type);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="contribute-recipe-title"
        className="cv-card w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4 bg-[var(--cv-surface-raised)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--cv-rule)] pb-3">
          <div>
            <h2 id="contribute-recipe-title" className="text-[16px] font-semibold">
              Contribute this format
            </h2>
            <p className="text-[12px] text-[var(--cv-ink-muted)] mt-0.5">
              Generates a local <span className="font-mono-code">.toml</span> recipe and a
              100% made-up sample file from your column headings for{" "}
              <span className="font-semibold text-[var(--cv-ink)]">
                {maskPanText(context.fileName)}
              </span>.
              Nothing is uploaded anywhere; you inspect every line before saving.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close contribute format dialog"
            className="inline-flex items-center justify-center min-w-6 min-h-6 p-1 text-[var(--cv-ink-muted)] hover:text-[var(--cv-ink)]"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleGenerate} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="text-[12px] font-semibold text-[var(--cv-ink)]">
                Broker or platform
              </span>
              <input
                type="text"
                required
                value={broker}
                onChange={(e) => setBroker(e.target.value)}
                placeholder="e.g. Groww, Kuvera, Angel One"
                className="mt-1 w-full px-2.5 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[13px]"
              />
            </label>
            <label className="block">
              <span className="text-[12px] font-semibold text-[var(--cv-ink)]">Report name</span>
              <input
                type="text"
                required
                value={reportName}
                onChange={(e) => setReportName(e.target.value)}
                placeholder="e.g. Stocks Order History"
                className="mt-1 w-full px-2.5 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[13px]"
              />
            </label>
          </div>
          <label className="block">
            <span className="text-[12px] font-semibold text-[var(--cv-ink-muted)]">
              Where to download it (optional)
            </span>
            <input
              type="text"
              value={downloadHint}
              onChange={(e) => setDownloadHint(e.target.value)}
              placeholder="e.g. Reports → Stocks → Order History (CSV)"
              className="mt-1 w-full px-2.5 py-1.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[13px]"
            />
          </label>

          {error && (
            <div
              role="alert"
              className="p-2.5 rounded-[2px] border border-[var(--cv-error)] bg-[var(--cv-error-soft)] text-[var(--cv-error)] text-[12px]"
            >
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={busy}
              className="px-3.5 py-1.5 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] text-[12px] font-semibold disabled:opacity-50"
            >
              {busy ? "Generating…" : result ? "Regenerate files" : "Generate recipe & sample"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12px] font-semibold"
            >
              Close
            </button>
          </div>
        </form>

        {result && (
          <div className="space-y-3 pt-2 border-t border-[var(--cv-rule)]">
            <div className="text-[12px] text-[var(--cv-ink-muted)]">
              Review both files below before downloading. No real names, accounts, PANs, dates, or
              amounts from your statement are included.
            </div>
            <div>
              <div className="text-[12px] font-semibold mb-1 font-mono-code">
                {result.recipe_filename}
              </div>
              <pre
                tabIndex={0}
                aria-label="Generated recipe TOML"
                className="p-3 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[11px] font-mono-code overflow-auto max-h-56 whitespace-pre"
              >
                {result.recipe_toml}
              </pre>
            </div>
            <div>
              <div className="text-[12px] font-semibold mb-1 font-mono-code">
                {result.sample_filename} (synthetic sample preview)
              </div>
              <pre
                tabIndex={0}
                aria-label="Generated synthetic sample preview"
                className="p-3 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] text-[11px] font-mono-code overflow-auto max-h-40 whitespace-pre"
              >
                {result.sample_preview_text}
              </pre>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleDownloadRecipe}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] text-[12px] font-semibold"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Download recipe (.toml)</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadSample}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12px] font-semibold hover:border-[var(--cv-accent)]"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Download sample</span>
              </button>
              <a
                href={result.issue_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12px] font-semibold hover:border-[var(--cv-accent)]"
              >
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Open GitHub contribution form</span>
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
