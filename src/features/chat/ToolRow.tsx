/**
 * A group of tool uses in one dim line ("✓ Read a.rs, b.rs · 2 tools"),
 * expandable to each tool's input and output.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, ChevronIcon, XIcon } from "../../components/icons";
import { cn } from "../../lib/cn";
import { clock, DOT } from "./format";
import type { Item, ToolEntry } from "./transcript";

/** Output longer than this is folded behind "Show all". */
const FOLD_LINES = 40;

/** One tool's details when the group is open. */
function ToolDetail({ tool }: { tool: ToolEntry }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const lines = (tool.output ?? "").split("\n");
  const shown = all ? lines : lines.slice(0, FOLD_LINES);
  return (
    <div className="mt-1 rounded-lg border border-input bg-code font-mono text-[11.5px]">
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
export function ToolRow({ item }: { item: Extract<Item, { kind: "tools" }> }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const failed = item.tools.some((x) => x.isError);
  const names = item.tools
    .map((x) => x.summary)
    .filter(Boolean)
    .slice(0, 3);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-left text-[12px] text-muted-foreground hover:text-foreground"
      >
        {failed ? <XIcon className="text-red" /> : <CheckIcon className="text-green" />}
        <span>{item.tools[0].name}</span>
        <code className="truncate font-mono text-[12px] text-foreground">{names.join(", ")}</code>
        <span className="text-faint">{DOT + t("chat.tools", { count: item.tools.length })}</span>
        <ChevronIcon className={cn("text-faint transition-transform", open && "rotate-90")} />
        <span className="ml-auto font-mono text-[11px] text-faint">
          {clock(item.at, i18n.language)}
        </span>
      </button>
      {open && item.tools.map((tool) => <ToolDetail key={tool.id} tool={tool} />)}
    </div>
  );
}
