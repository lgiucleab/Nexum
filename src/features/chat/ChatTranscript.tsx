/**
 * The scrolling list of chat items. It follows new output while the user is
 * at the bottom, and stays put when they have scrolled up to read.
 */
import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ClientKind, PermissionDecision } from "../../lib/api";
import { SentChips } from "./Attachments";
import { ChangedFiles } from "./ChangedFiles";
import { DiffBlock } from "./CodeBlock";
import { Markdown } from "./Markdown";
import { PermissionCard } from "./PermissionCard";
import { TurnFooter } from "./TurnFooter";
import type { Item } from "./transcript";
import { WorkedFold } from "./WorkedFold";

/** How close to the bottom (px) still counts as "following". */
const STICK_PX = 40;

/** Props: the items to show and what a permission answer calls. */
type Props = {
  items: Item[];
  client: ClientKind;
  onAnswer: (requestId: string, decision: PermissionDecision) => void;
  /** An event index to scroll to and mark once it is shown (a search hit). */
  jumpTo?: number;
  /** Called once the jump happened. */
  onJumped?: () => void;
  /** Opens the Changes view; without it the changed-files card has no "Open diff". */
  onOpenDiff?: () => void;
};

/** One item. */
function Entry({ item, client, onAnswer, onOpenDiff }: { item: Item } & Omit<Props, "items">) {
  const { t } = useTranslation();
  switch (item.kind) {
    case "user":
      return (
        <div className="flex max-w-[70%] flex-col items-end self-end">
          {item.from && (
            <span className="mb-0.5 text-[11px] text-primary">
              {t("teams.from", { role: t(`teams.roles.${item.from}`) })}
            </span>
          )}
          <div className="rounded-xl bg-bubble px-3 py-2 whitespace-pre-wrap select-text">
            {item.text}
          </div>
          <SentChips items={item.attachments} />
        </div>
      );
    case "text":
      // The agent's answer is plain text; only the user's messages keep a bubble.
      return (
        <div className="max-w-[78%]">
          <Markdown text={item.text} />
        </div>
      );
    case "worked":
      return <WorkedFold item={item} />;
    case "changes":
      return <ChangedFiles item={item} onOpenDiff={onOpenDiff} />;
    case "diff":
      return (
        <div className="max-w-[78%]">
          <DiffBlock path={item.path} unified={item.unified} />
        </div>
      );
    case "permission":
      return <PermissionCard item={item} client={client} onAnswer={onAnswer} />;
    case "turn":
      return <TurnFooter item={item} />;
    case "notice":
      return <div className="text-[12px] text-caution select-text">{item.text}</div>;
    case "resumed":
      return (
        <div className="flex items-center gap-2.5 text-[12px] text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
          {item.model ? t("chat.resumedModel", { model: item.model }) : t("chat.resumed")}
        </div>
      );
    case "cliView":
      return (
        <div className="flex items-center gap-2.5 text-[12px] text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
          {t("chat.cliDivider")}
        </div>
      );
  }
}

/** The scrolling chat. */
export function ChatTranscript({ items, client, onAnswer, jumpTo, onJumped, onOpenDiff }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  // A jump (from a search hit): the item holding that event is the last one
  // starting at or before it, since consecutive replies merge into one item.
  useLayoutEffect(() => {
    if (jumpTo === undefined) return;
    const before = items.filter((i) => Number(i.key) <= jumpTo);
    const target = before[before.length - 1];
    // No such item yet: the history is still loading.
    if (!target) return;
    following.current = false;
    const el = box.current?.querySelector<HTMLElement>(`[data-key="${target.key}"]`);
    el?.scrollIntoView({ block: "center" });
    // Marked on the element itself (not React state), and unmarked after a moment.
    el?.setAttribute("data-jumped", "");
    setTimeout(() => el?.removeAttribute("data-jumped"), 2000);
    onJumped?.();
  }, [items, jumpTo, onJumped]);

  return (
    <div
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
      }}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-[22px] py-[18px]"
    >
      {items.map((item) => (
        <div
          key={item.key}
          data-key={item.key}
          className="flex flex-col rounded-xl transition-shadow data-jumped:ring-2 data-jumped:ring-primary/60"
        >
          <Entry item={item} client={client} onAnswer={onAnswer} onOpenDiff={onOpenDiff} />
        </div>
      ))}
    </div>
  );
}
