/**
 * One pane of the split grid: a session (chat or CLI view), a draft, a
 * terminal, a command, or an empty drop target. Clicking it focuses it;
 * dropping pane content on it puts that content here.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/cn";
import { findSession, useApp } from "../../stores/app";
import type { PaneContent } from "../../stores/layout";
import { ChatView } from "../chat/ChatView";
import { TerminalView } from "../terminals/TerminalView";
import { droppedContent, isPaneDrag } from "./drag";
import { PaneFooter } from "./PaneFooter";
import { PaneHeader } from "./PaneHeader";

/** Props: position in the grid, content, focus, and whether it is the only pane. */
type Props = { index: number; content: PaneContent; focused: boolean; single: boolean };

/** A pane. */
export function Pane({ index, content, focused, single }: Props) {
  const { t } = useTranslation();
  const focusPane = useApp((s) => s.focusPane);
  const dropInPane = useApp((s) => s.dropInPane);
  const session = useApp((s) =>
    content?.kind === "session" ? findSession(s, content.id) : undefined,
  );
  const [over, setOver] = useState(false);
  // The single layout keeps 1b's full chat header; terminals still need a title bar.
  const chrome =
    content !== null && (!single || content.kind === "terminal" || content.kind === "command");

  let body;
  if (content === null || (content.kind === "session" && !session))
    body = (
      <div className="m-3 grid flex-1 place-items-center rounded-lg border border-dashed border-input text-faint">
        {single ? t("chat.emptyPick") : t("panes.dropHere")}
      </div>
    );
  else if (content.kind === "session" && content.view === "cli" && !single)
    body = <TerminalView termKey={`cli:${content.id}`} />;
  else if (content.kind === "session" || content.kind === "draft")
    body = <ChatView content={content} compact={!single} />;
  else body = <TerminalView termKey={`${content.kind}:${content.id}`} />;

  return (
    <section
      data-testid="pane"
      onPointerDownCapture={() => !focused && focusPane(index)}
      onDragOver={(e) => {
        if (!isPaneDrag(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const dropped = droppedContent(e);
        if (dropped === undefined) return;
        e.preventDefault();
        // The right half of a pane puts the chat after it, the left half before.
        const r = e.currentTarget.getBoundingClientRect();
        dropInPane(index, dropped, e.clientX > r.left + r.width / 2);
      }}
      className={cn(
        "flex min-h-0 min-w-0 flex-col bg-background",
        !single && focused && "ring-1 ring-primary ring-inset",
        over && "ring-1 ring-primary/50 ring-inset",
      )}
    >
      {chrome && <PaneHeader index={index} content={content} session={session} />}
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
      {chrome && content.kind !== "draft" && <PaneFooter content={content} session={session} />}
    </section>
  );
}
