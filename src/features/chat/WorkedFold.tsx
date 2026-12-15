/**
 * A turn's tool uses folded into one line. While the turn runs, the line
 * shimmers with the current step ("Editing a.ts…"); once it ended it reads
 * "Worked for 2m 14s ›". A click opens it to every tool row and edit diff.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronIcon } from "../../components/icons";
import { cn } from "../../lib/cn";
import { DiffBlock } from "./CodeBlock";
import { duration } from "./format";
import { ToolRow } from "./ToolRow";
import type { Item, ToolEntry } from "./transcript";

/** Which step label a tool gets. */
const STEP: Record<string, string> = {
  Read: "read",
  NotebookRead: "read",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Write: "write",
  Bash: "run",
  Grep: "search",
  Glob: "search",
  LS: "search",
  WebFetch: "web",
  WebSearch: "web",
  Task: "agent",
  Agent: "agent",
};

/** The step key and its subject (a file name or a command) for the latest tool. */
export function stepOf(tool: ToolEntry | undefined): { key: string; name: string } {
  return { key: (tool && STEP[tool.name]) ?? "other", name: tool?.summary ?? "" };
}

/** The fold; it follows the turn (open while running) until the user toggles it. */
export function WorkedFold({ item }: { item: Extract<Item, { kind: "worked" }> }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const step = stepOf(item.tools[item.tools.length - 1]);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex max-w-full items-center gap-1.5 text-[14px] text-muted-foreground hover:text-foreground"
      >
        {item.running ? (
          <span className="shimmer truncate">
            {t(`chat.step.${step.key}`, { name: step.name })}
          </span>
        ) : item.durationMs !== null ? (
          t("chat.workedFor", { duration: duration(item.durationMs) })
        ) : (
          t("chat.worked")
        )}
        <ChevronIcon className={cn("text-faint transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="mt-1.5 flex flex-col gap-1 border-l border-border pl-3">
          {item.tools.map((tool) => (
            <ToolRow key={tool.id} tool={tool} />
          ))}
          {item.diffs.map((d) => (
            <div key={d.key} className="max-w-[78%]">
              <DiffBlock path={d.path} unified={d.unified} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
