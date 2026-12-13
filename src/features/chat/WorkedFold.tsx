/**
 * A turn's tool uses folded into one line, "Worked for 2m 14s ›". Open while
 * the turn runs, closed once it ended; a click opens it to every tool row and
 * the diff of every edit.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronIcon } from "../../components/icons";
import { cn } from "../../lib/cn";
import { DiffBlock } from "./CodeBlock";
import { duration } from "./format";
import { ToolRow } from "./ToolRow";
import type { Item } from "./transcript";

/** The fold; it follows the turn (open while running) until the user toggles it. */
export function WorkedFold({ item }: { item: Extract<Item, { kind: "worked" }> }) {
  const { t } = useTranslation();
  // null = the user has not chosen: open exactly while the turn runs.
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? item.running;
  return (
    <div>
      <button
        type="button"
        onClick={() => setChoice(!open)}
        aria-expanded={open}
        className="flex items-center gap-1.5 text-[12px] text-muted-foreground hover:text-foreground"
      >
        {item.running && (
          <span className="h-[6px] w-[6px] animate-pulse rounded-full bg-attention" />
        )}
        {item.durationMs !== null
          ? t("chat.workedFor", { duration: duration(item.durationMs) })
          : t("chat.worked")}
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
