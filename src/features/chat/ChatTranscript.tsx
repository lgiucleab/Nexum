/**
 * The scrolling list of chat items. It follows new output while the user is
 * at the bottom, and stays put when they have scrolled up to read. A message
 * sent here rises into place and the chat glides so it sits near the top,
 * with room below for the reply to grow into (no jumps while it streams).
 * A side chat's answers can carry "Send to main chat".
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ClientKind, PermissionDecision } from "../../lib/api";
import { cn } from "../../lib/cn";
import { SentChips } from "./Attachments";
import { ChangedFiles } from "./ChangedFiles";
import { Markdown } from "./Markdown";
import { PermissionCard } from "./PermissionCard";
import { useSmoothText } from "./smoothText";
import { TurnFooter } from "./TurnFooter";
import type { Item } from "./transcript";
import { WorkedFold } from "./WorkedFold";

/** How close to the bottom (px) still counts as "following". */
const STICK_PX = 40;
/** The list's top and bottom padding (px), kept in step with `py-[18px]`. */
const PAD = 18;
/** How long the glide to a sent message takes (ms); scroll events in it are not the user's. */
const GLIDE_MS = 450;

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
  /** A side chat's "Send to main chat" under each answer; absent = no such button. */
  onSendText?: (text: string) => void;
  /** Tighter side padding, for the right panel. */
  compact?: boolean;
  /** A reply is running: the last answer streams, and changed-files cards wait. */
  running?: boolean;
  /** Undo for the changed-files cards; absent = no Undo. */
  onUndo?: (diffs: { path: string; unified: string }[]) => Promise<void>;
};

/** An answer: paced and fading in while it streams, plain once it is history. */
function Answer({ text, live }: { text: string; live: boolean }) {
  const { shown, paced } = useSmoothText(text, live);
  return <Markdown text={shown} live={paced} />;
}

/** One item. */
function Entry({
  item,
  client,
  onAnswer,
  onOpenDiff,
  onSendText,
  onUndo,
  live,
  rise,
}: { item: Item; live: boolean; rise: boolean } & Omit<Props, "items">) {
  const { t } = useTranslation();
  switch (item.kind) {
    case "user":
      return (
        <div className={cn("flex max-w-[75%] flex-col items-end self-end", rise && "animate-rise")}>
          {item.from && (
            <span className="mb-0.5 text-[12px] text-primary">
              {t("teams.from", { role: t(`teams.roles.${item.from}`) })}
            </span>
          )}
          <div className="rounded-2xl bg-bubble px-3.5 py-2 text-[16px] leading-[1.55] whitespace-pre-wrap select-text">
            {item.text}
          </div>
          <SentChips items={item.attachments} />
        </div>
      );
    case "text":
      // The agent's answer is plain text; only the user's messages keep a bubble.
      return (
        <div className={onSendText ? undefined : "max-w-[78%]"}>
          <Answer text={item.text} live={live} />
          {onSendText && (
            <button
              type="button"
              onClick={() => onSendText(item.text)}
              className="mt-1 rounded-md border border-input px-2 py-0.5 text-[12.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {t("sidechat.sendToMain")}
            </button>
          )}
        </div>
      );
    case "worked":
      return <WorkedFold item={item} />;
    case "changes":
      return <ChangedFiles item={item} onOpenDiff={onOpenDiff} onUndo={onUndo} />;
    case "permission":
      return <PermissionCard item={item} client={client} onAnswer={onAnswer} />;
    case "turn":
      return <TurnFooter item={item} />;
    case "notice":
      return <div className="text-[13px] text-caution select-text">{item.text}</div>;
    case "resumed":
      return (
        <div className="flex items-center gap-2.5 text-[13px] text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
          {item.model ? t("chat.resumedModel", { model: item.model }) : t("chat.resumed")}
        </div>
      );
    case "cliView":
      return (
        <div className="flex items-center gap-2.5 text-[13px] text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
          {t("chat.cliDivider")}
        </div>
      );
  }
}

