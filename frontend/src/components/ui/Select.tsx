import { Input as BaseInput } from "@base-ui/react/input";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "./icons";
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode, type Ref } from "react";
import { controlClass } from "./Field";
import { cx } from "./cx";
import { themed } from "./themed";

export interface SelectOption<V extends string> {
  value: V;
  label: ReactNode;
  /** A second line in the list, such as a masked PAN or a date range. */
  hint?: ReactNode;
  disabled?: boolean;
}

export interface SelectProps<V extends string> {
  /** The chosen value; "" when nothing is chosen yet, unless an option has the value "". */
  value: V | "";
  onValueChange: (value: V) => void;
  options: ReadonlyArray<SelectOption<V>>;
  /** Names the control for screen readers when no visible label sits beside it. */
  label?: string;
  size?: "sm" | "md" | "lg";
  /** "plain" drops the box, for a choice that sits in a sentence or a bar, like the scope. */
  appearance?: "box" | "plain";
  disabled?: boolean;
  /** Monospace for the chosen value and the options, for codes such as a PAN. */
  mono?: boolean;
  /** Shown while nothing is chosen (value ""), in muted text. */
  placeholder?: ReactNode;
  /** Blocks a form from submitting while nothing is chosen, like a native required select. */
  required?: boolean;
  /** Submits the value with a form under this name. */
  name?: string;
  id?: string;
  className?: string;
}

export const popupClass =
  "min-w-(--anchor-width) max-h-(--available-height) overflow-y-auto rounded-popup border border-rule-strong " +
  "bg-surface-raised p-1 text-ink shadow-overlay outline-none origin-(--transform-origin) " +
  "motion-pop data-starting-style:opacity-0 data-starting-style:scale-[0.98] " +
  "data-ending-style:opacity-0 data-ending-style:scale-[0.98] motion-reduce:transition-none";

export const itemClass =
  "relative flex min-h-8 cursor-default select-none items-center gap-2 rounded-item py-1.5 pl-7 pr-3 text-base outline-none " +
  "data-highlighted:bg-surface-hover data-disabled:cursor-not-allowed data-disabled:opacity-50";

/** Pick one from a list. Opens over the trigger with the chosen option under the pointer. */
function OwnSelect<V extends string>({
  value,
  onValueChange,
  options,
  label,
  size = "md",
  appearance = "box",
  disabled,
  mono,
  placeholder,
  required,
  name,
  id,
  className,
}: SelectProps<V>) {
  const items = options.map((o) => ({ value: o.value, label: o.label }));
  // "" means nothing is chosen, unless one of the options really has the value "" (such as
  // "Family (All PANs)" in the scope picker).
  const emptyIsOption = options.some((o) => o.value === "");
  const chosen: V | null = value === "" && !emptyIsOption ? null : (value as V);
  return (
    <BaseSelect.Root
      items={items}
      value={chosen}
      onValueChange={(v) => v != null && onValueChange(v as V)}
      disabled={disabled}
      required={required}
      name={name}
      id={id}
    >
      <BaseSelect.Trigger
        aria-label={label}
        className={cx(
          appearance === "box"
            ? controlClass(size, "inline-flex items-center justify-between gap-2 text-left")
            : "inline-flex h-8 items-center gap-1.5 border-b border-rule-strong px-0.5 text-md font-semibold text-ink hover:border-ink-muted data-disabled:opacity-50",
          "cursor-default data-popup-open:border-accent",
          mono && "font-mono",
          className,
        )}
      >
        <BaseSelect.Value className="truncate data-placeholder:text-ink-muted" placeholder={placeholder} />
        <BaseSelect.Icon className="text-ink-muted">
          <ChevronDown className="size-3.5" />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner sideOffset={4} className="z-(--z-popover)">
          <BaseSelect.Popup className={popupClass}>
            {options.map((o) => (
              <BaseSelect.Item key={o.value} value={o.value} disabled={o.disabled} className={cx(itemClass, mono && "font-mono")}>
                <BaseSelect.ItemIndicator className="absolute left-2 inline-flex text-accent">
                  <Check className="size-3.5" />
                </BaseSelect.ItemIndicator>
                <span className="flex min-w-0 flex-col">
                  <BaseSelect.ItemText className="truncate">{o.label}</BaseSelect.ItemText>
                  {o.hint && <span className="font-mono text-xs text-ink-muted">{o.hint}</span>}
                </span>
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}

export interface NativeSelectProps extends Omit<ComponentPropsWithoutRef<"select">, "size"> {
  size?: "sm" | "md" | "lg";
  /** false sizes the select to its longest option instead of filling the row, as in a table cell. */
  fullWidth?: boolean;
  /** Monospace, for codes such as a PAN. */
  mono?: boolean;
}

/** The select takes a select's props; Base UI's input is typed for an <input>. */
type InputPrimitiveProps = Omit<ComponentPropsWithoutRef<typeof BaseInput>, "className" | "render">;

/**
 * The browser's own select, in the system's look. Use it for required form fields: it takes part
 * in form checks with an empty first option, and phones open their native picker.
 */
const OwnNativeSelect = forwardRef<HTMLSelectElement, NativeSelectProps>(function NativeSelect(
  { size = "md", fullWidth = true, mono, className, children, ...rest },
  ref,
) {
  return (
    <span className={cx("relative inline-flex", fullWidth && "w-full", className)}>
      {/* Drawn through Base UI's input, so a <Field> names it, describes it and marks its errors. */}
      <BaseInput
        ref={ref as Ref<HTMLInputElement>}
        render={<select>{children}</select>}
        className={controlClass(size, cx("appearance-none pr-8 cursor-pointer", !fullWidth && "w-auto", mono && "font-mono"))}
        {...(rest as unknown as InputPrimitiveProps)}
      />
      <ChevronDown aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-muted" />
    </span>
  );
});

export const Select = themed("Select", OwnSelect);

export const NativeSelect = themed("NativeSelect", OwnNativeSelect);
