import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { Check, Minus } from "./icons";
import { useId, type ReactNode } from "react";
import { cx } from "./cx";
import { themed } from "./themed";

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Shown beside the control and used as its accessible name. */
  label?: ReactNode;
  /** Used as the accessible name when there is no visible label. */
  "aria-label"?: string;
  description?: ReactNode;
  className?: string;
}

export interface CheckboxProps extends SwitchProps {
  indeterminate?: boolean;
}

function Labelled({
  control,
  named,
  label,
  description,
  disabled,
  className,
}: {
  control: (names: { "aria-labelledby"?: string; "aria-describedby"?: string }) => ReactNode;
  /** The control has its own aria-label, such as a switch whose visible text is only "On". That name wins. */
  named?: boolean;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const id = useId();
  if (!label) return <>{control({})}</>;
  return (
    <label className={cx("inline-flex items-start gap-2.5", disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer", className)}>
      <span className="mt-px">
        {control({ "aria-labelledby": named ? undefined : `${id}-name`, "aria-describedby": description ? `${id}-more` : undefined })}
      </span>
      <span className="flex flex-col">
        <span id={`${id}-name`} className="text-base text-ink">{label}</span>
        {description && <span id={`${id}-more`} className="text-xs text-ink-muted">{description}</span>}
      </span>
    </label>
  );
}

/** On or off for a setting that takes effect at once, such as "Download NPS NAVs automatically". */
function OwnSwitch({ checked, onCheckedChange, disabled, label, description, className, ...aria }: SwitchProps) {
  const control = (names: object) => (
    <BaseSwitch.Root
      checked={checked}
      onCheckedChange={(next) => onCheckedChange(next)}
      disabled={disabled}
      aria-label={aria["aria-label"]}
      {...names}
      className={cx(
        "relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full border border-rule-control bg-surface-track",
        "motion-colors",
        "data-checked:border-check-edge data-checked:bg-check data-disabled:cursor-not-allowed",
        !label && className,
      )}
    >
      <BaseSwitch.Thumb
        className={cx(
          "size-3.5 rounded-full bg-surface-raised shadow-thumb translate-x-px",
          "motion-slide data-checked:translate-x-[15px] motion-reduce:transition-none",
        )}
      />
    </BaseSwitch.Root>
  );
  return <Labelled control={control} named={Boolean(aria["aria-label"])} label={label} description={description} disabled={disabled} className={className} />;
}

/** One of several things to pick, or agreement to a statement. Takes effect when a form is saved. */
function OwnCheckbox({
  checked,
  indeterminate,
  onCheckedChange,
  disabled,
  label,
  description,
  className,
  ...aria
}: CheckboxProps) {
  const control = (names: object) => (
    <BaseCheckbox.Root
      checked={checked}
      indeterminate={indeterminate}
      onCheckedChange={(next) => onCheckedChange(next)}
      disabled={disabled}
      aria-label={aria["aria-label"]}
      {...names}
      className={cx(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-check border border-rule-control bg-surface",
        "motion-colors hover:border-ink-muted",
        "data-checked:border-check-edge data-checked:bg-check data-indeterminate:border-check-edge data-indeterminate:bg-check",
        "data-disabled:cursor-not-allowed",
        !label && className,
      )}
    >
      <BaseCheckbox.Indicator className="text-check-ink data-unchecked:hidden">
        {indeterminate ? <Minus className="size-3" strokeWidth={3} /> : <Check className="size-3" strokeWidth={3} />}
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
  return <Labelled control={control} named={Boolean(aria["aria-label"])} label={label} description={description} disabled={disabled} className={className} />;
}

export const Switch = themed("Switch", OwnSwitch);

export const Checkbox = themed("Checkbox", OwnCheckbox);
