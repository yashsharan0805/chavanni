import { Button as BaseButton } from "@base-ui/react/button";
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { cx } from "./cx";
import { currentKit } from "../../theme/store";
import { Spinner } from "./Spinner";
import { themed } from "./themed";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "ghost-danger" | "danger" | "danger-quiet" | "link";
export type ButtonSize = "sm" | "md" | "lg";

/*
 * One action per view is primary (the theme's filled, finished button). Everything else is secondary (ruled outline)
 * or ghost (text only, for toolbars and rows). Danger is for the step that removes something,
 * danger-quiet for the button that opens that step. ghost-danger is a toolbar or row button that
 * removes something: quiet until hovered. A secondary button with aria-pressed is a toggle.
 */
const variantClass: Record<ButtonVariant, string> = {
  primary:
    "control-text primary-finish border",
  secondary:
    "control-text bg-button text-ink border border-rule-button hover:bg-button-hover hover:border-ink-muted " +
    "aria-pressed:border-accent aria-pressed:text-accent",
  ghost: "control-text bg-transparent text-ink-muted border border-transparent hover:bg-surface-hover hover:text-ink",
  "ghost-danger": "control-text bg-transparent text-ink-muted border border-transparent hover:bg-loss-soft hover:text-loss",
  danger: "control-text bg-loss text-loss-ink border border-loss hover:bg-loss/90",
  "danger-quiet":
    "control-text bg-transparent text-loss border border-loss/50 hover:bg-loss-soft hover:border-loss",
  link: "bg-transparent text-accent border-0 underline-offset-2 hover:underline h-auto px-0",
};

const sizeClass: Record<ButtonSize, string> = {
  sm: "h-7 px-2.5 gap-1.5 text-sm",
  md: "h-8 px-3 gap-1.5 text-base",
  lg: "h-10 px-4 gap-2 text-md",
};

export const buttonBase =
  "inline-flex items-center justify-center shrink-0 whitespace-nowrap select-none rounded-control font-semibold " +
  "motion-press " +
  "active:translate-y-px data-disabled:cursor-not-allowed data-disabled:opacity-50 " +
  "data-disabled:active:translate-y-0 [&_svg]:size-3.5 [&_svg]:shrink-0";

function ownClass(variant: ButtonVariant, size: ButtonSize, extra?: string) {
  return cx(buttonBase, sizeClass[size], variantClass[variant], extra);
}

/** The button's look for a link that goes somewhere. Call it while rendering, so it follows the theme. */
export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "md", extra?: string) {
  const kit = currentKit();
  return kit ? cx(kit.buttonClass(variant, size), extra) : ownClass(variant, size, extra);
}

export interface ButtonProps extends Omit<ComponentPropsWithoutRef<"button">, "className"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner in place of the icon and ignores presses, at full strength so it doesn't read as disabled. */
  loading?: boolean;
  /** An icon before the label. Sized by the button. */
  icon?: ReactNode;
  /** An icon after the label, such as an arrow for a link out. */
  iconEnd?: ReactNode;
  className?: string;
}

const OwnButton = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", loading = false, icon, iconEnd, disabled, className, children, type, ...rest },
  ref,
) {
  return (
    <BaseButton
      ref={ref}
      type={type ?? "button"}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      className={ownClass(variant, size, cx(loading && "cursor-progress", className))}
      {...rest}
      onClick={loading ? (e) => e.preventDefault() : rest.onClick}
    >
      {loading ? <Spinner /> : icon}
      {children}
      {iconEnd}
    </BaseButton>
  );
});

export const Button = themed("Button", OwnButton);

export interface IconButtonProps extends Omit<ButtonProps, "icon" | "iconEnd" | "children"> {
  /** Read by screen readers and shown as the tooltip text; required because the button has no words. */
  label: string;
  children: ReactNode;
}

const iconSizeClass: Record<ButtonSize, string> = {
  sm: "size-7",
  md: "size-8",
  lg: "size-10",
};

const OwnIconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, variant = "ghost", size = "md", loading, disabled, className, children, type, ...rest },
  ref,
) {
  return (
    <BaseButton
      ref={ref}
      type={type ?? "button"}
      aria-label={label}
      title={label}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      className={cx(buttonBase, iconSizeClass[size], variantClass[variant], loading && "cursor-progress", className)}
      {...rest}
      onClick={loading ? (e) => e.preventDefault() : rest.onClick}
    >
      {loading ? <Spinner /> : children}
    </BaseButton>
  );
});

/** A square button holding one icon. */
export const IconButton = themed("IconButton", OwnIconButton);
