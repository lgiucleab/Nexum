/**
 * The sidebar: a top row that drags the window (with room for the macOS
 * traffic lights) and holds the panes and hide buttons, search (⌘K), a
 * "Projects" heading with "+" to add one, projects with their teams,
 * sessions (laid out by `arrange`: pinned first, nested, in sections, with
 * Settled and Archived folds; side chats only while searching, their main
 * chat's row counts them), terminals and saved commands (⌘1–9 jumps to the
 * first nine: sessions first, then terminals and commands), and the profile
 * button. Every chat row has the chat right-click menu.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { cn } from "../../lib/cn";
import { useBreakpoint } from "../../lib/breakpoint";
import { useSidebar } from "../../stores/sidebar";
import { SidebarToggle } from "./SidebarToggle";
import { ProfileMenu } from "./ProfileMenu";
import { LayoutSwitch } from "../panes/LayoutSwitch";
import { Tip } from "../../components/ui/tooltip";
import { isMac, modHeld, searchShortcut } from "../../lib/platform";
import { Kbd } from "../../components/Kbd";
import { PlusIcon, SearchIcon } from "../../components/icons";
import {
  messagesSearch,
  type SavedCommand,
  type Session,
  type SidebarSection,
  type Team,
} from "../../lib/api";
import { chatAccounts, focusedContent, noRepo, targetKey, useApp } from "../../stores/app";
import { NewTeamDialog } from "../teams/NewTeamDialog";
import { TeamsSection, teamSessionIds } from "../teams/TeamsSection";
import { dragContent } from "../panes/drag";
import { buildTranscript, sessionLine, type TimedEvent } from "../chat/transcript";
import { MessageHits } from "./MessageHits";
import { ProjectGroup, SettledFold } from "./ProjectGroup";
import { isSettled, useNow } from "./settled";
import { AddCommandDialog } from "./AddCommandDialog";
import { SessionRow } from "./SessionRow";
import { ChatMenu, SectionHeading } from "./ChatMenu";
import { arrange, type Entry } from "./arrange";
import { CommandRow, TerminalRow } from "./TermRow";

/** What a ⌘n shortcut opens. */
type Target =
  | { kind: "session"; id: string }
  | { kind: "command"; id: string }
  | { kind: "terminal"; id: string };

/** The status line for a session's loaded events; null before its history is loaded. */
function useLine(events: TimedEvent[] | undefined) {
  return useMemo(() => (events ? sessionLine(buildTranscript(events)) : null), [events]);
}

/** Whether a loaded history has an open permission question, cached per events array. */
const askingCache = new WeakMap<TimedEvent[], boolean>();
function asking(events: TimedEvent[] | undefined): boolean {
  if (!events) return false;
  let v = askingCache.get(events);
  if (v === undefined) {
    v = sessionLine(buildTranscript(events))?.kind === "needs";
    askingCache.set(events, v);
  }
  return v;
}

/** The time of the last turn end in a loaded history, if any. */
function lastTurnEnd(events: TimedEvent[] | undefined): number | null {
  for (let i = (events?.length ?? 0) - 1; i >= 0; i--)
    if (events![i].event.type === "turn_end") return events![i].at;
  return null;
}

/** A row with its own memoized status line, and how many side chats its session has. */
function Row(props: {
  session: Session;
  shortcut: number | null;
  sideChats?: number;
  depth?: number;
}) {
  // Narrow selectors: a row re-renders only when its own session's events change.
  const sessionEvents = useApp((s) => s.events[props.session.id]);
  const account = useApp((s) => s.accounts.find((a) => a.id === props.session.accountId));
  const active = useApp((s) => {
    const c = focusedContent(s);
    return c?.kind === "session" && c.id === props.session.id;
  });
  const open = useApp((s) => s.open);
  // The queue is sorted by send time, so the first match is the earliest.
  const queuedAt = useApp((s) => s.queue.find((q) => q.sessionId === props.session.id)?.runAfter);
  const line = useLine(sessionEvents);
  // The branch Nexum already reads for the project, for sessions in the main checkout.
  const projectBranch = useApp((s) => {
    const g = s.git[targetKey({ projectId: props.session.projectId })];
    return g && g !== "loading" ? g.branch : null;
  });
  // No loaded history: an idle session's last activity is the best end time we have.
  const endedAt =
    lastTurnEnd(sessionEvents) ??
    (props.session.status !== "running" ? props.session.lastActivityAt : null);
  return (
    <ChatMenu session={props.session}>
      {/* A plain wrapper takes the menu's trigger props, so the row needs no ref. */}
      <div>
        <SessionRow
          session={props.session}
          depth={props.depth}
          account={account}
          line={line}
          shortcut={props.shortcut}
          queuedAt={queuedAt}
          projectBranch={projectBranch}
          lastTurnEndedAt={endedAt}
          sideChats={props.sideChats}
          active={active}
          onSelect={() => void open({ kind: "session", id: props.session.id, view: "chat" })}
          // A side chat (listed by a search) opens in its main chat's panel, never in a pane.
          onDragStart={
            props.session.parentSessionId
              ? undefined
              : (e) => dragContent(e, { kind: "session", id: props.session.id, view: "chat" })
          }
        />
      </div>
    </ChatMenu>
  );
}

