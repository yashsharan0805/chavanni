import { ArrowUpRight, Database, FileText, HardDrive, Plus, Upload } from "lucide-react";
import React from "react";
import type { components } from "../../api/schema";
import type { OverviewNavigate } from "../../lib/overview";

type OverviewResponse = components["schemas"]["OverviewResponse"];

export const OverviewOnboarding: React.FC<{
  data: OverviewResponse;
  syncing: boolean;
  launchMode?: "start" | "web";
  onOpenBackups?: () => void;
  onNavigate: OverviewNavigate;
  onOpenManual: () => void;
  onSyncAll: () => void;
  onEnterSample: () => Promise<void> | void;
}> = ({
  data,
  launchMode = "web",
  onOpenBackups,
  onNavigate,
  onOpenManual,
  onEnterSample,
}) => (
  <div className="space-y-6 max-w-5xl">
    <div className="cv-card p-6 sm:p-8 space-y-3">
      <div className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[var(--cv-accent-soft)] text-[var(--cv-accent)] text-[11px] font-semibold uppercase tracking-wider">
        {data.scope_label} · Getting Started
      </div>
      <h1 className="font-serif-display text-[28px] sm:text-[32px] leading-tight text-[var(--cv-ink)]">
        Start with your statements, or explore sample data
      </h1>
      <p className="text-[14px] text-[var(--cv-ink-muted)] max-w-3xl leading-relaxed">
        Your ledger lives on this computer. Import a statement, or explore with sample data first.
      </p>
    </div>

    <div className="grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-4">
      <section className="cv-card p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-[2px] bg-[var(--cv-accent)] text-[var(--cv-accent-ink)] flex items-center justify-center shrink-0">
            <Upload className="w-4 h-4" />
          </div>
          <div className="space-y-1">
            <div className="inline-flex items-center px-2 py-0.5 rounded-full bg-[var(--cv-accent-soft)] text-[var(--cv-accent)] text-[10.5px] font-semibold uppercase tracking-wider">
              Recommended first step
            </div>
            <h2 className="text-[17px] font-semibold text-[var(--cv-ink)]">
              1. Import your detailed CAMS / KFintech / MFCentral CAS
            </h2>
            <p className="text-[12.5px] text-[var(--cv-ink-muted)] leading-relaxed">
              The detailed CAS lists every purchase, sale, switch and SIP across your folios,
              with dates and prices. A summary CAS is not enough for returns or cost.
            </p>
          </div>
        </div>

        <ol className="space-y-2.5 text-[12.5px] text-[var(--cv-ink)] leading-relaxed pl-4 list-decimal marker:text-[var(--cv-accent)] marker:font-semibold">
          <li>
            Go to the official CAMS website{" "}
            <a
              href="https://www.camsonline.com/Investors/Statements/Consolidated-Account-Statement"
              target="_blank"
              rel="noreferrer"
              className="text-[var(--cv-accent)] underline"
            >
              camsonline.com
            </a>{" "}
            (Statements → CAS - CAMS+KFintech), the{" "}
            <a
              href="https://mfs.kfintech.com/investor/General/ConsolidatedAccountStatement"
              target="_blank"
              rel="noreferrer"
              className="text-[var(--cv-accent)] underline"
            >
              KFintech CAS page
            </a>
            , or{" "}
            <a
              href="https://www.mfcentral.com/"
              target="_blank"
              rel="noreferrer"
              className="text-[var(--cv-accent)] underline"
            >
              MFCentral
            </a>{" "}
            (Detailed CAS from 1 Jan 2023 onwards).
          </li>
          <li>
            Choose statement type <strong>Detailed</strong> — not <strong>Summary</strong> — and
            include zero-balance folios too.
          </li>
          <li>
            Ask for all folios from the earliest date you invested until today: on CAMS enter
            01/01/1990 as the start date.
          </li>
          <li>
            The PDF is emailed to the address registered in your folios, protected with the
            password you set. Upload it in Inbox → Import statement; enter the password there or
            save it first in Settings → Security &amp; Secrets.
          </li>
        </ol>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => onNavigate("inbox")}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] text-[13px] font-semibold transition-colors"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Import statements</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onOpenManual}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12.5px] hover:border-[var(--cv-accent)]"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add a holding manually</span>
          </button>
        </div>
        <p className="text-[11.5px] text-[var(--cv-ink-muted)] leading-relaxed">
          Also accepts NSDL/CDSL demat statements, Zerodha tradebooks, CDSL Easi files and
          Chavanni CSV.
        </p>
      </section>

      <section className="cv-card p-5 sm:p-6 space-y-4 flex flex-col">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-[2px] bg-[var(--cv-gold-soft)] text-[var(--cv-gold)] flex items-center justify-center shrink-0">
            <Database className="w-4 h-4" />
          </div>
          <div className="space-y-1">
            <h2 className="text-[17px] font-semibold text-[var(--cv-ink)]">
              2. Explore with sample data
            </h2>
            <p className="text-[12.5px] text-[var(--cv-ink-muted)] leading-relaxed">
              Open a made-up family portfolio in a separate database. Your ledger, imports and
              backups stay untouched; feeds do not run.
            </p>
          </div>
        </div>
        <ul className="text-[12px] text-[var(--cv-ink-muted)] space-y-1.5 leading-relaxed list-disc pl-4">
          <li>A permanent <strong>Sample data</strong> label is shown on every page while it is open.</li>
          <li>Try imports, edits, exports and backups safely.</li>
          <li><strong>Leave</strong> returns to your ledger and deletes the sample database.</li>
        </ul>
        <button
          type="button"
          onClick={() => void onEnterSample()}
          className="mt-auto w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-[2px] border border-[var(--cv-gold)] bg-[var(--cv-gold-soft)] text-[var(--cv-ink)] text-[13px] font-semibold hover:border-[var(--cv-accent)] transition-colors"
        >
          <Database className="w-3.5 h-3.5" />
          <span>Explore with sample data</span>
        </button>
      </section>
    </div>

    {launchMode === "start" && (
      <section className="cv-card p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-[2px] bg-[var(--cv-surface-sunken)] text-[var(--cv-ink-muted)] flex items-center justify-center shrink-0">
              <HardDrive className="w-4 h-4" />
            </div>
            <div className="space-y-1">
              <h2 className="text-[15px] font-semibold text-[var(--cv-ink)]">
                Protect your data with a second backup folder
              </h2>
              <p className="text-[12.5px] text-[var(--cv-ink-muted)] leading-relaxed max-w-3xl">
                Your portfolio stays on this computer. Choose a second backup folder (such as
                iCloud Drive, Dropbox, or an external drive) in Settings → Sync &amp; Backups so a
                lost or broken computer does not mean lost data. Second-folder copies contain the
                database only; export an encrypted full backup there too to protect your master
                key, configuration, and raw statements.
              </p>
            </div>
          </div>
          {onOpenBackups && (
            <button
              type="button"
              onClick={onOpenBackups}
              className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-[2px] border border-[var(--cv-rule-strong)] bg-[var(--cv-surface)] text-[12.5px] font-medium text-[var(--cv-ink)] hover:border-[var(--cv-accent)] transition-colors"
            >
              <span>Set up backup folder</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </section>
    )}
  </div>
);
