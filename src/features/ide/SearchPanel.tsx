/**
 * The IDE view's search across files: lines containing the typed text (any
 * case) in the session's tracked and new files, grouped by file. Clicking a
 * line opens that file at that line.
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import * as api from "../../lib/api";
import type { ApiError, GitTarget, SearchMatch } from "../../lib/api";
import { useApp } from "../../stores/app";

/** The most matches the backend returns; reaching it means there are more. */
const CAP = 500;

/** Props: the folder to search, and what a click on a line does. */
type Props = { target: GitTarget; onPick: (path: string, line: number) => void };

/** No results; one shared array, so the grouping below isn't redone on every render. */
const NONE: SearchMatch[] = [];

/** The search box and its results. */
export function SearchPanel({ target, onPick }: Props) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [answer, setAnswer] = useState<SearchMatch[] | null>([]);
  const q = query.trim();
  // An empty box shows nothing, whatever the last search found.
  const found = q ? answer : NONE;

  // Waits for a pause in typing, and drops answers to older queries.
  useEffect(() => {
    if (!q) return;
    let live = true;
    const timer = setTimeout(
      () =>
        void api
          .searchProject(target, q)
          .then((r) => live && setAnswer(r))
          .catch((e) => live && useApp.setState({ error: e as ApiError })),
      250,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `target` is fixed for this panel (the IDE view keys it by session).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const groups = useMemo(() => {
    const by = new Map<string, SearchMatch[]>();
    for (const m of found ?? []) by.set(m.path, [...(by.get(m.path) ?? []), m]);
    return [...by];
  }, [found]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <input
        type="search"
        aria-label={t("ide.search")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t("ide.searchPlaceholder")}
        className="mx-2.5 mb-2 rounded-[7px] border border-input bg-background px-2 py-1 text-[12px] outline-none placeholder:text-faint"
      />
      <div className="min-h-0 flex-1 overflow-y-auto text-[12.5px]">
        {found === null ? (
          <p className="px-3.5 text-[12px] text-faint">{t("changes.filesNotRepo")}</p>
        ) : q && !groups.length ? (
          <p className="px-3.5 text-[12px] text-faint">{t("ide.noMatches")}</p>
        ) : (
          groups.map(([path, lines]) => (
            <div key={path} className="mb-1">
              <p className="flex justify-between gap-2 px-3 py-0.5" title={path}>
                <span className="truncate font-mono font-medium">{path}</span>
                <span className="text-[11px] text-faint">{lines.length}</span>
              </p>
              {lines.map((m) => (
                <button
                  key={m.line}
                  type="button"
                  onClick={() => onPick(path, m.line)}
                  className="flex w-full gap-1.5 truncate py-px pr-2 pl-5 text-left font-mono text-[11.5px] text-muted-foreground hover:bg-muted"
                >
                  <span className="text-faint">{m.line}</span>
                  <Marked text={m.text} query={q} />
                </button>
              ))}
            </div>
          ))
        )}
      </div>
      {!!found?.length && (
        <p className="border-t border-border px-3 py-2 text-[11.5px] text-faint">
          {found.length >= CAP
            ? t("ide.capped", { count: CAP })
            : // Two plurals: "1 match in 1 file", "3 matches in 2 files".
              `${t("ide.matches", { count: found.length })} ${t("ide.inFiles", { count: groups.length })}`}
        </p>
      )}
    </div>
  );
}

/** `text` with each case-insensitive occurrence of `query` highlighted. */
function Marked({ text, query }: { text: string; query: string }) {
  const parts: React.ReactNode[] = [];
  const lower = text.toLowerCase();
  const needle = query.toLowerCase();
  let at = 0;
  for (let i = lower.indexOf(needle); needle && i >= 0; i = lower.indexOf(needle, at)) {
    parts.push(
      text.slice(at, i),
      <mark key={i} className="bg-warn-line text-warn-text">
        {text.slice(i, i + needle.length)}
      </mark>,
    );
    at = i + needle.length;
  }
  parts.push(text.slice(at));
  return <span className="truncate">{parts}</span>;
}