const NO_TEAMS: Team[] = [];
const NO_SESSIONS: Session[] = [];
const NO_SECTIONS: SidebarSection[] = [];

/** A project's teams, wired to the store; agents with an open permission question count as waiting. */
function ProjectTeams({ projectId, onNew }: { projectId: string; onNew: () => void }) {
  const teams = useApp((s) => s.teams[projectId] ?? NO_TEAMS);
  const sessions = useApp((s) => s.sessions[projectId] ?? NO_SESSIONS);
  const accounts = useApp((s) => s.accounts);
  const open = useApp((s) => s.open);
  const openTeam = useApp((s) => s.openTeam);
  // Only the team agents' events, so other sessions streaming don't re-render this.
  const agentEvents = useApp(
    useShallow((s) => teams.flatMap((t) => t.agents.map((a) => s.events[a.sessionId]))),
  );
  const needs = useMemo(() => {
    const ids = teams.flatMap((t) => t.agents.map((a) => a.sessionId));
    return new Set(
      ids.filter((_, i) => {
        const ev = agentEvents[i];
        return !!ev && sessionLine(buildTranscript(ev))?.kind === "needs";
      }),
    );
  }, [teams, agentEvents]);
  return (
    <TeamsSection
      teams={teams}
      sessions={sessions}
      accounts={accounts}
      needs={needs}
      onNew={onNew}
      onOpenTeam={openTeam}
      onOpenAgent={(id) => void open({ kind: "session", id, view: "chat" })}
    />
  );
}

/** A project's "Terminals and commands" part: rows, then "+ Terminal" and "+ Command". */
function TermsSection(props: {
  commands: SavedCommand[];
  terminals: { id: string }[];
  /** Every open terminal of the project, so numbering does not change while searching. */
  allTerminals: { id: string }[];
  shortcut: (kind: "command" | "terminal", id: string) => number | null;
  onAddTerminal: () => void;
  onAddCommand: () => void;
}) {
  const { t } = useTranslation();
  const add =
    "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-muted-foreground hover:bg-muted hover:text-foreground";
  return (
    <>
      <div className="px-3.5 pt-2.5 pb-1 text-[11px] text-faint">{t("sidebar.terminals")}</div>
      {props.commands.map((c) => (
        <CommandRow key={c.id} command={c} shortcut={props.shortcut("command", c.id)} />
      ))}
      {props.terminals.map((x) => (
        <TerminalRow
          key={x.id}
          id={x.id}
          n={props.allTerminals.indexOf(x) + 1}
          shortcut={props.shortcut("terminal", x.id)}
        />
      ))}
      <div className="flex gap-1 px-3 py-0.5">
        <button type="button" onClick={props.onAddTerminal} className={add}>
          <PlusIcon width="11" height="11" />
          {t("sidebar.addTerminal")}
        </button>
        <button type="button" onClick={props.onAddCommand} className={add}>
          <PlusIcon width="11" height="11" />
          {t("sidebar.addCommand")}
        </button>
      </div>
    </>
  );
}

/** A folded row (no ⌘n number). */
const entryRow = (r: Entry, sideCount: Map<string, number>) => (
  <Row
    key={r.session.id}
    session={r.session}
    depth={r.depth}
    shortcut={null}
    sideChats={sideCount.get(r.session.id)}
  />
);

