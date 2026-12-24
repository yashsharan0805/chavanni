import { AlertDialog as BaseAlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { X } from "./icons";
import { useState, type ReactElement, type ReactNode } from "react";
import { useTheme } from "../../theme/store";
import { Button, IconButton, type ButtonVariant } from "./Button";
import { Callout } from "./Callout";
import { cx } from "./cx";
import { themed } from "./themed";
import { itemClass, popupClass } from "./Select";

/* Tooltip ---------------------------------------------------------------------------------- */

/** Wrap the app once so tooltips share one delay: the second tip opens at once. */
export const TooltipProvider = BaseTooltip.Provider;

export interface TooltipProps {
  content: ReactNode;
  children: ReactElement;
}

/**
 * A few words naming what an icon does. Opens on hover and on keyboard focus; never holds
 * anything a person must read to finish a task (use Popover for that).
 */
function OwnTooltip({ content, children }: TooltipProps) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner sideOffset={6} className="z-(--z-tooltip)">
          <BaseTooltip.Popup
            className={cx(
              "max-w-64 rounded-item bg-ink px-2 py-1 text-xs text-surface shadow-raised origin-(--transform-origin)",
              "motion-pop data-starting-style:opacity-0 data-starting-style:scale-95",
              "data-ending-style:opacity-0 data-instant:transition-none motion-reduce:transition-none",
            )}
          >
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}

/* Popover ---------------------------------------------------------------------------------- */

export interface PopoverProps {
  trigger: ReactElement;
  title?: ReactNode;
  children: ReactNode;
  /** Opens on hover as well as on click, tap and keyboard; for explanations beside a figure. */
  openOnHover?: boolean;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  className?: string;
}

interface OpenState {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** An explanation or a small form anchored to what opened it. Escape and a click outside close it. */
export function Popover(props: PopoverProps) {
  // Held here, outside the themed part, so choosing a theme inside a popover doesn't close it.
  const [open, setOpen] = useState(false);
  const Body = useTheme().kit?.Popover ?? OwnPopover;
  return <Body {...props} open={open} onOpenChange={setOpen} />;
}

function OwnPopover({ trigger, title, children, openOnHover, side = "bottom", align = "center", className, open, onOpenChange }: PopoverProps & OpenState) {
  return (
    <BasePopover.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <BasePopover.Trigger render={trigger} openOnHover={openOnHover} delay={150} />
      <BasePopover.Portal>
        <BasePopover.Positioner sideOffset={6} side={side} align={align} collisionPadding={8} className="z-(--z-popover)">
          <BasePopover.Popup
            className={cx(
              popupClass,
              "w-72 max-w-[calc(100vw-16px)] p-3 text-sm leading-relaxed",
              className,
            )}
          >
            {title && <BasePopover.Title className="mb-1 text-sm font-semibold text-ink">{title}</BasePopover.Title>}
            <div className="text-ink-muted">{children}</div>
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

/* Dialog ----------------------------------------------------------------------------------- */

const backdropClass =
  "fixed inset-0 z-(--z-dialog) bg-scrim motion-fade " +
  "data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none";

const dialogPopupClass =
  "fixed left-1/2 top-[12vh] z-(--z-dialog) w-[min(520px,calc(100vw-32px))] max-h-[76vh] -translate-x-1/2 overflow-y-auto " +
  "rounded-popup border border-rule-strong bg-surface-raised p-5 text-ink shadow-overlay outline-none " +
  "motion-enter data-starting-style:opacity-0 data-starting-style:translate-y-2 " +
  "data-ending-style:opacity-0 motion-reduce:transition-none";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Buttons along the bottom, right-aligned; the primary one last. */
  footer?: ReactNode;
  className?: string;
}

/** A task that needs the whole of a person's attention before they go back to the page. */
function OwnDialog({ open, onOpenChange, title, description, children, footer, className }: DialogProps) {
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={backdropClass} />
        <BaseDialog.Popup className={cx(dialogPopupClass, className)}>
          <div className="flex items-start justify-between gap-4">
            <BaseDialog.Title className="text-xl text-ink">{title}</BaseDialog.Title>
            <BaseDialog.Close render={<IconButton label="Close" size="sm" className="-mr-1.5 -mt-0.5"><X /></IconButton>} />
          </div>
          {description && <BaseDialog.Description className="mt-1 text-base text-ink-muted">{description}</BaseDialog.Description>}
          {children && <div className="mt-4">{children}</div>}
          {footer && <div className="mt-5 flex flex-wrap justify-end gap-2">{footer}</div>}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** What will happen, in plain words, including whether it can be undone. */
  description: ReactNode;
  /** Why the last try failed. The dialog stays open so they can try again. */
  error?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  /** "danger" for a step that removes something. */
  tone?: "primary" | "danger";
  busy?: boolean;
}

/** Asks before a step that is hard to take back. Focus starts on Cancel. */
function OwnConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  error,
  confirmLabel,
  cancelLabel = "Cancel",
  onConfirm,
  tone = "primary",
  busy,
}: ConfirmDialogProps) {
  const variant: ButtonVariant = tone === "danger" ? "danger" : "primary";
  return (
    <BaseAlertDialog.Root open={open} onOpenChange={(next) => (next || !busy) && onOpenChange(next)}>
      <BaseAlertDialog.Portal>
        <BaseAlertDialog.Backdrop className={backdropClass} />
        <BaseAlertDialog.Popup className={cx(dialogPopupClass, "w-[min(440px,calc(100vw-32px))]")}>
          <BaseAlertDialog.Title className="text-xl text-ink">{title}</BaseAlertDialog.Title>
          <BaseAlertDialog.Description render={<div />} className="mt-1.5 space-y-2 text-base text-ink-muted">{description}</BaseAlertDialog.Description>
          {error && <Callout tone="error" className="mt-3">{error}</Callout>}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <BaseAlertDialog.Close render={<Button variant="secondary" disabled={busy}>{cancelLabel}</Button>} />
            <Button variant={variant} loading={busy} onClick={onConfirm}>
              {confirmLabel}
            </Button>
          </div>
        </BaseAlertDialog.Popup>
      </BaseAlertDialog.Portal>
    </BaseAlertDialog.Root>
  );
}

/* Menu ------------------------------------------------------------------------------------- */

export interface MenuItem {
  label: ReactNode;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** Shows the item in red; for removing something. */
  danger?: boolean;
}

export interface MenuProps {
  trigger: ReactElement;
  items: MenuItem[];
  align?: "start" | "end";
}

/** A list of actions behind one button, for actions that don't each need a place on the page. */
function OwnMenu({ trigger, items, align = "end" }: MenuProps) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={4} align={align} className="z-(--z-popover)">
          <BaseMenu.Popup className={cx(popupClass, "min-w-44")}>
            {items.map((item, i) => (
              <BaseMenu.Item
                key={i}
                disabled={item.disabled}
                onClick={item.onSelect}
                className={cx(itemClass, "pl-2.5 [&_svg]:size-3.5 [&_svg]:text-ink-muted", item.danger && "text-loss [&_svg]:text-loss")}
              >
                {item.icon}
                {item.label}
              </BaseMenu.Item>
            ))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

export const Tooltip = themed("Tooltip", OwnTooltip);

export const Dialog = themed("Dialog", OwnDialog);

export const ConfirmDialog = themed("ConfirmDialog", OwnConfirmDialog);

export const Menu = themed("Menu", OwnMenu);
