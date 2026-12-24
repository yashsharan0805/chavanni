import { X } from "../ui/icons";
import React from "react";
import type { components } from "../../api/schema";
import type { OverviewNavigate } from "../../lib/overview";
import { maskInrText } from "../../lib/privacy";
import { Button, IconButton } from "../ui";

type OverviewResponse = components["schemas"]["OverviewResponse"];

export const OverviewMarginNotes: React.FC<{
  data: OverviewResponse;
  privacy: boolean;
  onDismissNote: (noteKey: string, action: "dismiss" | "snooze") => void;
  onNavigate: OverviewNavigate;
}> = ({ data, privacy, onDismissNote, onNavigate }) => (
  <aside aria-label="Margin notes" className="xl:sticky xl:top-[calc(var(--spacing-header)+var(--spacing)*4)]">
    <div className="flex items-baseline justify-between border-b border-ink pb-1.5">
      <h2 className="font-label text-2xs font-semibold label-case tracking-label text-ink-muted">
        Worth knowing
      </h2>
      <span className="font-mono-figure text-2xs text-ink-muted">
        {data.risk_notes.length}
      </span>
    </div>

    {data.risk_notes.length === 0 ? (
      <p className="py-3 text-sm text-ink-muted border-b border-rule">
        Nothing needs attention in this scope.
      </p>
    ) : (
      data.risk_notes.map((note) => (
        <div
          key={note.note_key}
          className="py-3 border-b border-rule space-y-1.5"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-1.5">
              <span
                aria-hidden="true"
                className={`mt-1.5 w-1.5 h-1.5 shrink-0 ${
                  note.severity === "warning"
                    ? "bg-warning"
                    : "bg-indicator"
                }`}
              />
              <h3 className="font-serif-display text-lg font-semibold leading-tight">
                {note.title}
              </h3>
            </div>
            <IconButton
              label={`Dismiss ${note.title}`}
              size="sm"
              onClick={() => onDismissNote(note.note_key, "dismiss")}
            >
              <X />
            </IconButton>
          </div>
          <p className="text-sm text-ink-muted leading-snug">
            {privacy ? maskInrText(note.body) : note.body}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <Button
              variant="link"
              size="sm"
              onClick={() => {
                if (note.link_path.startsWith("/tax")) {
                  const m = note.link_path.match(/[?&]pan_id=([^&]+)/);
                  onNavigate("tax", { panId: m ? decodeURIComponent(m[1]) : undefined });
                } else if (note.link_path.startsWith("/reconcile")) {
                  onNavigate("reconcile");
                } else if (note.link_path.startsWith("/overlap")) {
                  onNavigate("overlap");
                } else if (note.link_path.startsWith("/inbox")) {
                  onNavigate("inbox");
                } else {
                  onNavigate("holdings");
                }
              }}
            >
              {note.link_label} →
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onDismissNote(note.note_key, "snooze")}>
              Snooze 14d
            </Button>
          </div>
        </div>
      ))
    )}
  </aside>
);
