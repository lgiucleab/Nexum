/**
 * Drag and drop of pane contents: sidebar rows and pane grips carry a
 * `PaneContent` as JSON under Nexum's own MIME type; panes accept it.
 */
import type { DragEvent } from "react";
import type { PaneContent } from "../../stores/layout";

export const PANE_MIME = "application/x-nexum-pane";

/** Starts dragging `content`. */
export function dragContent(e: DragEvent, content: PaneContent) {
  e.dataTransfer.setData(PANE_MIME, JSON.stringify(content));
  e.dataTransfer.effectAllowed = "move";
}

/** Whether the drag carries pane content (data is unreadable until the drop). */
export function isPaneDrag(e: DragEvent): boolean {
  return Array.from(e.dataTransfer.types).includes(PANE_MIME);
}

/** The dropped content, or undefined when the drop is not a valid pane content. */
export function droppedContent(e: DragEvent): PaneContent | undefined {
  if (!isPaneDrag(e)) return undefined;
  try {
    const c = JSON.parse(e.dataTransfer.getData(PANE_MIME)) as Record<string, unknown>;
    // Any page could set this type: accept only the shapes Nexum makes.
    if (c.kind === "session" && typeof c.id === "string" && (c.view === "chat" || c.view === "cli"))
      return { kind: "session", id: c.id, view: c.view };
    if ((c.kind === "terminal" || c.kind === "command") && typeof c.id === "string")
      return { kind: c.kind, id: c.id };
    if (c.kind === "draft" && typeof c.projectId === "string")
      return { kind: "draft", projectId: c.projectId };
  } catch {
    // Not JSON: not ours.
  }
  return undefined;
}
