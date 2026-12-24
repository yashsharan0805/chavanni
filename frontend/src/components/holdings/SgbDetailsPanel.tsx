import React, { useEffect, useState } from "react";
import type { components } from "../../api/schema";
import { Badge, Button, Callout, Field, Input } from "../ui";

type HoldingDetailResponse = components["schemas"]["HoldingDetailResponse"];

export const SgbDetailsPanel: React.FC<{
  details: HoldingDetailResponse["holding"]["sgb_details"];
  privacy: boolean;
  onSubmit: (payload: Record<string, string>) => Promise<void>;
}> = ({ details, privacy, onSubmit }) => {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [issueDate, setIssueDate] = useState(details?.issue_date || "");
  const [maturityDate, setMaturityDate] = useState(details?.maturity_date || "");
  const [faceValue, setFaceValue] = useState(
    details?.face_value ? String(Number(details.face_value)) : ""
  );
  const [couponPct, setCouponPct] = useState(
    details?.coupon_pct ? String(Number(details.coupon_pct)) : ""
  );

  useEffect(() => {
    setIssueDate(details?.issue_date || "");
    setMaturityDate(details?.maturity_date || "");
    setFaceValue(details?.face_value ? String(Number(details.face_value)) : "");
    setCouponPct(details?.coupon_pct ? String(Number(details.coupon_pct)) : "");
    setErr(null);
  }, [details?.issue_date, details?.maturity_date, details?.face_value, details?.coupon_pct]);

  if (!details) return null;
  const canEdit = details.can_edit;
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex items-baseline justify-between gap-3 py-1 border-b border-rule last:border-b-0">
      <span className="text-sm text-ink-muted">{label}</span>
      <span className="font-mono-figure text-sm text-right">{value}</span>
    </div>
  );
  return (
    <div className="p-2.5 rounded-box border border-rule bg-surface space-y-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-semibold text-base">SGB details</h4>
        <Badge tone={details.from_builtin_table ? "neutral" : "warning"}>
          {details.from_builtin_table
            ? "From built-in table"
            : details.has_user_details
              ? "Entered by you"
              : "Details needed"}
        </Badge>
      </div>
      {details.series_name && (
        <div className="text-sm text-ink-muted">
          {details.series_name}
          {details.nse_symbol ? ` · ${details.nse_symbol}` : ""}
        </div>
      )}
      {!canEdit ? (
        <div>
          {row("Issue date", details.issue_date || "—")}
          {row("Maturity date", details.maturity_date || "—")}
          {row(
            "Nominal issue price / g",
            details.face_value
              ? privacy
                ? "₹••••"
                : `₹${Number(details.face_value).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
              : "—"
          )}
          {row("Coupon", details.coupon_pct ? `${details.coupon_pct}% p.a.` : "—")}
          <p className="mt-1.5 text-xs text-ink-muted leading-snug">
            The issue price is the nominal price before the online discount, and is only the coupon
            base — it is never your purchase cost.
          </p>
          {details.source_issue && (
            <a
              href={details.source_issue}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-block text-xs text-accent underline break-all"
            >
              Source: {details.source_issue}
            </a>
          )}
        </div>
      ) : (
        <form
          noValidate
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr(null);
            try {
              await onSubmit({
                issue_date: issueDate.trim(),
                maturity_date: maturityDate.trim(),
                face_value: faceValue.trim(),
                coupon_pct: couponPct.trim(),
              });
            } catch (ex) {
              setErr(ex instanceof Error ? ex.message : "Failed to save SGB details");
            } finally {
              setBusy(false);
            }
          }}
          className="space-y-2"
        >
          <p className="text-xs text-ink-muted leading-snug">
            This ISIN is not in the built-in tranche table. Enter its details; they are used for
            clean pricing, and the nominal issue price is never your purchase cost.
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            <Field label="Issue date">
              <Input
                size="sm"
                type="date"
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value)}
              />
            </Field>
            <Field label="Maturity date">
              <Input
                size="sm"
                type="date"
                value={maturityDate}
                onChange={(e) => setMaturityDate(e.target.value)}
              />
            </Field>
            <Field label="Nominal issue price / g (₹)">
              <Input
                size="sm"
                type="text"
                inputMode="decimal"
                value={faceValue}
                onChange={(e) => setFaceValue(e.target.value)}
              />
            </Field>
            <Field label="Coupon (% p.a., 0–20)">
              <Input
                size="sm"
                type="text"
                inputMode="decimal"
                value={couponPct}
                onChange={(e) => setCouponPct(e.target.value)}
              />
            </Field>
          </div>
          {err && (
            <Callout tone="error">{err}</Callout>
          )}
          <Button type="submit" variant="primary" size="sm" disabled={busy}>
            {busy ? "Saving…" : "Save SGB details"}
          </Button>
        </form>
      )}
    </div>
  );
};
