import React from "react";
import type { UnknownFileDetail } from "../../lib/inbox";
import { Badge, Button, Callout } from "../ui";

/** Structured guidance for a file no parser fits: kind, columns and what to download instead. */
export const UnknownFileGuidance: React.FC<{
  info: UnknownFileDetail;
  onMatchColumns?: () => void;
}> = ({ info, onMatchColumns }) => {
  return (
    <div role="alert">
      <Callout
        tone="warning"
        title={
          info.matched_recipe
            ? info.mapping_errors && info.mapping_errors.length > 0 && !(info.mapping_missing && info.mapping_missing.length > 0)
              ? `Matched ${info.matched_recipe.name}, but some rows could not be read.`
              : `Matched ${info.matched_recipe.name}, needs a couple more answers.`
            : info.brand
              ? `This looks like a ${info.brand} export (${info.file_kind_label}).`
              : info.file_kind === "damaged_pdf"
                ? "This PDF looks damaged or incomplete."
                : `Chavanni can't read this ${info.file_kind_label} yet.`
        }
      >
      <div className="text-sm space-y-2">
      {info.file_kind === "damaged_pdf" && (
        <div>Download it again from the source and import the new file.</div>
      )}
      {info.file_kind === "locked_pdf" && (
        <div className="text-ink-muted">It is locked with a password.</div>
      )}
      {info.file_kind === "pdf" && (
        <div className="text-ink-muted">
          It does not look like a CAMS/KFintech/MFCentral or NSDL/CDSL CAS statement.
        </div>
      )}
      {info.columns.length > 0 ? (
        <div>
          <div className="font-semibold">Columns found</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {info.columns.map((col, idx) => (
              <Badge key={`${col}-${idx}`} code>
                {col}
              </Badge>
            ))}
            {(info.other_columns ?? 0) > 0 && (
              <span className="px-1.5 py-0.5 text-xs text-ink-muted">
                and {info.other_columns} other{info.other_columns === 1 ? "" : "s"}
              </span>
            )}
          </div>
        </div>
      ) : (
        ["csv", "excel"].includes(info.file_kind) && (
          <div className="text-ink-muted">No column headings were found.</div>
        )
      )}
      {info.mapping_errors && info.mapping_errors.length > 0 && (
        <div>
          <div className="font-semibold text-error">
            {info.matched_recipe
              ? `${info.matched_recipe.name} could not read some rows`
              : "Rows that couldn't be read"}
          </div>
          <ul className="list-disc pl-5 space-y-0.5 text-error">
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
          <ul className="list-disc pl-5 space-y-0.5 text-ink-muted">
            {info.mapping_missing.map((m, idx) => (
              <li key={idx}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {(info.can_match_columns ?? ["csv", "excel"].includes(info.file_kind)) &&
        onMatchColumns && (
          <Button variant="secondary" size="sm" onClick={onMatchColumns}>
            Match the columns yourself
          </Button>
        )}
      <div>
        <div className="font-semibold">Supported formats</div>
        <ul className="list-disc pl-5 space-y-0.5 text-ink-muted">
          {info.supported_formats.map((f) => (
            <li key={f.name}>
              <span className="font-semibold text-ink">{f.name}</span> ({f.format}):{" "}
              {f.download}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <div className="font-semibold">Download this instead</div>
        <ul className="list-disc pl-5 space-y-0.5 text-ink-muted">
          {info.recommended_downloads.map((f) => (
            <li key={f.name}>
              <span className="font-semibold text-ink">{f.name}</span>: {f.download}
            </li>
          ))}
        </ul>
      </div>
      </div>
      </Callout>
    </div>
  );
};
