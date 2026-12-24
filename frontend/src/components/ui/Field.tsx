import { Field as BaseField } from "@base-ui/react/field";
import { Input as BaseInput } from "@base-ui/react/input";
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { currentKit } from "../../theme/store";
import { cx } from "./cx";
import { themed } from "./themed";

export const controlBase =
  "w-full min-w-0 rounded-field border border-rule-control bg-surface text-ink placeholder:text-ink-muted " +
  "motion-colors hover:border-ink-muted " +
  "focus-visible:border-accent focus-visible:outline-offset-0 " +
  "data-invalid:border-error aria-invalid:border-error " +
  "disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50 " +
  "[&:is(input,textarea):read-only]:bg-surface-sunken";

const controlSize = { sm: "h-7 px-2 text-sm", md: "h-8 px-2.5 text-base", lg: "h-10 px-3 text-md" } as const;

/** A text box's look, for the browser controls we don't wrap. Call it while rendering. */
export function controlClass(size: keyof typeof controlSize = "md", extra?: string) {
  const kit = currentKit();
  if (kit) return cx(kit.controlClass(size), extra);
  return cx(controlBase, controlSize[size], extra);
}

export interface InputProps extends Omit<ComponentPropsWithoutRef<"input">, "size"> {
  size?: keyof typeof controlSize;
  /** Monospace, for codes, PANs, folio numbers and tokens. */
  mono?: boolean;
  /** An icon inside the box at the start, such as a magnifier for a search box. */
  icon?: ReactNode;
  /** Something inside the box at the end: a clear button or a key hint. */
  end?: ReactNode;
}

/** A text box. Inside a <Field> it takes the field's label, description and error. */
const OwnInput = forwardRef<HTMLInputElement, InputProps>(function Input(
  { size = "md", mono, icon, end, className, ...rest },
  ref,
) {
  const input = (
    <BaseInput
      ref={ref}
      className={controlClass(size, cx(mono && "font-mono", icon != null && "pl-8", end != null && "pr-8", className))}
      {...rest}
    />
  );
  if (icon == null && end == null) return input;
  return (
    <span className="relative flex w-full min-w-0 items-center">
      {icon && (
        <span className="pointer-events-none absolute left-2.5 flex text-ink-muted [&_svg]:size-3.5">{icon}</span>
      )}
      {input}
      {end && <span className="absolute right-0.5 flex items-center">{end}</span>}
    </span>
  );
});

const OwnTextarea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<"textarea">>(function Textarea(
  { className, ...rest },
  ref,
) {
  // Through Base UI's input, so a Field names it and ties its error to it.
  return (
    <BaseInput
      render={<textarea ref={ref} {...rest} />}
      className={cx(controlBase, "min-h-20 px-2.5 py-2 text-base", className)}
    />
  );
});

export interface FieldProps {
  label: ReactNode;
  /** A line under the control that says what to enter or why. */
  description?: ReactNode;
  /** Shown in red under the control and announced; marks the control invalid. */
  error?: ReactNode;
  /** Adds "Optional" after the label; fields are taken as required otherwise. */
  optional?: boolean;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

/** A label, a control, and the words around it, wired together for screen readers. */
function OwnField({ label, description, error, optional, disabled, className, children }: FieldProps) {
  return (
    <BaseField.Root invalid={Boolean(error)} disabled={disabled} className={cx("flex flex-col gap-1", className)}>
      <BaseField.Label className="text-sm font-semibold text-ink data-disabled:opacity-50">
        {label}
        {optional && <span className="ml-1.5 font-normal text-ink-muted">Optional</span>}
      </BaseField.Label>
      {children}
      {description && <BaseField.Description className="text-xs text-ink-muted">{description}</BaseField.Description>}
      {error && (
        <BaseField.Error match className="text-xs text-error">
          {error}
        </BaseField.Error>
      )}
    </BaseField.Root>
  );
}

export const Field = themed("Field", OwnField);

export const Input = themed("Input", OwnInput);

export const Textarea = themed("Textarea", OwnTextarea);
