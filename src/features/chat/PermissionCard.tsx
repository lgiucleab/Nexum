/**
 * A permission request: while open, a small card with one muted paragraph
 * saying exactly what the agent wants, one question, and Allow (with a ⌄ menu
 * for "Always allow in this project") and Deny. Once answered (here, from the
 * phone or automatically) it shrinks to one dim line saying what was decided.
 */
import { useTranslation } from "react-i18next";
import { CheckIcon, ChevronIcon, XIcon } from "../../components/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { cn } from "../../lib/cn";
import type { ClientKind, PermissionDecision } from "../../lib/api";
import { DOT } from "./format";
import { describePermission } from "./permissionText";
import type { Item } from "./transcript";

/** Props: the permission item, the session's CLI, and what answering calls. */
type Props = {
  item: Extract<Item, { kind: "permission" }>;
  client: ClientKind;
  onAnswer: (requestId: string, decision: PermissionDecision) => void;
};

/** The sentence start and question keys for each kind of request. */
const KEYS = {
  command: ["chat.permission.run", "chat.permission.askRun"],
  edit: ["chat.permission.edit", "chat.permission.askEdit"],
  web: ["chat.permission.open", "chat.permission.askOpen"],
  other: ["chat.permission.use", "chat.permission.askUse"],
} as const;

/** Signs before an edit's line counts (symbols, not words). */
const PLUS = "+";
const MINUS = "−";

/** Shared look of the card's small buttons (about 30px tall, 13px text). */
const BUTTON =
  "inline-flex h-[30px] items-center text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** The card, or the answered/expired line. */
export function PermissionCard({ item, client, onAnswer }: Props) {
  const { t } = useTranslation();
  const name = t(`clients.${client}`);
  const d = describePermission(name, item.tool, item.input);
  if (item.state === "open") {
    const [said, ask] = KEYS[d.kind];
    const vars = { client: name, tool: item.tool };
    // "Use {tool}" with no telling field already names the tool: no code after it.
    const showSubject = !(d.kind === "other" && d.subject === item.tool);
    return (
      <div className="max-w-[520px] rounded-[14px] border border-border bg-card px-4 py-3.5 focus-within:border-attention/60">
        <p className="text-[14px] leading-[1.55] text-muted-foreground select-text">
          {t(said, vars)}{" "}
          {showSubject && (
            <code
              title={d.detail ?? undefined}
              // Shown whole (an approval must not hide part of what it approves), but
              // a huge command scrolls inside its own box instead of stretching the card.
              className="inline-block max-h-40 max-w-full overflow-auto rounded-[5px] bg-muted px-1.5 py-0.5 align-bottom font-mono text-[12.5px] break-all whitespace-pre-wrap text-foreground"
            >
              {d.subject}
            </code>
          )}
          {d.added !== undefined && (
            <>
              {" "}
              <span className="font-mono text-[12.5px] text-green">{PLUS + d.added}</span>{" "}
              <span className="font-mono text-[12.5px] text-red">{MINUS + (d.removed ?? 0)}</span>
            </>
          )}
          {d.reason && <> {t("chat.permission.reason", { reason: d.reason })}</>}
        </p>
        <div className="my-3.5 text-[14.5px] text-foreground">{t(ask, vars)}</div>
        <div className="flex gap-2">
          {/* Allow and its ⌄ are two buttons joined into one split button. */}
          <div className="flex">
            <button
              type="button"
              onClick={() => onAnswer(item.id, "allow")}
              className={cn(BUTTON, "rounded-l-lg bg-primary px-3 text-primary-foreground")}
            >
              {t("chat.permission.allow")}
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t("chat.permission.more")}
                  className={cn(
                    BUTTON,
                    "rounded-r-lg border-l border-primary-foreground/20 bg-primary px-1.5 text-primary-foreground",
                  )}
                >
                  <ChevronIcon className="rotate-90" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => onAnswer(item.id, "always_allow")}>
                  {t("chat.permission.always")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <button
            type="button"
            onClick={() => onAnswer(item.id, "deny")}
            className={cn(BUTTON, "rounded-lg bg-secondary px-3 text-secondary-foreground")}
          >
            {t("chat.permission.deny")}
          </button>
        </div>
      </div>
    );
  }
  if (item.state === "expired") {
    return <div className="text-[12px] text-faint">{t("chat.permission.expired")}</div>;
  }
  const label =
    item.state === "denied"
      ? "chat.permission.denied"
      : item.automatic
        ? "chat.permission.automatic"
        : item.state === "always"
          ? "chat.permission.alwaysAllowed"
          : "chat.permission.allowed";
  // A command, path or address speaks for itself; any other tool keeps its name.
  const what =
    d.kind !== "other" || d.subject === item.tool ? d.subject : item.tool + DOT + d.subject;
  return (
    <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
      {item.state === "denied" ? (
        <XIcon className="text-red" />
      ) : (
        <CheckIcon className="text-green" />
      )}
      <span className="min-w-0 truncate">
        {t("chat.permission.answered", { decision: t(label) })}{" "}
        <code title={d.detail ?? what} className="font-mono text-foreground">
          {what}
        </code>
      </span>
    </div>
  );
}
