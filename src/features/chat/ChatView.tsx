/**
 * One session's chat (or its CLI view), or a new-session draft. Wires the
 * store to the header, transcript and composer, and Ultracode to the team
 * the chat belongs to or to the dialog that turns it into one. ⌘↵ (Ctrl+Enter)
 * allows and Esc denies the newest open permission card.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as api from "../../lib/api";
import { useSettings } from "../../stores/settings";
import { useBreakpoint } from "../../lib/breakpoint";
import { modHeld } from "../../lib/platform";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import {
  anotherActive,
  canWorktree,
  chatAccounts,
  compareOpen,
  findSession,
  focusedContent,
  noRepo,
  useApp,
  useAppQuiet,
  worktreeDefault,
} from "../../stores/app";
import { ViewSwitch } from "../panes/ViewSwitch";
import { dueItems } from "../queue/due";
import { QueuedCard } from "../queue/QueuedCard";
import { HandOverCard } from "../teams/HandOverCard";
import { NewTeamDialog } from "../teams/NewTeamDialog";
import { TerminalView } from "../terminals/TerminalView";
import { ChatHeader } from "./ChatHeader";
import { Composer, type Options } from "./Composer";
import { ChatTranscript } from "./ChatTranscript";
import { ContinueHere } from "./ContinueHere";
import { CompareButton, CompareDialog } from "../compare/CompareDialog";
import { HandedOffNote } from "./HandOff";
import { switchTargets } from "./switchTargets";
import { buildTranscript, contextUse } from "./transcript";

/** A centered hint, with an optional action. */
export function Empty({
  text,
  action,
}: {
  text: string;
  action?: { label: string; run: () => void };
}) {
  return (
    <div className="grid flex-1 place-items-center text-muted-foreground">
      <div className="flex flex-col items-center gap-3">
        {text}
        {action && (
          <button
            type="button"
            onClick={action.run}
            className="rounded-[7px] bg-primary px-3 py-1 text-[12px] font-semibold text-primary-foreground"
          >
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
}

/** Asks before an option change that would stop the running reply. */
export function ConfirmStop({
  open,
  onCancel,
  onOk,
}: {
  open: boolean;
  onCancel: () => void;
  onOk: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent>
        <DialogTitle>{t("chat.confirmStop.title")}</DialogTitle>
        <DialogDescription>{t("chat.confirmStop.body")}</DialogDescription>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-[7px] border border-input bg-muted px-3 py-1 text-[12px]"
          >
            {t("chat.confirmStop.cancel")}
          </button>
          <button
            type="button"
            onClick={onOk}
            className="rounded-[7px] bg-primary px-3 py-1 text-[12px] font-semibold text-primary-foreground"
          >
            {t("chat.confirmStop.ok")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Whether the draft for `projectId` will get a worktree. */
function worktreeOn(state: ReturnType<typeof useApp.getState>, projectId: string): boolean {
  return (
    canWorktree(state, projectId) && (state.draft.useWorktree ?? worktreeDefault(state, projectId))
  );
}

/** Above a draft's composer: the shared-folder warning, or the init offer
 * when the project is not a git repository. */
function WorktreeNotice({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const state = useAppQuiet([]);
  const st = state.git[`p:${projectId}`];
  if (st === null)
    return (
      <div className="mx-[18px] my-2.5 flex items-center gap-2.5 rounded-[10px] border border-dashed border-input px-3 py-2.5 text-[12px] text-muted-foreground">
        <span className="flex-1">{t("changes.notRepo")}</span>
        <button
          type="button"
          onClick={() => void state.initGit(projectId)}
          className="rounded-[7px] border border-input bg-muted px-2.5 py-1 text-[12px] text-foreground"
        >
          {t("changes.init")}
        </button>
      </div>
    );
  if (worktreeOn(state, projectId) || !anotherActive(state, projectId)) return null;
  return <p className="mx-[18px] mb-2 text-[11.5px] text-caution">{t("chat.sharedWarning")}</p>;
}

/** Props: the session or draft to show, and whether it sits in a smaller pane. */
type Props = {
  content:
    { kind: "session"; id: string; view: "chat" | "cli" } | { kind: "draft"; projectId: string };
  /** In a split pane: no full header (the pane has its own header and footer). */
  compact: boolean;
};

/** The chat area for one session or draft. */
export function ChatView({ content, compact }: Props) {
  const { t } = useTranslation();
  const state = useAppQuiet(content.kind === "session" ? [content.id] : []);
  const { accounts, draft, events, send, stop, answer, setOptions, jump, clearJump } = state;
  const session = content.kind === "session" ? findSession(state, content.id) : undefined;
  const sessionEvents = session ? events[session.id] : undefined;
  const items = useMemo(() => buildTranscript(sessionEvents ?? []), [sessionEvents]);
  const context = useMemo(() => contextUse(sessionEvents ?? []), [sessionEvents]);
  // The model the CLI last said it runs (Claude's `system/init`).
  const reportedModel = useMemo(() => {
    const started = [...(sessionEvents ?? [])]
      .reverse()
      .find((e) => e.event.type === "session_started")?.event;
    return started?.type === "session_started" ? started.model : null;
  }, [sessionEvents]);
  // Option changes on a running session wait here for the user's OK (they stop the reply).
  const [pending, setPending] = useState<Partial<Options> | null>(null);
  const [comparing, setComparing] = useState(false);
  // Ultracode picked outside a team: the dialog that turns this chat into one.
  const [teaming, setTeaming] = useState(false);
  const phone = useBreakpoint() === "phone";
  const draftProject = content.kind === "draft" ? content.projectId : null;
  const refreshGit = state.refreshGit;
  // The worktree choice depends on the project's git state; read it now.
  useEffect(() => {
    if (draftProject) void refreshGit({ projectId: draftProject });
  }, [draftProject, refreshGit]);

  // The newest open permission card, which the shortcuts answer.
  const openRequest = useMemo(() => {
    const open = [...items].reverse().find((i) => i.kind === "permission" && i.state === "open");
    return open?.kind === "permission" ? open.id : undefined;
  }, [items]);
  const sessionId = content.kind === "session" && content.view === "chat" ? content.id : null;
  // In a split, only the focused pane's chat takes the shortcuts.
  const focused = focusedContent(state);
  const takesKeys = !compact || (focused?.kind === "session" && focused.id === sessionId);
  const root = useRef<HTMLDivElement>(null);
  // Cards already answered by a shortcut (the CLI confirms later), and when the
  // newest card last changed to one that was underneath an answered card; for one session.
  const keys = useRef({
    session: sessionId,
    answered: new Set<string>(),
    prev: undefined as string | undefined,
    since: 0,
  });
  useEffect(() => {
    // Another session shown: its cards were never under this one's (request ids may repeat).
    if (keys.current.session !== sessionId)
      keys.current = { session: sessionId, answered: new Set(), prev: undefined, since: 0 };
    const k = keys.current;
    if (k.prev && openRequest && k.prev !== openRequest) k.since = Date.now();
    k.prev = openRequest;
    if (!sessionId || !openRequest || !takesKeys) return;
    /** ⌘↵ / Ctrl+Enter allows, Esc denies, unless something else owns the key. */
    const onKey = (e: KeyboardEvent) => {
      const allow = e.key === "Enter" && modHeld(e) && !e.shiftKey;
      if ((!allow && e.key !== "Escape") || e.isComposing || e.repeat) return;
      // Settings or another screen hides the chat (it stays mounted): its card is out of sight.
      if (useApp.getState().screen !== "work" || useSettings.getState().open) return;
      // An open Radix menu or dialog owns these keys (Esc closes it).
      if (document.querySelector('[role="menu"],[role="dialog"]')) return;
      const el = e.target instanceof Element ? e.target : null;
      // In a text field other than this chat's composer, the keys belong to the field.
      if (
        el?.closest("input, textarea, select, [contenteditable]") &&
        !(el.closest("[data-composer]") && root.current?.contains(el))
      )
        return;
      // The composer's open @ or / menu owns Esc.
      if (e.key === "Escape" && el?.getAttribute("aria-controls")) return;
      // Capture phase, so the composer never sends the ⌘↵ meant for the card.
      e.preventDefault();
      e.stopPropagation();
      // Answered already, or just slid into view after the card above it was
      // answered: a quick second press must not answer it unseen.
      if (k.answered.has(openRequest) || Date.now() - k.since < 300) return;
      k.answered.add(openRequest);
      void answer(sessionId, openRequest, allow ? "allow" : "deny");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [sessionId, openRequest, takesKeys, answer]);

  if (content.kind === "session" && !session) return <Empty text={t("chat.emptyPick")} />;

  const isDraft = content.kind === "draft";
  // The CLI view replaces the transcript and the composer alike.
  const cli = content.kind === "session" && content.view === "cli";
  const account = accounts.find((a) => a.id === (session ? session.accountId : draft.accountId));
  const running = session?.status === "running";
  const handingOff = !!session && state.continuing === session.id;
  // Made on another device: read-only here, no CLI view.
  const remote = session?.originDevice ? session : null;
  const queued = session ? state.queue.filter((q) => q.sessionId === session.id) : [];
  // A team agent's pending hand-over shows as a card under its chat.
  const team = session
    ? (state.teams[session.projectId] ?? []).find((x) =>
        x.agents.some((a) => a.sessionId === session.id),
      )
    : undefined;
  const role = team?.agents.find((a) => a.sessionId === session?.id)?.role;
  const handOver = role ? team?.handovers.find((h) => h.from === role) : undefined;
  const usage = account ? state.usage[account.id]?.usage : undefined;
  /** A window's reset time from the latest reading (Unix ms), or null without one. */
  const resetOf = (key: "five_hour" | "seven_day") => {
    const ms = Date.parse(usage?.[`${key}_resets_at`] ?? "");
    return Number.isNaN(ms) ? null : ms;
  };
  // A compared chat sends from the compare bar while it is open.
  const inCompare = !!session && compareOpen(state) && !!state.compare?.ids.includes(session.id);
  const projectId = session?.projectId ?? draftProject;
  const options: Options = session
    ? { model: session.model, effort: session.effort, permissionMode: session.permissionMode }
    : { model: draft.model, effort: draft.effort, permissionMode: draft.permissionMode };
  const onOptions = (p: Partial<Options>) =>
    running ? setPending(p) : void setOptions(session?.id ?? null, p);
  const client = account?.client ?? "claude";

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
      {!compact && (
        <ChatHeader
          client={account?.client ?? "claude"}
          projectName={state.projects.find((p) => p.id === projectId)?.name ?? ""}
          title={session?.title ?? t("chat.newSession")}
          account={account}
          branch={session?.branch ?? null}
          actions={!remote && projectId && <CompareButton onOpen={() => setComparing(true)} />}
          viewSwitch={
            remote ? (
              <span className="flex gap-1.5 text-[11px] text-muted-foreground">
                <span className="rounded-full border border-input px-2 py-px">
                  {t("sidebar.fromOther")}
                </span>
                <span className="rounded-full border border-input px-2 py-px">
                  {t("chat.remote.readOnly")}
                </span>
              </span>
            ) : session && content.kind === "session" ? (
              <ViewSwitch session={session} view={content.view} />
            ) : null
          }
        />
      )}
      {cli ? (
        <TerminalView termKey={`cli:${content.id}`} />
      ) : isDraft ? (
        <Empty text={t("chat.emptyDraft")} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <ChatTranscript
            items={items}
            jumpTo={jump?.sessionId === content.id ? jump.index : undefined}
            onJumped={clearJump}
            client={session?.client ?? "claude"}
            onAnswer={(id, d) => session && void answer(session.id, id, d)}
            // The right panel the diff opens in is not drawn at phone width.
            onOpenDiff={phone ? undefined : () => useApp.getState().showChanges()}
          />
        </div>
      )}
      {draftProject && <WorktreeNotice projectId={draftProject} />}
      {!cli && team && handOver && (
        <HandOverCard
          key={handOver.id}
          handOver={handOver}
          team={team}
          onSend={(to, text) => void state.sendHandOver(handOver.id, to, text)}
          onDismiss={() => void state.dismissHandOver(handOver.id)}
        />
      )}
      {!cli &&
        queued.map((q) => (
          <QueuedCard
            key={q.id}
            item={q}
            account={account?.name ?? ""}
            canSendNow={
              dueItems(
                [q],
                {
                  sessions: Object.values(state.sessions).flat(),
                  projects: state.projects,
                  status: state.status,
                  running: state.running,
                },
                Infinity,
              ).length > 0
            }
            lost={state.queueRetry[q.id]?.lost}
            onCancel={() => void state.cancelQueued(q.id)}
            onSendNow={() => void state.sendQueued(q, true)}
          />
        ))}
      {remote && !cli && <ContinueHere session={remote} />}
      {session && !cli && !remote && <HandedOffNote session={session} />}
      {!cli && !remote && !inCompare && (
        <Composer
          key={content.kind === "session" ? content.id : content.projectId}
          account={account}
          accounts={chatAccounts(accounts)}
          isDraft={isDraft}
          initialText={content.kind === "session" ? state.prefill[content.id] : undefined}
          id={content.kind === "session" ? content.id : content.projectId}
          running={running}
          options={options}
          context={context}
          onSend={(text, attachments) =>
            send(
              content.kind === "draft"
                ? { draftProjectId: content.projectId }
                : { sessionId: content.id },
              text,
              attachments,
            )
          }
          pickFiles={api.attachmentsPick}
          stageFile={api.attachmentsStage}
          files={() =>
            api.gitFiles(
              content.kind === "session"
                ? { sessionId: content.id }
                : { projectId: content.projectId },
            )
          }
          // Claude and OpenCode report their commands; for the others there is no `/` menu.
          commands={
            account?.client === "claude" || account?.client === "open_code"
              ? (state.cliCommands[account.id] ?? null)
              : undefined
          }
          cliOptions={account ? state.cliOptions[account.id] : undefined}
          reportedModel={reportedModel}
          targets={switchTargets(accounts, state.status, account?.id ?? "", state.usage)}
          // A saved chat is handed off (not mid-reply: the summary would miss its end);
          // a draft just changes its account.
          onSwitch={
            session
              ? running || handingOff
                ? undefined
                : (accountId) => void state.handOff(session.id, accountId)
              : (accountId) => void setOptions(null, { accountId })
          }
          handingOff={handingOff}
          onStop={() => session && void stop(session.id)}
          onOptions={onOptions}
          team={team && { auto: team.auto, setAuto: (on) => void state.setTeamAuto(team.id, on) }}
          // A draft has no conversation to brief a team with, so Ultracode there is just top effort.
          onUltracode={
            session && !team
              ? () => {
                  void refreshGit({ projectId: session.projectId });
                  setTeaming(true);
                }
              : undefined
          }
          onAccount={(accountId) => void setOptions(null, { accountId })}
          queue={
            session && account?.client === "claude"
              ? {
                  windows: [
                    { window: "five_hour", resetsAt: resetOf("five_hour") },
                    { window: "seven_day", resetsAt: resetOf("seven_day") },
                  ],
                  onQueue: (text, w, at) => state.queuePrompt(session.id, text, w, at),
                }
              : undefined
          }
          worktree={
            draftProject && state.git[`p:${draftProject}`] !== null
              ? {
                  on: worktreeOn(state, draftProject),
                  disabled: !canWorktree(state, draftProject),
                  onToggle: () =>
                    void setOptions(null, { useWorktree: !worktreeOn(state, draftProject) }),
                }
              : undefined
          }
        />
      )}
      {teaming && session && account && (
        <NewTeamDialog
          projectId={session.projectId}
          accounts={chatAccounts(accounts)}
          preset={{ accountId: account.id, client, briefFrom: session.id }}
          noRepo={noRepo(state, session.projectId)}
          onCreate={state.createTeam}
          // Not made: nothing was written for the drag, so the slider shows the chat's own effort again.
          onClose={() => setTeaming(false)}
        />
      )}
      {comparing && projectId && (
        <CompareDialog
          projectId={projectId}
          accountId={account?.id}
          onClose={() => setComparing(false)}
        />
      )}
      <ConfirmStop
        open={pending !== null}
        onCancel={() => setPending(null)}
        onOk={() => {
          if (pending) void setOptions(session?.id ?? null, pending);
          setPending(null);
        }}
      />
    </div>
  );
}
