import { useId, type ComponentType, type ElementType, type ReactNode } from "react";
import type { ButtonProps, ButtonSize, ButtonVariant, IconButtonProps } from "../components/ui/Button";
import type { BadgeProps, Tone } from "../components/ui/Badge";
import type { CalloutProps, CalloutTone } from "../components/ui/Callout";
import type { FieldProps, InputProps } from "../components/ui/Field";
import type { ConfirmDialogProps, DialogProps, MenuProps, PopoverProps, TooltipProps } from "../components/ui/Overlay";
import type { SegmentedControlProps } from "../components/ui/SegmentedControl";
import type { NativeSelectProps, SelectProps } from "../components/ui/Select";
import type { CheckboxProps, SwitchProps } from "../components/ui/Switch";
import type { TabPanelProps, TabsProps } from "../components/ui/Tabs";

/*
 * A kit is one design system's own components behind our component calls. Screens go on writing
 * <Button variant="primary">; when a theme has a kit, that call draws the system's real button, with
 * its real structure, states and icons. The systems' source is in the folders beside this file, as
 * published by design.how; scripts/vendor-systems.py copies it, so don't edit those files by hand.
 *
 * The systems name their parts nearly alike, so one mapping (createKit) serves all four, and
 * each kit.tsx says only where its system differs.
 */

/** A system's component. Each has its own props, so the mapping below is the one place they meet. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Part = ElementType<any>;

export interface Parts {
  Button: Part;
  Badge: Part;
  Alert: Part;
  AlertTitle: Part;
  AlertDescription: Part;
  AlertAction: Part;
  Field: Part;
  FieldLabel: Part;
  FieldDescription: Part;
  FieldError: Part;
  Textarea: Part;
  Select: Part;
  SelectTrigger: Part;
  SelectValue: Part;
  SelectContent: Part;
  SelectItem: Part;
  SegmentedControl: Part;
  SegmentedControlItem: Part;
  Switch: Part;
  Checkbox: Part;
  Tabs: Part;
  TabsList: Part;
  TabsTrigger: Part;
  TabsContent: Part;
  Tooltip: Part;
  TooltipTrigger: Part;
  TooltipContent: Part;
  Popover: Part;
  PopoverTrigger: Part;
  PopoverContent: Part;
  PopoverTitle: Part;
  Dialog: Part;
  DialogContent: Part;
  DialogHeader: Part;
  DialogTitle: Part;
  DialogDescription: Part;
  DialogBody: Part;
  DialogFooter: Part;
  ConfirmRoot: Part;
  ConfirmContent: Part;
  DropdownMenu: Part;
  DropdownMenuTrigger: Part;
  DropdownMenuContent: Part;
  DropdownMenuItem: Part;
}

export interface Look {
  variant: string;
  className?: string;
}

export interface KitOptions {
  /** The class that switches the system's tokens and utilities on. */
  scope: string;
  parts: Parts;
  /** The system's text box, with room for an icon before the words and something after them. */
  Input: ComponentType<InputProps>;
  NativeSelect: ComponentType<NativeSelectProps>;
  icons: Record<string, ComponentType<{ className?: string }>>;
  buttonClass: (look: { variant: string; size: string }) => string;
  controlClass: (size: string) => string;
  /** The name of the middle size: "default" in three systems, "md" in Lime. */
  middle?: string;
  buttons: Record<ButtonVariant, Look>;
  badges: Record<Tone, string>;
  outlineBadge?: string;
  alerts: Record<CalloutTone, string>;
  /** Classes for the chosen system's small print and for the words beside a tick box. */
  text: { label: string; hint: string; code: string };
  /** The two boxes of a card: its edge, and the sheet its contents sit on. */
  card: { outer: string; inner: string; pad: string };
  /** The boxes our own popups use: a small one beside a button, and a dialog with its sheet. */
  surface: { popover: string; dialog: string; sheet: string };
  menuDanger?: Record<string, unknown>;
  tabs?: Record<string, unknown>;
}

