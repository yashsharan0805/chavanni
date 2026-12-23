import React from "react";
import type { UnknownFileDetail } from "../../lib/inbox";

/** Structured guidance for a file no parser fits: kind, columns and what to download instead. */
export const UnknownFileGuidance: React.FC<{
  info: UnknownFileDetail;
  onMatchColumns?: () => void;
}> = ({ info, onMatchColumns }) => {
  return (
    <div
      role="alert"
      className="p-3 rounded-[2px] border border-[var(--cv-warning)] bg-[var(--cv-warning-soft)] text-[12px] space-y-2"
    >
      <div className="font-semibold text-[var(--cv-warning)]">
        {info.matched_recipe
          ? info.mapping_errors && info.mapping_errors.length > 0 && !(info.mapping_missing && info.mapping_missing.length > 0)
            ? `Matched ${info.matched_recipe.name}, but some rows could not be read.`
            : `Matched ${info.matched_recipe.name}, needs a couple more answers.`
          : info.brand
          ? `This looks like a ${info.brand} export (${info.file_kind_label}).`
          : info.file_kind === "damaged_pdf"
            ? "This PDF looks damaged or incomplete."
            : `Chavanni can't read this ${info.file_kind_label} yet.`}
      </div>
      {info.file_kind === "damaged_pdf" && (
        <div>Download it again from the source and import the new file.</div>
      )}
      {info.file_kind === "locked_pdf" && (
        <div className="text-[var(--cv-ink-muted)]">It is locked with a password.</div>
      )}
      {info.file_kind === "pdf" && (
        <div className="text-[var(--cv-ink-muted)]">
          It does not look like a CAMS/KFintech/MFCentral or NSDL/CDSL CAS statement.
        </div>
      )}
      {info.columns.length > 0 ? (
        <div>
          <div className="font-semibold">Columns found</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {info.columns.map((col, idx) => (
              <span
                key={`${col}-${idx}`}
                className="px-1.5 py-0.5 rounded-[2px] border border-[var(--cv-rule)] bg-[var(--cv-surface)] font-mono-code text-[11px]"
              >
                {col}
              </span>
            ))}
            {(info.other_columns ?? 0) > 0 && (
              <span className="px-1.5 py-0.5 text-[11px] text-[var(--cv-ink-muted)]">
                and {info.other_columns} other{info.other_columns === 1 ? "" : "s"}
              </span>
            )}
          </div>
        </div>
      ) : (
        ["csv", "excel"].includes(info.file_kind) && (
          <div className="text-[var(--cv-ink-muted)]">No column headings were found.</div>
        )
      )}
      {info.mapping_errors && info.mapping_errors.length > 0 && (
        <div>
          <div className="font-semibold text-[var(--cv-error)]">
            {info.matched_recipe
              ? `${info.matched_recipe.name} could not read some rows`
              : "Rows that couldn't be read"}
          </div>
          <ul className="list-disc pl-5 space-y-0.5 text-[var(--cv-error)]">
            {info.mapping_errors.map((e, idx) => (
              <li key={idx}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      {info.mapping_missing && info.mapping_missing.length > 0 && (
        <div>
          <div className="font-semibold">
            {info.matched_recipe
              ? `${info.matched_recipe.name} still needs answers`
              : "Saved mapping still needs answers"}
          </div>
          <ul className="list-disc pl-5 space-y-0.5 text-[var(--cv-ink-muted)]">
            {info.mapping_missing.map((m, idx) => (
              <li key={idx}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {(info.can_match_columns ?? ["csv", "excel"].includes(info.file_kind)) &&
        onMatchColumns && (
          <button
            type="button"
            onClick={onMatchColumns}
            className="px-3 py-1.5 rounded-[2px] bg-[var(--cv-accent)] hover:bg-[var(--cv-accent-hover)] text-[var(--cv-accent-ink)] text-[12px] font-semibold"
          >
            Match the columns yourself
          </button>
        )}
      <div>
        <div className="font-semibold">Supported formats</div>
        <ul className="list-disc pl-5 space-y-0.5 text-[var(--cv-ink-muted)]">
          {info.supported_formats.map((f) => (
            <li key={f.name}>
              <span className="font-semibold text-[var(--cv-ink)]">{f.name}</span> ({f.format}):{" "}
              {f.download}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <div className="font-semibold">Download this instead</div>
        <ul className="list-disc pl-5 space-y-0.5 text-[var(--cv-ink-muted)]">
          {info.recommended_downloads.map((f) => (
            <li key={f.name}>
              <span className="font-semibold text-[var(--cv-ink)]">{f.name}</span>: {f.download}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