/** The scrolling chat. */
export function ChatTranscript({
  items,
  client,
  onAnswer,
  jumpTo,
  onJumped,
  onOpenDiff,
  onSendText,
  compact,
  running = false,
  onUndo,
}: Props) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  // Until when the glide to a sent message runs.
  const gliding = useRef(0);
  // The message sent in this view that sits near the top, and the keys seen last render.
  const [pinned, setPinned] = useState<string | null>(null);
  const seen = useRef<Set<string> | null>(null);
  const [risen, setRisen] = useState<string | null>(null);

  // A send adds exactly one new item, a user message; a history load adds many at once.
  useLayoutEffect(() => {
    const before = seen.current;
    seen.current = new Set(items.map((i) => i.key));
    if (!before) return;
    const added = items.filter((i) => !before.has(i.key));
    if (added.length === 1 && added[0].kind === "user") {
      setRisen(added[0].key);
      setPinned(added[0].key);
    }
  }, [items]);

  /** Sizes the room below the pinned message, then follows the bottom if the user is there. */
  const settle = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const pin = pinned ? el.querySelector<HTMLElement>(`[data-key="${pinned}"]`) : null;
    if (spacer.current) {
      const used = pin && content.current ? content.current.offsetHeight - pin.offsetTop : 0;
      spacer.current.style.height = pin
        ? `${Math.max(0, el.clientHeight - 2 * PAD - used)}px`
        : "0px";
    }
    if (following.current && Date.now() > gliding.current) el.scrollTop = el.scrollHeight;
  }, [pinned]);

  useLayoutEffect(settle, [items, settle]);

  // A new pin: glide so the sent message sits near the top.
  useLayoutEffect(() => {
    const el = box.current;
    if (!pinned || !el) return;
    following.current = true;
    gliding.current = Date.now() + GLIDE_MS;
    if (el.scrollTo) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    else el.scrollTop = el.scrollHeight;
  }, [pinned]);

  // Text that grows between item changes (a paced answer, a resize) settles too.
  useEffect(() => {
    if (!content.current || !box.current || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(settle);
    ro.observe(content.current);
    ro.observe(box.current);
    return () => ro.disconnect();
  }, [settle]);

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

  // While a reply runs: the last answer after the last message is live, and the
  // changed-files cards wait until all work (background follow-ups too) is done.
  let lastUser = -1;
  let lastText = -1;
  items.forEach((i, n) => {
    if (i.kind === "user") lastUser = n;
    if (running && i.kind === "text") lastText = n;
  });
  const shown = items.filter((i, n) => !(running && i.kind === "changes" && n > lastUser));
  const tail = items[items.length - 1];
  const thinking = running && (!tail || tail.kind === "user");

  return (
    <div
      ref={box}
      onScroll={(e) => {
        if (Date.now() < gliding.current) return;
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
      }}
      className={cn(
        "relative flex min-h-0 flex-1 flex-col overflow-y-auto py-[18px]",
        compact ? "px-3.5" : "px-[22px]",
      )}
    >
      <div ref={content} className="relative flex flex-col gap-3">
        {shown.map((item) => (
          <div
            key={item.key}
            data-key={item.key}
            // Capped and centred so a full-screen chat reads like a column, not a wall.
            className="mx-auto flex w-full max-w-[760px] flex-col rounded-xl transition-shadow data-jumped:ring-2 data-jumped:ring-primary/60"
          >
            <Entry
              item={item}
              client={client}
              onAnswer={onAnswer}
              onOpenDiff={onOpenDiff}
              onSendText={onSendText}
              onUndo={onUndo}
              live={items.indexOf(item) === lastText && lastText > lastUser}
              rise={item.key === risen}
            />
          </div>
        ))}
        {thinking && (
          <div className="mx-auto w-full max-w-[760px]">
            <span className="shimmer text-[14.5px]">{t("chat.thinking")}</span>
          </div>
        )}
      </div>
      <div ref={spacer} aria-hidden className="flex-none" />
    </div>
  );
}