export interface Kit {
  scope: string;
  icons: KitOptions["icons"];
  card: KitOptions["card"];
  surface: KitOptions["surface"];
  buttonClass: (variant: ButtonVariant, size: ButtonSize) => string;
  controlClass: (size: "sm" | "md" | "lg") => string;
  Button: ComponentType<ButtonProps>;
  IconButton: ComponentType<IconButtonProps>;
  Badge: ComponentType<BadgeProps>;
  Callout: ComponentType<CalloutProps>;
  Field: ComponentType<FieldProps>;
  Input: ComponentType<InputProps>;
  Textarea: ElementType;
  Select: ComponentType<SelectProps<string>>;
  NativeSelect: ComponentType<NativeSelectProps>;
  SegmentedControl: ComponentType<SegmentedControlProps<string>>;
  Switch: ComponentType<SwitchProps>;
  Checkbox: ComponentType<CheckboxProps>;
  Tabs: ComponentType<TabsProps<string>>;
  TabPanel: ComponentType<TabPanelProps>;
  Tooltip: ComponentType<TooltipProps>;
  Popover: ComponentType<PopoverProps & { open: boolean; onOpenChange: (open: boolean) => void }>;
  Dialog: ComponentType<DialogProps>;
  ConfirmDialog: ComponentType<ConfirmDialogProps>;
  Menu: ComponentType<MenuProps>;
}

const join = (...names: Array<string | false | undefined>) => names.filter(Boolean).join(" ") || undefined;

