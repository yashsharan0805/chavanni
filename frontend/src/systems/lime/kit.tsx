import "./styles.css";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { Input as InputPrimitive } from "@base-ui/react/input";
import type { InputProps } from "../../components/ui/Field";
import type { NativeSelectProps } from "../../components/ui/Select";
import { createKit } from "../kit";
import { ChevronDown, ErrorFilled, Icon, Information, CheckmarkFilled, WarningFilled } from "./icon";
import { icons } from "./icons";
import { cn } from "./lib/utils";
import { AlertDialog, AlertDialogContent } from "./ui/alert-dialog";
import { Badge } from "./ui/badge";
import { Button, buttonVariants } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldLabel } from "./ui/field";
import { Input as TextInput, fieldControl } from "./ui/input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover";
import { Segmented, SegmentedItem } from "./ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger } from "./ui/select";
import { Switch } from "./ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { Textarea } from "./ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

/* Lime has no alert and no text box with an icon inside, so these two are built from its tokens. */
const alertLook = {
  neutral: { box: "bg-x-surface text-fg", icon: Information, tint: "text-fg-3" },
  ok: { box: "bg-success-tint text-fg", icon: CheckmarkFilled, tint: "text-success-text" },
  warn: { box: "bg-warn-tint text-fg", icon: WarningFilled, tint: "text-warn-text" },
  fail: { box: "bg-danger-tint text-fg", icon: ErrorFilled, tint: "text-danger-text" },
};

function Alert({ status = "neutral", announce, role, className, children }: { status?: keyof typeof alertLook; announce?: boolean; role?: string; className?: string; children?: ReactNode }) {
  const look = alertLook[status];
  return (
    <div role={role ?? (announce ? "alert" : undefined)} className={cn("flex w-full min-w-0 flex-wrap items-start gap-3 rounded-panel p-4 text-1sm", look.box, className)}>
      <Icon icon={look.icon} size={20} className={look.tint} />
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">{children}</div>
    </div>
  );
}

function Input({ size = "md", icon, end, mono, className, ...rest }: InputProps) {
  const field = <TextInput size={size} className={cn(icon && "ps-10", end && "pe-16", mono && "font-mono", !icon && !end && className)} {...(rest as object)} />;
  if (!icon && !end) return field;
  return (
    <div className={cn("relative w-full min-w-0", className)}>
      {icon && <span className="pointer-events-none absolute inset-y-0 start-3 z-1 flex items-center text-fg-3">{icon}</span>}
      {field}
      {end && <span className="absolute inset-y-0 end-3 flex items-center text-fg-3">{end}</span>}
    </div>
  );
}

function NativeSelect({ size = "md", fullWidth = true, mono, className, children, ...rest }: NativeSelectProps) {
  return (
    <div className={cn("relative min-w-0", fullWidth ? "w-full" : "w-fit shrink-0 [&_select]:w-auto", className)}>
      <InputPrimitive
        render={<select>{children}</select>}
        className={cn(fieldControl({ size }), "appearance-none pe-9", mono && "font-mono", mono && size === "sm" && "text-1xs")}
        {...(rest as object)}
      />
      <Icon icon={ChevronDown} size={16} className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-fg-3" />
    </div>
  );
}

function Label({ optional, children, ...rest }: ComponentProps<typeof FieldLabel> & { optional?: boolean }) {
  return (
    <FieldLabel {...rest}>
      {children as ReactNode}
      {optional && <span className="ms-1.5 font-normal text-fg-3">Optional</span>}
    </FieldLabel>
  );
}

export const kit = createKit({
  scope: "lime",
  middle: "md",
  parts: {
    Button, Badge, Alert,
    AlertTitle: (p: object) => <p className="font-semibold" {...p} />,
    AlertDescription: (p: object) => <div className="text-fg-2" {...p} />,
    AlertAction: (p: object) => <div className="mt-2 flex flex-wrap items-center gap-2" {...p} />,
    Field, FieldLabel: Label, FieldDescription, FieldError, Textarea,
    Select, SelectTrigger: ({ children, ...p }: { children?: ReactElement<{ placeholder?: string }> }) => <SelectTrigger placeholder={children?.props.placeholder} {...p} />,
    SelectValue: () => null, SelectContent, SelectItem,
    SegmentedControl: ({ size, ...p }: { size?: string }) => <Segmented size={size === "sm" ? "sm" : "md"} {...p} />,
    SegmentedControlItem: SegmentedItem, Switch, Checkbox,
    Tabs, TabsList, TabsTrigger, TabsContent,
    Tooltip, TooltipTrigger, TooltipContent,
    Popover, PopoverTrigger, PopoverContent, PopoverTitle,
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
    DialogBody: (p: object) => <div className="flex min-w-0 flex-col gap-4" {...p} />,
    ConfirmRoot: AlertDialog, ConfirmContent: AlertDialogContent,
    DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
  },
  Input,
  NativeSelect,
  icons,
  buttonClass: ({ variant, size }) => buttonVariants({ variant: variant as "primary", size: size as "md" }),
  surface: {
    popover: "rounded-panel bg-raised p-4 text-1sm text-fg shadow-menu outline-none",
    dialog: "overflow-hidden rounded-sheet bg-raised text-fg shadow-overlay outline-none",
    sheet: "",
  },
  controlClass: (size) => fieldControl({ size: size as "md" }),
  buttons: {
    primary: { variant: "primary" },
    secondary: { variant: "secondary", className: "aria-pressed:bg-surface-3" },
    ghost: { variant: "ghost" },
    "ghost-danger": { variant: "ghost", className: "text-danger-text" },
    danger: { variant: "destructive" },
    "danger-quiet": { variant: "secondary", className: "text-danger-text" },
    link: { variant: "link" },
  },
  badges: { neutral: "neutral", accent: "accent", gain: "success", loss: "danger", warning: "warn", highlight: "warn", error: "danger" },
  outlineBadge: "outline",
  alerts: { info: "neutral", warning: "warn", error: "fail", success: "ok" },
  text: { label: "text-1sm font-medium text-fg", hint: "text-1xs text-fg-3", code: "font-mono text-1xs" },
  card: { outer: "bg-x-surface text-fg rounded-panel", inner: "", pad: "p-5" },
  menuDanger: { destructive: true },
  tabs: { className: "overflow-x-auto overflow-y-hidden [scrollbar-width:none]" },
});
