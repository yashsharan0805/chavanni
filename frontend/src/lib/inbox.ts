import type { components } from "../api/schema";

export type ImportPreviewResponse = components["schemas"]["ImportPreviewResponse"];
export type ImportFileDto = components["schemas"]["ImportFileDto"];
export type UndoDecisionDto = components["schemas"]["UndoDecisionDto"];
export type JobRunDto = components["schemas"]["JobRunDto"];
export type PanDto = components["schemas"]["PanDto"];
export type AccountDto = components["schemas"]["AccountDto"];
export type FreshnessChipDto = components["schemas"]["FreshnessChipDto"];
export type ScheduledJobDto = components["schemas"]["ScheduledJobDto"];
export type ColumnMappingPlan = components["schemas"]["ColumnMappingPlanDto"];
export type SavedColumnMapping = components["schemas"]["SavedColumnMappingDto"];

export type InboxSubTab = "upload" | "history" | "jobs";

const importTemplateColumns = [
  "account", "pan", "kind", "isin", "ticker", "name", "event_type", "trade_date",
  "quantity", "price", "amount", "fees", "scheme_code", "pension_fund_manager",
  "asset_class", "nps_tier", "employee_amount", "employer_amount", "voluntary_amount",
  "fd_reference", "institution", "annual_rate_pct", "opening_date", "maturity_date",
  "principal", "projected_maturity_value",
] as const;

const importTemplateRows: Partial<Record<(typeof importTemplateColumns)[number], string>>[] = [
  {
    account: "ZERODHA", kind: "equity", isin: "INE040A01034", ticker: "HDFCBANK",
    name: "HDFC Bank Ltd", event_type: "BUY", trade_date: "2026-04-10",
    quantity: "10", price: "1750.00", amount: "17500.00", fees: "18.00",
  },
  {
    account: "PPF-SBI", kind: "ppf", name: "Public Provident Fund",
    event_type: "CONTRIBUTION", trade_date: "2026-04-05",
    quantity: "1", price: "1", amount: "150000.00",
  },
  {
    account: "110000000041", kind: "nps", ticker: "SM001003", name: "SBI NPS Scheme E Tier I",
    event_type: "BUY", trade_date: "2026-04-10", quantity: "10", price: "20.00", amount: "200.00",
    scheme_code: "SM001003", pension_fund_manager: "SBI Pension Funds", asset_class: "E", nps_tier: "I",
    employee_amount: "120", employer_amount: "60", voluntary_amount: "20",
  },
  {
    account: "Example Bank", kind: "fixed_deposit", name: "Example Detailed FD",
    event_type: "CONTRIBUTION", trade_date: "2026-04-10", amount: "10000.00", fd_reference: "FD-0001",
  },
  {
    account: "Example Bank", kind: "fixed_deposit", name: "Example FD Snapshot",
    event_type: "VALUATION", trade_date: "2026-04-10", amount: "10100.00", fd_reference: "FD-0002",
    annual_rate_pct: "7.25", opening_date: "2026-03-01", maturity_date: "2027-03-01",
    principal: "10000.00", projected_maturity_value: "10725.00",
  },
  {
    account: "Savings account", kind: "savings_account", name: "Example Savings",
    event_type: "CONTRIBUTION", trade_date: "2026-04-10", amount: "5000.00",
  },
];

export const importCsvTemplate = [
  importTemplateColumns,
  ...importTemplateRows.map((fields) => {
    const row = { pan: "ABCDE1234F", ...fields };
    return importTemplateColumns.map((field) => row[field] ?? "");
  }),
].map((row) => row.map((value) =>
  /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
).join(",")).join("\n") + "\n";

export interface SupportedFormatDetail {
  name: string;
  format: string;
  download: string;
}

export interface UnknownFileDetail {
  code: "unknown_file";
  message: string;
  file_kind: string;
  file_kind_label: string;
  brand: string | null;
  columns: string[];
  other_columns?: number;
  supported_formats: SupportedFormatDetail[];
  recommended_downloads: SupportedFormatDetail[];
  can_match_columns?: boolean;
  mapping_missing?: string[];
}

