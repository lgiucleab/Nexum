/** The small card after a turn's answer: how many files it changed, +/−, and "Open diff". */
import { useTranslation } from "react-i18next";
import type { Item } from "./transcript";

/** Signs before the line counts: punctuation, not translatable strings. */
const PLUS = "+";
const MINUS = "−";

/** The card; "Open diff" shows only where the Changes view exists (not on the phone). */
export function ChangedFiles({
  item,
  onOpenDiff,
}: {
  item: Extract<Item, { kind: "changes" }>;
  onOpenDiff?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex max-w-[78%] items-center gap-2.5 self-start rounded-lg border border-border px-3 py-2 text-[12px]">
      <span className="text-foreground">{t("chat.changedFiles", { count: item.files })}</span>
      <span className="font-mono text-green">{PLUS + item.added}</span>
      <span className="font-mono text-red">{MINUS + item.removed}</span>
      {onOpenDiff && (
        <button
          type="button"
          onClick={onOpenDiff}
          className="ml-2 rounded-md px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {t("chat.openDiff")}
        </button>
      )}
    </div>
  );
}
