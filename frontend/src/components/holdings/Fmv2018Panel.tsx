import React, { useEffect, useId, useRef, useState } from "react";
import type { components } from "../../api/schema";
import { apiJson } from "../../lib/api";
import { InfoTip } from "../common/InfoTip";
import { Money } from "../money/Money";
import { Button, Callout, Field, Input } from "../ui";

type FmvResponse = components["schemas"]["Fmv2018Response"];

interface Fmv2018PanelProps {
  instrumentId: number;
  fmv: string | null;
  sourceLabel: string | null;
  enteredByUser: boolean;
  privacy: boolean;
  /** True when a pre-Feb-2018 lot has no value and the user can enter one. */
  canEnter: boolean;
  /** First recorded split after 31 Jan 2018, as words ("split on 19 Sep 2019"). */
  splitOn: string | null;
  /** Increment to open the entry form (from a data-quality fix link). */
  editSignal?: number;
  onChanged: () => Promise<void>;
}

/** The 31-Jan-2018 fair-market value: its source, and the user's own entry (issue #24). */
export const Fmv2018Panel: React.FC<Fmv2018PanelProps> = ({
  instrumentId,
  fmv,
  sourceLabel,
  enteredByUser,
  privacy,
  canEnter,
  splitOn,
  editSignal = 0,
  onChanged,
}) => {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(privacy ? "" : fmv ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [focusActionTick, setFocusActionTick] = useState(0);
  const actionRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const hintId = useId();
  // A signal sent before this panel existed was for another holding.
  const handledEditSignalRef = useRef(editSignal);

  useEffect(() => {
    setEditing(false);
    setValue(privacy ? "" : fmv ?? "");
    setErr(null);
  }, [instrumentId, fmv, privacy]);

  useEffect(() => {
    if (editSignal <= handledEditSignalRef.current) return;
    handledEditSignalRef.current = editSignal;
    setValue(privacy ? "" : fmv ?? "");
    setErr(null);
    setEditing(true);
  }, [editSignal, fmv, privacy]);

  useEffect(() => {
    if (!editing) return;
    const id = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [editing, editSignal]);

  useEffect(() => {
    if (focusActionTick === 0 || editing) return;
    const id = window.requestAnimationFrame(() => actionRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [focusActionTick, editing, fmv, enteredByUser, canEnter, privacy]);

  if (fmv === null && !canEnter && !editing) return null;

  const url = `/api/instruments/${instrumentId}/fmv-2018`;

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await apiJson<FmvResponse>(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fmv: value.trim() }),
      });
      setValue(res.fmv ?? "");
      setEditing(false);
      await onChanged();
      setFocusActionTick((n) => n + 1);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save the 31 Jan 2018 value.");
      window.requestAnimationFrame(() => inputRef.current?.focus());
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await apiJson<FmvResponse>(url, { method: "DELETE" });
      setValue(res.fmv ?? "");
      setEditing(false);
      await onChanged();
      setFocusActionTick((n) => n + 1);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not remove the 31 Jan 2018 value.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="31 Jan 2018 value"
      className="p-2.5 rounded-box border border-highlight/40 bg-highlight-soft/50 text-sm space-y-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-ink">
          <span>31 Jan 2018 FMV</span>
          <InfoTip term="GRANDFATHERING" />
        </span>
        {fmv !== null ? (
          <span className="font-semibold font-mono-figure">
            <Money value={fmv} privacy={privacy} decimals={2} />
          </span>
        ) : (
          <span className="text-ink-muted">Not known</span>
        )}
      </div>
      <p className="text-xs text-ink-muted">
        Family-wide.
      </p>
      {fmv !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-ink-muted">
            {enteredByUser ? "Entered by you" : sourceLabel}
          </span>
          {!editing && (
            <span className="inline-flex items-center gap-1.5">
              <Button
                ref={actionRef}
                size="sm"
                disabled={busy}
                onClick={() => {
                  setValue(privacy ? "" : fmv);
                  setErr(null);
                  setEditing(true);
                }}
              >
                {enteredByUser ? "Edit" : "Change"}
              </Button>
              {enteredByUser && (
                <Button size="sm" disabled={busy} onClick={() => void remove()}>
                  Remove
                </Button>
              )}
            </span>
          )}
        </div>
      )}
      {fmv === null && !editing && canEnter && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-ink-muted">
            Enter the value of one share or unit on that day; it is kept as entered by you.
          </span>
          <Button
            ref={actionRef}
            size="sm"
            disabled={busy}
            onClick={() => {
              setValue("");
              setErr(null);
              setEditing(true);
            }}
          >
            Enter value
          </Button>
        </div>
      )}
      {err && (
        <Callout tone="error">{err}</Callout>
      )}
      {editing && (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          className="space-y-2"
        >
          <p id={hintId} className="text-sm text-ink">
            {splitOn === null ? (
              <>
                Enter the value of one share <strong>as counted in the transactions below</strong>.
                If those units are already counted after a split that happened after January 2018,
                divide the old price by it: after a 1:10 split, ₹1,500.00 becomes ₹150.00. If they are counted before the split,
                for example because you sold them before it, do not divide.
              </>
            ) : (
              <>
                This value is used only for sales before the {splitOn}. Enter the 31 Jan 2018 price of one
                share <strong>as counted in those sales</strong>; do not divide it by this{" "}
                {splitOn.split(" ")[0]}. Divide it by an earlier split after January 2018 only if
                those units are already counted after that one.
              </>
            )}
          </p>
          <Field
            label={
              splitOn === null
                ? "Value on 31 Jan 2018 per share or unit (₹)"
                : `Value on 31 Jan 2018 per share before the ${splitOn} (₹)`
            }
          >
            <Input
              ref={inputRef}
              aria-describedby={hintId}
              size="sm"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="e.g. 2011.90"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={busy}>
              {busy ? "Saving…" : "Save 31 Jan 2018 value"}
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setErr(null);
                setValue(privacy ? "" : fmv ?? "");
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
    </section>
  );
};