export function createKit(o: KitOptions): Kit {
  const P = o.parts;
  const middle = o.middle ?? "default";
  const sizeOf = (size: "sm" | "md" | "lg" = "md") => (size === "md" ? middle : size);
  const iconSize = { sm: "icon-sm", md: "icon", lg: "icon-lg" } as const;

  function Button({ variant = "secondary", size = "md", loading, icon, iconEnd, className, children, type, ...rest }: ButtonProps) {
    const look = o.buttons[variant];
    const bare = icon == null && iconEnd == null;
    return (
      <P.Button
        type={type ?? "button"}
        variant={look.variant}
        size={sizeOf(size)}
        pending={loading}
        className={join(look.className, className)}
        {...rest}
      >
        {bare ? children : <>{icon}{children}{iconEnd}</>}
      </P.Button>
    );
  }

  function IconButton({ label, variant = "ghost", size = "md", loading, className, children, type, ...rest }: IconButtonProps) {
    const look = o.buttons[variant];
    return (
      <P.Button
        type={type ?? "button"}
        aria-label={label}
        title={label}
        variant={look.variant}
        size={iconSize[size]}
        pending={loading}
        className={join(look.className, className)}
        {...rest}
      >
        {children}
      </P.Button>
    );
  }

  function Badge({ tone = "neutral", variant = "soft", mono: _mono, caps: _caps, code, className, ...rest }: BadgeProps) {
    const outline = variant === "outline" && tone === "neutral" ? o.outlineBadge : undefined;
    return <P.Badge variant={outline ?? o.badges[tone]} className={join(code && o.text.code, className)} {...rest} />;
  }

  function Callout({ tone = "info", title, children, action, className, role }: CalloutProps) {
    return (
      <P.Alert status={o.alerts[tone]} announce={tone === "error"} role={role} className={className}>
        {title != null && <P.AlertTitle>{title}</P.AlertTitle>}
        {children != null && children !== false && <P.AlertDescription>{children}</P.AlertDescription>}
        {action != null && <P.AlertAction>{action}</P.AlertAction>}
      </P.Alert>
    );
  }

  function Field({ label, description, error, optional, disabled, className, children }: FieldProps) {
    return (
      <P.Field invalid={Boolean(error)} disabled={disabled} className={className}>
        <P.FieldLabel optional={optional}>{label}</P.FieldLabel>
        {children}
        {description && <P.FieldDescription>{description}</P.FieldDescription>}
        {error && <P.FieldError match>{error}</P.FieldError>}
      </P.Field>
    );
  }

  /** Base UI reads an empty value as "nothing chosen" and greys it. Ours can be a real choice, such as everyone. */
  const NONE = "\u2205";

  function Select({ value, onValueChange, options, label, size = "md", appearance = "box", disabled, mono, placeholder, required, name, id, className }: SelectProps<string>) {
    const chosen = value !== "" ? value : options.some((x) => x.value === "") ? NONE : null;
    return (
      <P.Select
        items={options.map((x) => ({ value: x.value || NONE, label: x.label }))}
        value={chosen}
        onValueChange={(v: string | null) => v != null && onValueChange(v === NONE ? "" : v)}
        disabled={disabled}
        required={required}
        name={name}
        id={id}
      >
        <P.SelectTrigger
          aria-label={label}
          size={sizeOf(appearance === "plain" ? "sm" : size)}
          className={join(appearance === "plain" ? "w-auto min-w-0" : "w-full min-w-0", mono && o.text.code, className)}
        >
          <P.SelectValue placeholder={placeholder} />
        </P.SelectTrigger>
        <P.SelectContent>
          {options.map((x) => (
            <P.SelectItem key={x.value} value={x.value || NONE} disabled={x.disabled} className={mono ? o.text.code : undefined}>
              {x.hint ? (
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{x.label}</span>
                  <span className={o.text.hint}>{x.hint}</span>
                </span>
              ) : (
                x.label
              )}
            </P.SelectItem>
          ))}
        </P.SelectContent>
      </P.Select>
    );
  }

  function SegmentedControl({ value, onValueChange, items, label, size = "md", fill, className }: SegmentedControlProps<string>) {
    return (
      <P.SegmentedControl
        value={value}
        onValueChange={onValueChange}
        aria-label={label}
        size={sizeOf(size)}
        fill={fill}
        className={join("overflow-x-auto [scrollbar-width:none]", className)}
      >
        {items.map((item) => (
          <P.SegmentedControlItem key={item.value} value={item.value} disabled={item.disabled} className="shrink-0">
            {item.label}
          </P.SegmentedControlItem>
        ))}
      </P.SegmentedControl>
    );
  }

  function Labelled({ control, p }: { control: (names: { "aria-labelledby"?: string; "aria-describedby"?: string }) => ReactNode; p: SwitchProps }) {
    const id = useId();
    if (!p.label) return <>{control({})}</>;
    return (
      <label className={join("inline-flex items-start gap-2", p.disabled ? "cursor-not-allowed" : "cursor-pointer", p.className)}>
        {control({ "aria-labelledby": p["aria-label"] ? undefined : `${id}-name`, "aria-describedby": p.description ? `${id}-more` : undefined })}
        <span className="flex min-w-0 flex-col gap-0.5">
          <span id={`${id}-name`} className={o.text.label}>{p.label}</span>
          {p.description && <span id={`${id}-more`} className={o.text.hint}>{p.description}</span>}
        </span>
      </label>
    );
  }

  function Switch(p: SwitchProps) {
    return (
      <Labelled
        p={p}
        control={(names) => (
          <P.Switch
            checked={p.checked}
            onCheckedChange={(next: boolean) => p.onCheckedChange(next)}
            disabled={p.disabled}
            aria-label={p["aria-label"]}
            className={p.label ? undefined : p.className}
            {...names}
          />
        )}
      />
    );
  }

  function Checkbox({ indeterminate, ...p }: CheckboxProps) {
    return (
      <Labelled
        p={p}
        control={(names) => (
          <P.Checkbox
            checked={p.checked}
            indeterminate={indeterminate}
            onCheckedChange={(next: boolean) => p.onCheckedChange(next)}
            disabled={p.disabled}
            aria-label={p["aria-label"]}
            className={p.label ? undefined : p.className}
            {...names}
          />
        )}
      />
    );
  }

  function Tabs({ value, onValueChange, items, label, className, children }: TabsProps<string>) {
    return (
      <P.Tabs value={value} onValueChange={(next: string) => onValueChange(next)} className={join("min-w-0 max-w-full", className)}>
        <P.TabsList aria-label={label} {...o.tabs}>
          {items.map((item) => (
            <P.TabsTrigger key={item.value} value={item.value} disabled={item.disabled} className="shrink-0">
              {item.label}
              {item.count !== undefined && <span className="tabular-nums opacity-60">{item.count}</span>}
            </P.TabsTrigger>
          ))}
        </P.TabsList>
        {children}
      </P.Tabs>
    );
  }

  function TabPanel({ value, className, children }: TabPanelProps) {
    return (
      <P.TabsContent value={value} className={className}>
        {children}
      </P.TabsContent>
    );
  }

  function Tooltip({ content, children }: TooltipProps) {
    return (
      <P.Tooltip>
        <P.TooltipTrigger render={children} />
        <P.TooltipContent>{content}</P.TooltipContent>
      </P.Tooltip>
    );
  }

  function Popover({ trigger, title, children, openOnHover, side = "bottom", align = "center", className, open, onOpenChange }: PopoverProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
    return (
      <P.Popover open={open} onOpenChange={(next: boolean) => onOpenChange(next)}>
        <P.PopoverTrigger render={trigger} openOnHover={openOnHover} />
        <P.PopoverContent side={side} align={align} className={join("max-w-[calc(100vw-16px)]", className)}>
          {title && <P.PopoverTitle>{title}</P.PopoverTitle>}
          <div>{children}</div>
        </P.PopoverContent>
      </P.Popover>
    );
  }

  function Dialog({ open, onOpenChange, title, description, children, footer, className }: DialogProps) {
    return (
      <P.Dialog open={open} onOpenChange={(next: boolean) => onOpenChange(next)}>
        <P.DialogContent className={className}>
          <P.DialogHeader>
            <P.DialogTitle>{title}</P.DialogTitle>
          </P.DialogHeader>
          {/* Only the body scrolls, and Sodium's header is a single line, so the words go here. */}
          {(description || children) && (
            <P.DialogBody>
              {description && <P.DialogDescription>{description}</P.DialogDescription>}
              {children}
            </P.DialogBody>
          )}
          {footer && <P.DialogFooter>{footer}</P.DialogFooter>}
        </P.DialogContent>
      </P.Dialog>
    );
  }

  function ConfirmDialog({ open, onOpenChange, title, description, error, confirmLabel, cancelLabel = "Cancel", onConfirm, tone = "primary", busy }: ConfirmDialogProps) {
    return (
      <P.ConfirmRoot open={open} onOpenChange={(next: boolean) => (next || !busy) && onOpenChange(next)}>
        <P.ConfirmContent>
          <P.DialogHeader>
            <P.DialogTitle>{title}</P.DialogTitle>
          </P.DialogHeader>
          <P.DialogBody>
            <P.DialogDescription render={<div className="space-y-2" />}>{description}</P.DialogDescription>
            {error && <Callout tone="error">{error}</Callout>}
          </P.DialogBody>
          {/* Some systems press the main button on Enter. These steps are hard to undo, so Enter cancels. */}
          <P.DialogFooter data-default-action="dismiss">
            <Button size="sm" data-dialog-action="dismiss" disabled={busy} onClick={() => onOpenChange(false)}>
              {cancelLabel}
            </Button>
            <Button size="sm" data-dialog-action="primary" variant={tone === "danger" ? "danger" : "primary"} loading={busy} onClick={onConfirm}>
              {confirmLabel}
            </Button>
          </P.DialogFooter>
        </P.ConfirmContent>
      </P.ConfirmRoot>
    );
  }

  function Menu({ trigger, items, align = "end" }: MenuProps) {
    return (
      <P.DropdownMenu>
        <P.DropdownMenuTrigger render={trigger} />
        <P.DropdownMenuContent align={align}>
          {items.map((item, i) => (
            <P.DropdownMenuItem key={i} disabled={item.disabled} onClick={item.onSelect} {...(item.danger ? (o.menuDanger ?? { variant: "destructive" }) : {})}>
              {item.icon}
              {item.label}
            </P.DropdownMenuItem>
          ))}
        </P.DropdownMenuContent>
      </P.DropdownMenu>
    );
  }

  return {
    scope: o.scope,
    icons: o.icons,
    card: o.card,
    surface: o.surface,
    buttonClass: (variant, size) => {
      const look = o.buttons[variant];
      return join(o.buttonClass({ variant: look.variant, size: sizeOf(size) }), look.className) ?? "";
    },
    controlClass: (size) => o.controlClass(sizeOf(size)),
    Button,
    IconButton,
    Badge,
    Callout,
    Field,
    Input: o.Input,
    Textarea: P.Textarea,
    Select,
    NativeSelect: o.NativeSelect,
    SegmentedControl,
    Switch,
    Checkbox,
    Tabs,
    TabPanel,
    Tooltip,
    Popover,
    Dialog,
    ConfirmDialog,
    Menu,
  };
}
