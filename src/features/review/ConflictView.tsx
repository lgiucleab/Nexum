/**
 * Review in merge mode: one conflicted file's conflicts, each with the
 * project folder's side, the common base (when git wrote it) and the merged
 * branch's side, and a button per choice. A file git couldn't mark line by
 * line (binary, too big, deleted on one side) resolves whole.
 */
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import type { ConflictFile, Side } from "../../lib/api";
import { cn } from "../../lib/cn";

/** Plain lines kept on each side of a long unchanged run. */
const CONTEXT = 3;

/** Props: the file, the names of both sides, and the resolve action. */
type Props = {
  conflict: ConflictFile;
  ours: string;
  theirs: string;
  busy: boolean;
  onResolve: (index: number | null, side: Side) => void;
};

/** The file's parts, conflicts as three columns. */
export function ConflictView({ conflict, ours, theirs, busy, onResolve }: Props) {
  const { t } = useTranslation();
  /** The three choices for conflict `index` (null: the whole file, no "both"). */
  const choices = (index: number | null) => (
    <div className="ml-auto flex gap-2">
      <Button
        type="button"
        disabled={busy}
        variant="outline"
        size="sm"
        onClick={() => onResolve(index, "ours")}
      >
        {t("review.use", { side: ours })}
      </Button>
      {index !== null && (
        <Button
          type="button"
          disabled={busy}
          variant="outline"
          size="sm"
          onClick={() => onResolve(index, "both")}
        >
          {t("review.useBoth")}
        </Button>
      )}
      <Button
        type="button"
        disabled={busy}
        variant="outline"
        size="sm"
        onClick={() => onResolve(index, "theirs")}
      >
        {t("review.use", { side: theirs })}
      </Button>
    </div>
  );

  if (conflict.segments.length === 0)
    return (
      <div className="flex flex-col gap-3 text-[12.5px] text-muted-foreground">
        <p>{t("review.wholeFile")}</p>
        <div className="flex">{choices(null)}</div>
      </div>
    );

  // Each conflict's number among the conflicts (what the backend resolves by).
  const numbers = conflict.segments.map(
    (_, i) => conflict.segments.slice(0, i).filter((x) => x.kind === "conflict").length,
  );
  return (
    <div className="flex flex-col gap-3 font-mono text-[12px]">
      {conflict.segments.map((s, i) => {
        if (s.kind === "text") {
          // Long unchanged runs shrink to their ends, so conflicts stay in view.
          const lines =
            s.lines.length > CONTEXT * 2 + 1
              ? [...s.lines.slice(0, i === 0 ? 0 : CONTEXT), "…", ...s.lines.slice(-CONTEXT)]
              : s.lines;
          return (
            <pre key={i} className="px-3 wrap-break-word whitespace-pre-wrap text-faint">
              {lines.join("\n")}
            </pre>
          );
        }
        const n = numbers[i];
        const columns: [string, string[], string][] = [
          [ours, s.ours, "bg-sky-400/10"],
          ...(s.base ? [[t("review.base"), s.base, ""] as [string, string[], string]] : []),
          [theirs, s.theirs, "bg-green/10"],
        ];
        return (
          <section key={i} className="overflow-hidden rounded-[9px] border border-primary/40">
            <div className="flex items-center gap-2 border-b border-border bg-muted px-3 py-1 font-sans">
              <span className="text-[11.5px] text-primary">{t("review.conflict")}</span>
              {choices(n)}
            </div>
            <div
              className="grid"
              style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}
            >
              {columns.map(([label, lines, tint], c) => (
                <div key={c} className="min-w-0 border-r border-border last:border-r-0">
                  <div className="border-b border-border px-3 py-0.5 font-sans text-[11px] text-faint">
                    {label}
                  </div>
                  <pre
                    className={cn("min-h-6 px-3 py-1 wrap-break-word whitespace-pre-wrap", tint)}
                  >
                    {lines.join("\n")}
                  </pre>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
