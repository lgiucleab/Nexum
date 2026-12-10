/**
 * The scrolling list of chat items. It follows new output while the user is
 * at the bottom, and stays put when they have scrolled up to read.
 */
import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ClientKind, PermissionDecision } from "../../lib/api";
import { SentChips } from "./Attachments";
import { DiffBlock } from "./CodeBlock";
import { Markdown } from "./Markdown";
import { PermissionCard } from "./PermissionCard";
import { ToolRow } from "./ToolRow";
import { TurnFooter } from "./TurnFooter";
import type { Item } from "./transcript";

/** How close to the bottom (px) still counts as "following". */
const STICK_PX = 40;

/** Props: the items to show and what a permission answer calls. */
type Props = {
  items: Item[];
  client: ClientKind;
  onAnswer: (requestId: string, decision: PermissionDecision) => void;
};

/** One item. */
function Entry({ item, client, onAnswer }: { item: Item } & Omit<Props, "items">) {
  const { t } = useTranslation();
  switch (item.kind) {
    case "user":
      return (
        <div className="flex max-w-[70%] flex-col items-end self-end">
          <div className="rounded-xl border border-line2 bg-panel2 px-3 py-2 whitespace-pre-wrap select-text">
            {item.text}
          </div>
          <SentChips items={item.attachments} />
        </div>
      );
    case "text":
      return (
        <div className="max-w-[78%] rounded-[14px] bg-bubble px-4 py-3">
          <Markdown text={item.text} />
        </div>
      );
    case "tools":
      return <ToolRow item={item} />;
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
      return <div className="text-[12px] text-amber select-text">{item.text}</div>;
    case "resumed":
      return (
        <div className="flex items-center gap-2.5 text-[12px] text-dim before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
          {item.model ? t("chat.resumedModel", { model: item.model }) : t("chat.resumed")}
        </div>
      );
    case "cliView":
      return (
        <div className="flex items-center gap-2.5 text-[12px] text-dim before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
          {t("chat.cliDivider")}
        </div>
      );
  }
}

/** The scrolling chat. */
export function ChatTranscript({ items, client, onAnswer }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [items]);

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
        <Entry key={item.key} item={item} client={client} onAnswer={onAnswer} />
      ))}
    </div>
  );
}