export interface ColumnMappingSuggestedDetail {
  code: "column_mapping_suggested";
  message: string;
  can_match_columns?: boolean;
}

export interface LostEditDetail {
  kind: string;
  instrument: string;
  account: string;
  message: string;
}

export interface HoldingChangeDetail {
  person: string;
  account: string;
  name: string;
  units_before: string;
  units_after: string;
}

export interface RereadDetail {
  import_file_id: number;
  undo_decisions: UndoDecisionDto[];
  lost_edits: LostEditDetail[];
  holding_changes: HoldingChangeDetail[];
  nothing_changes: boolean;
  unanswered: boolean;
  starting_pan_confirmations: Record<string, string>;
  starting_account_overrides: Record<string, number>;
  starting_conflict_resolutions: Record<string, string>;
  starting_depository_answers: Record<string, string>;
}

export interface CommitBlockedDetail {
  message: string;
  missing: string[];
}

export interface UndoResult {
  import_file_id?: number;
  reversed_events: number;
  restored_events: number;
  decisions: UndoDecisionDto[];
}

export interface BatchItem {
  id: string;
  file: File;
  fileName?: string;
  preview: ImportPreviewResponse | null;
  error: string | null;
  conflictResolutions: Record<number, string>;
  depositoryAnswers: Record<string, string>;
  commitResult: {
    already_imported?: boolean;
    inserted_events: number;
    skipped_duplicates: number;
    inserted_snapshots: number;
    settled_events?: number;
    settled_stored_rows?: number;
  } | null;
  commitError: string | null;
  rereadImportId?: number;
  rereadPassword?: string;
  unknownFile?: UnknownFileDetail | null;
  mappingOffer?: ColumnMappingSuggestedDetail | null;
  /** The column mapping used for this file, so a PAN change previews it again (issue #40). */
  mapping?: Record<string, unknown> | null;
  /** The app state number this preview answer was made for; Commit needs it to match. */
  previewVersion?: number;
  /** A visible note when a saved conflict or depository answer no longer fits a changed row. */
  answerNotice?: string | null;
  /** A plain note when an earlier file in the batch changed this file's preview. */
  previewNotice?: string | null;
}

export const PAN_PATTERN = /^[A-Z]{5}\d{4}[A-Z]$/;

type PreviewAccount = ImportPreviewResponse["unconfirmed_accounts"][number];

/**
 * One account card per account and person: two files can use the same account name for two people,
 * so the PAN in the file is part of the key.
 */
export function cardKey(acc: Pick<PreviewAccount, "account_key" | "detected_pan">): string {
  return acc.detected_pan ? `${acc.account_key}|${acc.detected_pan}` : acc.account_key;
}

/** The choices for the accounts of one file, by the account key the server knows. */
export function choicesForFile<T>(
  preview: ImportPreviewResponse,
  byCard: Record<string, T>
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const acc of preview.unconfirmed_accounts) {
    const value = byCard[cardKey(acc)];
    if (value) out[acc.account_key] = value;
  }
  return out;
}

