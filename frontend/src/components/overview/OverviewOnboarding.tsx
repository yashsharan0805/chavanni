import { ArrowUpRight, Database, FileText, HardDrive, Plus, Upload } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import type { OverviewNavigate } from "../../lib/overview";
import { Badge, Button, Card } from "../ui";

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
    <Card className="p-6 sm:p-8 space-y-3">
      <Badge tone="accent" caps>
        {data.scope_label} · Getting Started
      </Badge>
      <h1 className="font-serif-display text-3xl sm:text-3xl leading-tight text-ink">
        Start with your statements, or explore sample data
      </h1>
      <p className="text-md text-ink-muted max-w-3xl leading-relaxed">
        Your ledger lives on this computer. Import a statement, or explore with sample data first.
      </p>
    </Card>

    <div className="grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-4">
      <Card as="section" className="p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-box bg-accent text-accent-ink flex items-center justify-center shrink-0">
            <Upload className="w-4 h-4" />
          </div>
          <div className="space-y-1">
            <Badge tone="accent" caps>
              Recommended first step
            </Badge>
            <h2 className="text-lg font-semibold text-ink">
              1. Import your detailed CAMS / KFintech / MFCentral CAS
            </h2>
            <p className="text-base text-ink-muted leading-relaxed">
              The detailed CAS lists every purchase, sale, switch and SIP across your folios,
              with dates and prices. A summary CAS is not enough for returns or cost.
            </p>
          </div>
        </div>

        <ol className="space-y-2.5 text-base text-ink leading-relaxed pl-4 list-decimal marker:text-accent marker:font-semibold">
          <li>
            Go to the official CAMS website{" "}
            <a
              href="https://www.camsonline.com/Investors/Statements/Consolidated-Account-Statement"
              target="_blank"
              rel="noreferrer"
              className="text-accent underline"
            >
              camsonline.com
            </a>{" "}
            (Statements → CAS - CAMS+KFintech), the{" "}
            <a
              href="https://mfs.kfintech.com/investor/General/ConsolidatedAccountStatement"
              target="_blank"
              rel="noreferrer"
              className="text-accent underline"
            >
              KFintech CAS page
            </a>
            , or{" "}
            <a
              href="https://www.mfcentral.com/"
              target="_blank"
              rel="noreferrer"
              className="text-accent underline"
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
          <Button
            variant="primary"
            size="lg"
            icon={<FileText />}
            iconEnd={<ArrowUpRight />}
            onClick={() => onNavigate("inbox")}
          >
            <span>Import statements</span>
          </Button>
          <Button size="lg" icon={<Plus />} onClick={onOpenManual}>
            <span>Add a holding manually</span>
          </Button>
        </div>
        <p className="text-sm text-ink-muted leading-relaxed">
          Also accepts NSDL/CDSL demat statements, Zerodha tradebooks, CDSL Easi files and
          Chavanni CSV.
        </p>
      </Card>

      <Card as="section" className="p-5 sm:p-6 space-y-4 flex flex-col">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-box bg-highlight-soft text-highlight flex items-center justify-center shrink-0">
            <Database className="w-4 h-4" />
          </div>
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-ink">
              2. Explore with sample data
            </h2>
            <p className="text-base text-ink-muted leading-relaxed">
              Open a made-up family portfolio in a separate database. Your ledger, imports and
              backups stay untouched; feeds do not run.
            </p>
          </div>
        </div>
        <ul className="text-sm text-ink-muted space-y-1.5 leading-relaxed list-disc pl-4">
          <li>A permanent <strong>Sample data</strong> label is shown on every page while it is open.</li>
          <li>Try imports, edits, exports and backups safely.</li>
          <li><strong>Leave</strong> returns to your ledger and deletes the sample database.</li>
        </ul>
        <Button size="lg" icon={<Database />} className="mt-auto w-full" onClick={() => void onEnterSample()}>
          <span>Explore with sample data</span>
        </Button>
      </Card>
    </div>

    {launchMode === "start" && (
      <Card as="section" className="p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-box bg-surface-sunken text-ink-muted flex items-center justify-center shrink-0">
              <HardDrive className="w-4 h-4" />
            </div>
            <div className="space-y-1">
              <h2 className="text-md font-semibold text-ink">
                Protect your data with a second backup folder
              </h2>
              <p className="text-sm text-ink-muted leading-relaxed max-w-3xl">
                Your portfolio stays on this computer. Choose a second backup folder (such as
                iCloud Drive, Dropbox, or an external drive) in Settings → Sync &amp; Backups so a
                lost or broken computer does not mean lost data. Set a passphrase for that folder
                too: copies are then encrypted and also include your settings, saved passwords and
                statements.
              </p>
            </div>
          </div>
          {onOpenBackups && (
            <Button
              onClick={onOpenBackups}
            >
              <span>Set up backup folder</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Button>
          )}
        </div>
      </Card>
    )}
  </div>
);
