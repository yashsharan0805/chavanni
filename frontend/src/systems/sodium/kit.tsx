import "./styles.css";
import type { InputProps } from "../../components/ui/Field";
import type { NativeSelectProps } from "../../components/ui/Select";
import { createKit } from "../kit";
import { icons } from "./icons";
import { overlayMotion, overlaySurface } from "./lib/overlay";
import { cn } from "./lib/utils";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "./ui/alert";
import { Button, buttonVariants } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldLabel } from "./ui/field";
import { Input as TextInput } from "./ui/input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover";
import { SegmentedControl, SegmentedControlItem } from "./ui/segmented-control";
import { NativeSelect as BrowserSelect, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, fieldTriggerClass, fieldTriggerSize } from "./ui/select";
import { Switch } from "./ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { Tag } from "./ui/tag";
import { Textarea } from "./ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

const size = { sm: "sm", md: "default", lg: "lg" } as const;

function Input({ size: s = "md", icon, end, mono, className, ...rest }: InputProps) {
  return <TextInput size={size[s]} leading={icon ?? undefined} trailing={end ?? undefined} mono={mono} className={className} {...(rest as object)} />;
}

function NativeSelect({ size: s = "md", fullWidth = true, mono, className, ...rest }: NativeSelectProps) {
  return <BrowserSelect size={size[s]} className={cn(!fullWidth && "w-fit shrink-0 [&_select]:w-auto", mono && "type-code-sm", className)} {...rest} />;
}

const asText = "h-auto min-h-0 px-0 underline decoration-1 underline-offset-2 hover:not-data-disabled:bg-transparent";

export const kit = createKit({
  scope: "sodium",
  parts: {
    Button, Badge: Tag, Alert, AlertTitle, AlertDescription, AlertAction,
    Field, FieldLabel, FieldDescription, FieldError, Textarea,
    Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
    SegmentedControl, SegmentedControlItem, Switch, Checkbox,
    Tabs, TabsList, TabsTrigger, TabsContent,
    Tooltip, TooltipTrigger, TooltipContent,
    Popover, PopoverTrigger, PopoverContent, PopoverTitle,
    Dialog, DialogContent, DialogHeader, DialogDescription,
    // Sodium cuts a long title short; ours are questions, so they wrap.
    DialogTitle: (props: object) => <DialogTitle className="py-2 text-clip" {...props} />,
    DialogBody, DialogFooter,
    ConfirmRoot: (props: object) => <Dialog role="alertdialog" {...props} />,
    ConfirmContent: (props: object) => <DialogContent size="sm" {...props} />,
    DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
  },
  Input,
  NativeSelect,
  icons,
  buttonClass: ({ variant, size: s }) => buttonVariants({ variant: variant as "primary", size: s as "default" }),
  surface: { popover: cn(overlaySurface, overlayMotion, "p-4 type-body-sm"), dialog: cn(overlaySurface, overlayMotion, "overflow-hidden"), sheet: "" },
  controlClass: (s) => cn(fieldTriggerClass, fieldTriggerSize[s as "default"], "cursor-text"),
  buttons: {
    primary: { variant: "primary" },
    secondary: { variant: "secondary", className: "aria-pressed:bg-pressed" },
    ghost: { variant: "ghost" },
    "ghost-danger": { variant: "ghost", className: "text-fail-text" },
    danger: { variant: "destructive" },
    "danger-quiet": { variant: "secondary", className: "text-fail-text" },
    link: { variant: "ghost", className: asText },
  },
  badges: { neutral: "neutral", accent: "neutral", gain: "ok", loss: "fail", warning: "warn", highlight: "warn", error: "fail" },
  outlineBadge: "outline",
  alerts: { info: "neutral", warning: "warn", error: "fail", success: "ok" },
  text: { label: "type-body-sm text-text-1", hint: "type-caption text-text-2", code: "type-code-sm" },
  card: { outer: "frame text-text-1", inner: "", pad: "p-inset" },
});
