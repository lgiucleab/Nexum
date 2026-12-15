/**
 * One tool use in one dim line ("✓ Read a.rs"), expandable to its input and
 * output. The rows of a turn sit inside its "Worked for" fold.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, ChevronIcon, XIcon } from "../../components/icons";
import { cn } from "../../lib/cn";
import { DOT } from "./format";
import type { ToolEntry } from "./transcript";

/** Output longer than this is folded behind "Show all". */
const FOLD_LINES = 40;

/** One tool's details when the group is open. */
function ToolDetail({ tool }: { tool: ToolEntry }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const lines = (tool.output ?? "").split("\n");
  const shown = all ? lines : lines.slice(0, FOLD_LINES);
  return (
    <div className="mt-1 rounded-lg border border-input bg-code font-mono text-[12.5px]">
      <div className="border-b border-border px-2.5 py-1 text-faint">
        {tool.summary ? tool.name + DOT + tool.summary : tool.name}
      </div>
      {!tool.summary && tool.input !== null && tool.input !== undefined && (
        <pre className="overflow-x-auto px-2.5 py-1.5 whitespace-pre-wrap text-muted-foreground select-text">
          {JSON.stringify(tool.input, null, 2)}
        </pre>
      )}
      {tool.output !== null && (
        <pre
          className={cn(
            "overflow-x-auto px-2.5 py-1.5 whitespace-pre-wrap select-text",
            tool.isError ? "text-red" : "text-foreground",
          )}
        >
          {shown.join("\n")}
        </pre>
      )}
      {!all && lines.length > FOLD_LINES && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="px-2.5 pb-1.5 text-muted-foreground hover:text-foreground"
        >
          {t("chat.showAll", { count: lines.length })}
        </button>
      )}
    </div>
  );
}

/** The collapsible tool line. */
export function ToolRow({ tool }: { tool: ToolEntry }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-left text-[13px] text-muted-foreground hover:text-foreground"
      >
        {tool.isError ? <XIcon className="text-red" /> : <CheckIcon className="text-green" />}
        <span>{tool.name}</span>
        <code className="truncate font-mono text-[13px] text-foreground">{tool.summary}</code>
        <ChevronIcon className={cn("text-faint transition-transform", open && "rotate-90")} />
      </button>
      {open && <ToolDetail tool={tool} />}
    </div>
  );
}