/** The missing points shown next to Commit: the same sentences the server returns in its 400. */
export function commitMissingPoints(
  item: BatchItem,
  panMap: Record<string, string>,
  accountOverrides: Record<string, number>,
  accountErrors: Record<string, string> = {}
): string[] {
  const prev = item.preview;
  if (!prev || prev.already_imported || item.commitResult) return [];
  const missing: string[] = [];
  for (const acc of prev.unconfirmed_accounts) {
    if (acc.is_secondary_joint_copy) continue;
    const conflict = accountErrors[cardKey(acc)];
    if (conflict) {
      missing.push(conflict);
      continue;
    }
    const val = (panMap[cardKey(acc)] || "").trim().toUpperCase();
    if (val) {
      if (!PAN_PATTERN.test(val)) {
        missing.push(
          `Enter a valid PAN for ${acc.institution} · ${acc.external_id} (for example ABCDE1234F).`
        );
      }
      continue;
    }
    const linked = cardKey(acc) in accountOverrides;
    if (linked && !acc.linked_account_without_pan) continue;
    if (acc.pan_required || acc.linked_account_without_pan) {
      missing.push(
        acc.pan_required_message || `Choose a PAN for ${acc.institution} · ${acc.external_id}.`
      );
    }
  }
  for (const g of prev.depository_groups ?? []) {
    if (!g.needs_answer) continue;
    const answer = item.depositoryAnswers[g.group_key];
    if (answer !== "add" && answer !== "skip") {
      missing.push(
        g.question_prompt ||
          `Choose Add or Skip for the unmatched depository rows of ${g.instrument_name}: ${g.reason}`
      );
    }
  }
  // Conflicts (including remembered skipped-before ones) count as settled with the preselected "skip".
  return missing;
}

export function batchMissingPoints(
  batchItems: BatchItem[],
  panMap: Record<string, string>,
  accountOverrides: Record<string, number>,
  accountErrors: Record<string, string> = {}
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of batchItems) {
    for (const point of commitMissingPoints(item, panMap, accountOverrides, accountErrors)) {
      if (!seen.has(point)) {
        seen.add(point);
        out.push(point);
      }
    }
  }
  return out;
}

export function fileId(f: File): string {
  return `${f.name}:${f.size}:${f.lastModified}`;
}

export const JOB_LIST: Array<{ name: string; label: string; onDemand?: boolean }> = [
  { name: "sync-nav", label: "AMFI Daily NAVs (NAVAll.txt)" },
  { name: "sync-bhavcopy", label: "NSE UDiFF CM Bhavcopy" },
  {
    name: "sync-equity-metadata",
    label: "NSE Stock Sector & Market Cap",
    onDemand: true,
  },
  {
    name: "sync-historical-nav",
    label: "Bulk Historical MF NAVs + 2018 FMV",
    onDemand: true,
  },
  {
    name: "sync-historical-equity",
    label: "Historical Stock & ETF Prices",
    onDemand: true,
  },
  { name: "sync-mf-portfolios", label: "MF Monthly Holdings (Look-through)" },
  { name: "sync-benchmark", label: "Nifty 50 Benchmark Index" },
  { name: "backup", label: "Daily database backup & check" },
];

export type DiffFilter =
  | "all"
  | "new"
  | "already_counted"
  | "settles"
  | "question"
  | "conflict"
  | "skipped_before"
  | "duplicate";

export interface InboxPageProps {
  imports: ImportFileDto[];
  jobs: JobRunDto[];
  pans: PanDto[];
  accounts: AccountDto[];
  scheduledJobs?: ScheduledJobDto[];
  staleChips?: FreshnessChipDto[];
  activeSubTab?: InboxSubTab;
  initialSourceKind?: string;
  focusJob?: string | null;
  onChangeSubTab?: (tab: InboxSubTab) => void;
  privacy: boolean;
  sampleMode?: boolean;
  onNavigateSettings?: () => void;
  onPreview: (formData: FormData) => Promise<ImportPreviewResponse>;
  onRereadImport: (importId: number, formData: FormData) => Promise<ImportPreviewResponse>;
  onCommit: (
    previewToken: string,
    panConfirmations: Record<string, string>,
    includeConflicts: boolean,
    conflictResolutions: Record<number, string>,
    depositoryAnswers: Record<string, string>,
    accountOverrides: Record<string, number>,
    confirmLostEdits?: boolean,
    skipRefresh?: boolean
  ) => Promise<{
    already_imported?: boolean;
    inserted_events: number;
    skipped_duplicates: number;
    inserted_snapshots: number;
    settled_events?: number;
    settled_stored_rows?: number;
  }>;
  onBatchComplete?: () => Promise<void>;
  onReverseImport: (importId: number) => Promise<UndoResult>;
  onRunJob: (jobName: string) => Promise<void>;
}
