/**
 * The sidebar: search (⌘K), projects with their sessions (⌘1–9 jumps to
 * the first nine shown), and "Add project". Terminals and commands come in
 * plan 1c, diff counts in plan 1d.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Kbd } from "../../components/Kbd";
import { PlusIcon, SearchIcon } from "../../components/icons";
import type { Session } from "../../lib/api";
import { modHeld, searchShortcut } from "../../lib/platform";
import { focusedContent, useApp } from "../../stores/app";
import { dragContent } from "../panes/drag";
import { buildTranscript, sessionLine, type TimedEvent } from "../chat/transcript";
import { ProjectGroup } from "./ProjectGroup";
import { SessionRow } from "./SessionRow";

/** The status line for a session's loaded events; null before its history is loaded. */
function useLine(events: TimedEvent[] | undefined) {
  return useMemo(() => (events ? sessionLine(buildTranscript(events)) : null), [events]);
}

/** A row with its own memoized status line. */
function Row(props: { session: Session; shortcut: number | null }) {
  // Narrow selectors: a row re-renders only when its own session's events change.
  const sessionEvents = useApp((s) => s.events[props.session.id]);
  const account = useApp((s) => s.accounts.find((a) => a.id === props.session.accountId));
  const active = useApp((s) => {
    const c = focusedContent(s);
    return c?.kind === "session" && c.id === props.session.id;
  });
  const open = useApp((s) => s.open);
  const line = useLine(sessionEvents);
  return (
    <SessionRow
      session={props.session}
      account={account}
      line={line}
      shortcut={props.shortcut}
      active={active}
      onSelect={() => void open({ kind: "session", id: props.session.id, view: "chat" })}
      onDragStart={(e) => dragContent(e, { kind: "session", id: props.session.id, view: "chat" })}
    />
  );
}

/** The sidebar column. */
export function Sidebar() {
  const { t } = useTranslation();
  const projects = useApp((s) => s.projects);
  const sessions = useApp((s) => s.sessions);
  const selected = useApp(focusedContent);
  const open = useApp((s) => s.open);
  const addProject = useApp((s) => s.addProject);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);

  // Sessions in the order shown, filtered by the search text.
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.map((p) => ({
      project: p,
      rows: (sessions[p.id] ?? []).filter((s) => !q || s.title.toLowerCase().includes(q)),
    }));
  }, [projects, sessions, query]);
  const firstNine = useMemo(() => shown.flatMap((g) => g.rows).slice(0, 9), [shown]);

  useEffect(() => {
    /** ⌘K focuses search; ⌘1–9 opens the nth session shown. */
    const onKey = (e: KeyboardEvent) => {
      if (!modHeld(e)) return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        search.current?.focus();
      } else if (/^[1-9]$/.test(e.key) && firstNine[Number(e.key) - 1]) {
        e.preventDefault();
        void open({ kind: "session", id: firstNine[Number(e.key) - 1].id, view: "chat" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [firstNine, open]);

  return (
    <aside className="flex w-[268px] flex-none flex-col border-r border-line bg-panel">
      <label className="m-2.5 flex items-center gap-2 rounded-[7px] border border-line2 px-2.5 py-1.5 text-faint focus-within:border-amber">
        <SearchIcon />
        <input
          ref={search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("sidebar.search")}
          aria-label={t("sidebar.search")}
          className="min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-faint"
        />
        <Kbd>{searchShortcut}</Kbd>
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {shown.map(({ project, rows }) => (
          <ProjectGroup
            key={project.id}
            project={project}
            drafting={selected?.kind === "draft" && selected.projectId === project.id}
            onNewSession={() => void open({ kind: "draft", projectId: project.id })}
          >
            {rows.map((s) => {
              const n = firstNine.indexOf(s);
              return <Row key={s.id} session={s} shortcut={n >= 0 ? n + 1 : null} />;
            })}
          </ProjectGroup>
        ))}
      </div>
      <button
        type="button"
        onClick={() => void addProject()}
        className="flex items-center gap-2 border-t border-line px-3.5 py-3 text-left text-dim hover:text-text"
      >
        <PlusIcon />
        {t("sidebar.addProject")}
      </button>
    </aside>
  );
}
