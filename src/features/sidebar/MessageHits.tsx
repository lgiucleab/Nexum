/**
 * The sidebar search's "In messages" section: sessions whose conversation
 * text mentions what was typed, across every project and account. Titles are
 * filtered by the sidebar itself; this looks inside the chats.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ClientBadge } from "../../components/ClientBadge";
import type { SearchHit } from "../../lib/api";

/** Hits shown before "Show N more". */
const FIRST = 5;
/** Shortest query that searches the messages. */
const MIN_CHARS = 2;

/** Props for the message results. */
export type MessageHitsProps = {
  query: string;
  search: (query: string) => Promise<SearchHit[]>;
  projectName: (projectId: string) => string;
  colorOf: (accountId: string) => string;
  /** Opens the session at the matching message. */
  onOpen: (sessionId: string, seq: number) => void;
};

/** The "In messages" results for the sidebar's search text. */
export function MessageHits({ query, search, projectName, colorOf, onOpen }: MessageHitsProps) {
  const { t } = useTranslation();
  const q = query.trim();
  // Results remember their query, so stale ones (and "show all") never apply to new text.
  const [result, setResult] = useState<{ q: string; hits: SearchHit[] }>({ q: "", hits: [] });
  const [allFor, setAllFor] = useState<string | null>(null);
  const hits = result.q === q ? result.hits : [];
  const all = allFor === q;

  useEffect(() => {
    if (q.length < MIN_CHARS) return;
    let live = true;
    // Waits for a pause in typing, so each keystroke doesn't query the database.
    const timer = setTimeout(() => {
      search(q)
        .then((found) => live && setResult({ q, hits: found }))
        .catch(() => live && setResult({ q, hits: [] }));
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, search]);

  if (q.length < MIN_CHARS || hits.length === 0) return null;
  const shown = all ? hits : hits.slice(0, FIRST);
  return (
    <section className="mt-2 px-2.5">
      <h3 className="px-1.5 pb-1 text-[11px] font-medium tracking-wide text-faint uppercase">
        {t("sidebar.inMessages")}
      </h3>
      {shown.map((h) => (
        <button
          key={h.sessionId}
          type="button"
          onClick={() => onOpen(h.sessionId, h.seq)}
          className="flex w-full gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-muted"
        >
          <ClientBadge client={h.client} color={colorOf(h.accountId)} size={16} />
          <span className="min-w-0 flex-1">
            <span className="block truncate">
              {h.title}
              <span className="ml-1.5 text-faint">{projectName(h.projectId)}</span>
            </span>
            <span className="block truncate text-[12px] text-muted-foreground">{h.snippet}</span>
          </span>
        </button>
      ))}
      {!all && hits.length > FIRST && (
        <button
          type="button"
          onClick={() => setAllFor(q)}
          className="px-1.5 py-1 text-[12px] text-muted-foreground hover:text-foreground"
        >
          {t("sidebar.showMore", { count: hits.length - FIRST })}
        </button>
      )}
    </section>
  );
}
