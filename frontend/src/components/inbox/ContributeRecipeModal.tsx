import React, { useState } from "react";
import { Download, ExternalLink } from "../ui/icons";
import { apiJson } from "../../lib/api";
import type { ContributeRecipeResponse, ContributedFormatContext } from "../../lib/inbox";
import { maskPanText } from "../../lib/pan";
import { Button, Callout, Dialog, Field, Input, buttonClass } from "../ui";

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
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Contribute this format"
      description={
        <>
          Generates a local <span className="font-mono-code">.toml</span> recipe and a 100% made-up
          sample file from the column headings and buy/sell words of{" "}
          <span className="font-semibold text-ink">{maskPanText(context.fileName)}</span>. Nothing is
          uploaded anywhere; you inspect every line before saving.
        </>
      }
      className="w-[min(42rem,calc(100vw-2rem))]"
    >
      <div className="space-y-4">
        <form onSubmit={handleGenerate} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Broker or platform">
              <Input
                type="text"
                required
                value={broker}
                onChange={(e) => setBroker(e.target.value)}
                placeholder="e.g. Groww, Kuvera, Angel One"
              />
            </Field>
            <Field label="Report name">
              <Input
                type="text"
                required
                value={reportName}
                onChange={(e) => setReportName(e.target.value)}
                placeholder="e.g. Stocks Order History"
              />
            </Field>
          </div>
          <Field label="Where to download it (optional)">
            <Input
              type="text"
              value={downloadHint}
              onChange={(e) => setDownloadHint(e.target.value)}
              placeholder="e.g. Reports → Stocks → Order History (CSV)"
            />
          </Field>

          {error && (
            <Callout tone="error">{error}</Callout>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              type="submit"
              disabled={busy}
            >
              {busy ? "Generating…" : result ? "Regenerate files" : "Generate recipe & sample"}
            </Button>
            <Button
              onClick={onClose}
            >
              Close
            </Button>
          </div>
        </form>

        {result && (
          <div className="space-y-3 pt-2 border-t border-rule">
            <div className="text-sm text-ink-muted">
              Review both files below before downloading. They hold your column headings and the
              usual broker words, but no names, accounts, PANs, dates or amounts from your rows.
            </div>
            <div>
              <div className="text-sm font-semibold mb-1 font-mono-code">
                {result.recipe_filename}
              </div>
              <pre
                tabIndex={0}
                aria-label="Generated recipe TOML"
                className="p-3 rounded-box border border-rule bg-surface text-xs font-mono-code overflow-auto max-h-56 whitespace-pre"
              >
                {result.recipe_toml}
              </pre>
            </div>
            <div>
              <div className="text-sm font-semibold mb-1 font-mono-code">
                {result.sample_filename} (synthetic sample preview)
              </div>
              <pre
                tabIndex={0}
                aria-label="Generated synthetic sample preview"
                className="p-3 rounded-box border border-rule bg-surface text-xs font-mono-code overflow-auto max-h-40 whitespace-pre"
              >
                {result.sample_preview_text}
              </pre>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                variant="primary"
                icon={<Download />}
                onClick={handleDownloadRecipe}
              >
                Download recipe (.toml)
              </Button>
              <Button
                icon={<Download />}
                onClick={handleDownloadSample}
              >
                Download sample
              </Button>
              <a
                href={result.issue_url}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClass()}
              >
                <ExternalLink aria-hidden="true" />
                <span>Open GitHub contribution form</span>
              </a>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
};
