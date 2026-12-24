import * as lucide from "./lucide";
import { useTheme } from "../../theme/store";

export type IconProps = { className?: string; strokeWidth?: number; "aria-hidden"?: boolean | "true" };

/** An icon by its job. A theme with its own icon set draws its own; the rest draw Lucide's. */
function icon(name: keyof typeof lucide) {
  function Icon(props: IconProps) {
    const Glyph = useTheme().kit?.icons[name] ?? lucide[name];
    return <Glyph {...props} />;
  }
  Icon.displayName = name;
  return Icon;
}

export const Activity = icon("Activity");
export const AlertTriangle = icon("AlertTriangle");
export const ArrowDown = icon("ArrowDown");
export const ArrowLeftRight = icon("ArrowLeftRight");
export const ArrowRight = icon("ArrowRight");
export const ArrowUp = icon("ArrowUp");
export const ArrowUpRight = icon("ArrowUpRight");
export const BookOpen = icon("BookOpen");
export const Bot = icon("Bot");
export const Check = icon("Check");
export const CheckCircle2 = icon("CheckCircle2");
export const ChevronDown = icon("ChevronDown");
export const ChevronRight = icon("ChevronRight");
export const ChevronUp = icon("ChevronUp");
export const CircleAlert = icon("CircleAlert");
export const CircleCheck = icon("CircleCheck");
export const Clock = icon("Clock");
export const Copy = icon("Copy");
export const Database = icon("Database");
export const Download = icon("Download");
export const ExternalLink = icon("ExternalLink");
export const Eye = icon("Eye");
export const EyeOff = icon("EyeOff");
export const FileSpreadsheet = icon("FileSpreadsheet");
export const FileText = icon("FileText");
export const HardDrive = icon("HardDrive");
export const HelpCircle = icon("HelpCircle");
export const Inbox = icon("Inbox");
export const Info = icon("Info");
export const KeyRound = icon("KeyRound");
export const Keyboard = icon("Keyboard");
export const Layers = icon("Layers");
export const LayoutDashboard = icon("LayoutDashboard");
export const LoaderCircle = icon("LoaderCircle");
export const Lock = icon("Lock");
export const LogOut = icon("LogOut");
export const Minus = icon("Minus");
export const MoreHorizontal = icon("MoreHorizontal");
export const Network = icon("Network");
export const Palette = icon("Palette");
export const Pause = icon("Pause");
export const Pencil = icon("Pencil");
export const PieChart = icon("PieChart");
export const Play = icon("Play");
export const Plus = icon("Plus");
export const Puzzle = icon("Puzzle");
export const RefreshCw = icon("RefreshCw");
export const RotateCcw = icon("RotateCcw");
export const Search = icon("Search");
export const Settings = icon("Settings");
export const Shield = icon("Shield");
export const ShieldCheck = icon("ShieldCheck");
export const Sliders = icon("Sliders");
export const Sparkles = icon("Sparkles");
export const SunMoon = icon("SunMoon");
export const Trash2 = icon("Trash2");
export const TrendingDown = icon("TrendingDown");
export const TrendingUp = icon("TrendingUp");
export const TriangleAlert = icon("TriangleAlert");
export const Undo2 = icon("Undo2");
export const Upload = icon("Upload");
export const Users = icon("Users");
export const X = icon("X");
