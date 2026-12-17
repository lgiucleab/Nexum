/**
 * The app's small interface icons, all from Lucide (the one interface icon set),
 * under the short names the app has always used. They take the text colour
 * around them and default to 14px; `width`/`height` still override the size.
 * Brand logos are not here: AI ones are Lobe Icons (see ClientBadge), services
 * are Simple Icons (see ServiceLogo).
 */
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  Clock,
  Code,
  Copy,
  Ellipsis,
  File,
  Gauge,
  GitBranch,
  GripVertical,
  Laptop,
  Lock,
  type LucideIcon,
  type LucideProps,
  Paperclip,
  Play,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Square,
  SquareArrowOutUpRight,
  SquareTerminal,
  X,
} from "lucide-react";

/** A Lucide icon at the app's default size, hidden from screen readers (labels sit on the button). */
function icon(Icon: LucideIcon, extra: LucideProps = {}) {
  /** The icon component. */
  const Small = (p: LucideProps) => <Icon size={14} aria-hidden="true" {...extra} {...p} />;
  return Small;
}

/** A cross, for closing. */
export const XIcon = icon(X);
/** A plus sign, for adding. */
export const PlusIcon = icon(Plus);
/** A magnifier, for search. */
export const SearchIcon = icon(Search);
/** A right chevron; rotate it with a class to point down. */
export const ChevronIcon = icon(ChevronRight);
/** A check mark, for done or allowed. */
export const CheckIcon = icon(Check);
/** An upward arrow, for sending. */
export const ArrowUpIcon = icon(ArrowUp);
/** A clock face, for sending later. */
export const ClockIcon = icon(Clock);
/** A filled square, for stopping. */
export const StopIcon = icon(Square, { fill: "currentColor" });
/** Two overlapping sheets, for copying. */
export const CopyIcon = icon(Copy);
/** A branch, for git branches. */
export const BranchIcon = icon(GitBranch);
/** Two columns of dots, for dragging. */
export const GripIcon = icon(GripVertical);
/** A filled right-pointing triangle, for running. */
export const PlayIcon = icon(Play, { fill: "currentColor" });
/** A terminal prompt, for shells. */
export const TerminalIcon = icon(SquareTerminal);
/** Three dots in a row, for a menu. */
export const DotsIcon = icon(Ellipsis);
/** A puzzle piece, for plugins. */
export const PuzzleIcon = icon(Puzzle);
/** A gauge, for the limits screen. */
export const GaugeIcon = icon(Gauge);
/** A circular arrow, for refreshing. */
export const RefreshIcon = icon(RefreshCw);
/** A right arrow, for "becomes". */
export const ArrowRightIcon = icon(ArrowRight);
/** A padlock, for encryption. */
export const LockIcon = icon(Lock);
/** A laptop, for devices. */
export const DeviceIcon = icon(Laptop);
/** An arrow leaving a box, for opening in another app. */
export const OpenIcon = icon(SquareArrowOutUpRight);
/** A paperclip, for attaching files. */
export const ClipIcon = icon(Paperclip);
/** A page, for an attached file. */
export const FileIcon = icon(File);
/** Angle brackets, for a changed code file. */
export const CodeIcon = icon(Code);