/** The sidebar column. */
export function Sidebar() {
  const { t } = useTranslation();
  const projects = useApp((s) => s.projects);
  const accounts = useApp((s) => s.accounts);
  const openAt = useApp((s) => s.openAt);
  const sessions = useApp((s) => s.sessions);
  const commands = useApp((s) => s.commands);
  const terminals = useApp((s) => s.terminalsByProject);
  const runCommand = useApp((s) => s.runCommand);
  const openTerminal = useApp((s) => s.openTerminal);
  const [adding, setAdding] = useState<string | null>(null);
  const [teaming, setTeaming] = useState<string | null>(null);
  const teamingNoRepo = useApp((s) => !!teaming && noRepo(s, teaming));
  const teams = useApp((s) => s.teams);
  const sections = useApp((s) => s.sections);
  const createTeam = useApp((s) => s.createTeam);
  const selected = useApp(focusedContent);
  const open = useApp((s) => s.open);
  const addProject = useApp((s) => s.addProject);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  // At phone width the sidebar is the drawer, which is never collapsed.
  const phone = useBreakpoint() === "phone";
  const collapsed = useSidebar((s) => s.collapsed) && !phone;

  const now = useNow();
  // Sessions that must stay visible: open in any pane (focused or not) or with a queued prompt
  // (folding would hide its clock).
  const keep = useApp(
    useShallow((s) => [
      ...Object.values(s.layouts).flatMap((l) =>
        l.panes.flatMap((c) => (c?.kind === "session" ? [c.id] : [])),
      ),
      ...s.queue.map((q) => q.sessionId),
    ]),
  );
  // Idle sessions over 24 h old; only these need an open-question check before folding.
  const stale = useMemo(
    () =>
      Object.values(sessions)
        .flat()
        .filter((s) => isSettled(s, false, now))
        .map((s) => s.id),
    [sessions, now],
  );
  const askingIds = useApp(useShallow((s) => stale.filter((id) => asking(s.events[id]))));
  // Make sure every project's branch is known for the cards' second line.
  useEffect(() => {
    for (const p of projects) if (p.path) void useApp.getState().refreshGit({ projectId: p.id });
  }, [projects]);

  // Rows in the order shown, filtered by the search text (terminals have no text to match).
  // Old idle sessions fold into "Settled" unless searching or selected.
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.map((p) => {
      // Team agents show under their team, not again as plain sessions.
      const inTeams = teamSessionIds(teams[p.id] ?? []);
      const list = sessions[p.id] ?? [];
      // Side chats show in their main chat's panel; only a search lists them (one whose main
      // chat isn't here yet, say mid-sync, keeps its row).
      const ids = new Set(list.map((s) => s.id));
      const side = (s: Session) => !!s.parentSessionId && ids.has(s.parentSessionId);
      const sideCount = new Map<string, number>();
      for (const s of list.filter(side))
        sideCount.set(s.parentSessionId!, (sideCount.get(s.parentSessionId!) ?? 0) + 1);
      const all = list.filter(
        (s) => !inTeams.has(s.id) && (q ? s.title.toLowerCase().includes(q) : !side(s)),
      );
      const folds = (s: Session) =>
        !keep.includes(s.id) && isSettled(s, askingIds.includes(s.id), now);
      return {
        project: p,
        ...arrange(all, sections[p.id] ?? NO_SECTIONS, !!q, folds),
        sideCount,
        commands: (commands[p.id] ?? []).filter((c) => !q || c.command.toLowerCase().includes(q)),
        terminals: q ? [] : (terminals[p.id] ?? []),
      };
    });
  }, [projects, sessions, sections, commands, terminals, teams, query, keep, askingIds, now]);
  // ⌘1–9: every session shown first, then terminals and commands.
  const firstNine = useMemo<Target[]>(
    () =>
      [
        ...shown.flatMap((g) =>
          [...g.rows, ...g.groups.flatMap((x) => x.rows)].map((r) => ({
            kind: "session" as const,
            id: r.session.id,
          })),
        ),
        ...shown.flatMap((g) => [
          ...g.commands.map((c) => ({ kind: "command" as const, id: c.id })),
          ...g.terminals.map((x) => ({ kind: "terminal" as const, id: x.id })),
        ]),
      ].slice(0, 9),
    [shown],
  );
  /** The ⌘n number of a row, or null past the ninth. */
  const shortcut = (kind: Target["kind"], id: string) => {
    const n = firstNine.findIndex((x) => x.kind === kind && x.id === id);
    return n >= 0 ? n + 1 : null;
  };

  useEffect(() => {
    /** ⌘K focuses search; ⌘1–9 opens the nth session shown. */
    const onKey = (e: KeyboardEvent) => {
      if (!modHeld(e)) return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        search.current?.focus();
      } else if (/^[1-9]$/.test(e.key) && firstNine[Number(e.key) - 1]) {
        e.preventDefault();
        const target = firstNine[Number(e.key) - 1];
        if (target.kind === "session") void open({ ...target, view: "chat" });
        else if (target.kind === "command") void runCommand(target.id);
        else void open(target);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [firstNine, open, runCommand]);

  // 268 px (200 at tablet width); fills the drawer at phone width. Collapsing animates the outer width to 0.
  return (
    <aside
      inert={collapsed}
      className={cn(
        "flex-none overflow-hidden border-r border-border bg-panel transition-[width] duration-[250ms] motion-reduce:transition-none max-sm:min-w-0 max-sm:flex-1 max-sm:border-r-0",
        collapsed ? "w-0 border-r-0" : "w-[268px] max-lg:w-[200px] max-sm:w-auto",
      )}
    >
      <div className="flex h-full w-[268px] flex-col max-lg:w-[200px] max-sm:w-full">
        {/* No title strip: this row drags the window. Phone width has the strip instead. */}
        <div
          data-tauri-drag-region
          className={cn(
            "flex h-10 flex-none items-center justify-end gap-0.5 px-2 max-sm:hidden",
            isMac && "pl-[78px]",
          )}
        >
          <LayoutSwitch />
          <SidebarToggle />
        </div>
        <div className="flex items-center px-2.5 pb-1 max-sm:pt-2.5">
          <label className="flex min-w-0 flex-1 items-center gap-2 rounded-[7px] border border-input px-2.5 py-1.5 text-faint focus-within:border-attention">
            <SearchIcon />
            <input
              ref={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("sidebar.search")}
              aria-label={t("sidebar.search")}
              className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-faint"
            />
            <Kbd>{searchShortcut}</Kbd>
          </label>
        </div>
        <div className="flex items-center px-3.5 pt-2 text-[11px] text-faint">
          <span className="flex-1">{t("sidebar.projects")}</span>
          <Tip label={t("sidebar.addProject")}>
            <button
              type="button"
              aria-label={t("sidebar.addProject")}
              onClick={() => void addProject()}
              className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <PlusIcon />
            </button>
          </Tip>
        </div>
        {/* Unselectable: a right-click would otherwise select the word under it. */}
        <div className="min-h-0 flex-1 overflow-y-auto pb-2 select-none">
          {shown.map(
            ({
              project,
              rows,
              settled,
              groups,
              archived,
              sideCount,
              commands: saved,
              terminals: shells,
            }) => (
              <ProjectGroup
                key={project.id}
                project={project}
                drafting={selected?.kind === "draft" && selected.projectId === project.id}
                onNewSession={() => void open({ kind: "draft", projectId: project.id })}
              >
                {project.path && !query.trim() && (
                  <ProjectTeams projectId={project.id} onNew={() => setTeaming(project.id)} />
                )}
                {rows.map((r) => (
                  <Row
                    key={r.session.id}
                    session={r.session}
                    depth={r.depth}
                    shortcut={shortcut("session", r.session.id)}
                    sideChats={sideCount.get(r.session.id)}
                  />
                ))}
                <SettledFold rows={settled.map((r) => entryRow(r, sideCount))} />
                {groups.map(({ section, rows: inSection }) => (
                  <div key={section.id}>
                    <SectionHeading section={section} />
                    {inSection.map((r) => (
                      <Row
                        key={r.session.id}
                        session={r.session}
                        depth={r.depth}
                        shortcut={shortcut("session", r.session.id)}
                        sideChats={sideCount.get(r.session.id)}
                      />
                    ))}
                  </div>
                ))}
                <SettledFold
                  label={t("chatMenu.archived", { count: archived.length })}
                  rows={archived.map((r) => entryRow(r, sideCount))}
                />
                <TermsSection
                  commands={saved}
                  terminals={shells}
                  allTerminals={terminals[project.id] ?? []}
                  shortcut={shortcut}
                  onAddTerminal={() => void openTerminal(project.id)}
                  onAddCommand={() => setAdding(project.id)}
                />
              </ProjectGroup>
            ),
          )}
          <MessageHits
            query={query}
            search={messagesSearch}
            projectName={(id) => projects.find((p) => p.id === id)?.name ?? ""}
            onOpen={(id, seq) => void openAt(id, seq)}
          />
        </div>
        {teaming && (
          <NewTeamDialog
            projectId={teaming}
            noRepo={teamingNoRepo}
            accounts={chatAccounts(accounts)}
            onCreate={createTeam}
            onClose={() => setTeaming(null)}
          />
        )}
        {adding && (
          <AddCommandDialog projectId={adding} open onOpenChange={(o) => !o && setAdding(null)} />
        )}
        <div className="border-t border-border">
          <ProfileMenu />
        </div>
      </div>
    </aside>
  );
}
