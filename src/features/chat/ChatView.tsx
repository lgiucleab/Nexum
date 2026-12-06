/**
 * One session's chat (or its CLI view), or a new-session draft. Wires the
 * store to the header, transcript and composer.
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import { findSession, useApp } from "../../stores/app";
import { ViewSwitch } from "../panes/ViewSwitch";
import { TerminalView } from "../terminals/TerminalView";
import { ChatHeader } from "./ChatHeader";
import { Composer, type Options } from "./Composer";
import { ChatTranscript } from "./ChatTranscript";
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
    <div className="grid flex-1 place-items-center text-dim">
      <div className="flex flex-col items-center gap-3">
        {text}
        {action && (
          <button
            type="button"
            onClick={action.run}
            className="rounded-[7px] bg-amber px-3 py-1 text-[12px] font-semibold text-on-amber"
          >
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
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
  const state = useApp();
  const { accounts, draft, events, send, stop, answer, setOptions } = state;
  const session = content.kind === "session" ? findSession(state, content.id) : undefined;
  const sessionEvents = session ? events[session.id] : undefined;
  const items = useMemo(() => buildTranscript(sessionEvents ?? []), [sessionEvents]);
  const context = useMemo(() => contextUse(sessionEvents ?? []), [sessionEvents]);
  // Option changes on a running session wait here for the user's OK (they stop the reply).
  const [pending, setPending] = useState<Partial<Options> | null>(null);

  if (content.kind === "session" && !session) return <Empty text={t("chat.emptyPick")} />;

  const isDraft = content.kind === "draft";
  const cli = content.kind === "session" && content.view === "cli";
  const account = accounts.find((a) => a.id === (session ? session.accountId : draft.accountId));
  const running = session?.status === "running";
  const options: Options = session
    ? { model: session.model, effort: session.effort, permissionMode: session.permissionMode }
    : { model: draft.model, effort: draft.effort, permissionMode: draft.permissionMode };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!compact && (
        <ChatHeader
          client={account?.client ?? "claude"}
          title={session?.title ?? t("chat.newSession")}
          account={account}
          branch={session?.branch ?? null}
          viewSwitch={
            session && content.kind === "session" ? (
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
        <ChatTranscript
          items={items}
          client={session?.client ?? "claude"}
          onAnswer={(id, d) => session && void answer(session.id, id, d)}
        />
      )}
      {!cli && (
        <Composer
          key={content.kind === "session" ? content.id : content.projectId}
          account={account}
          accounts={accounts}
          isDraft={isDraft}
          running={running}
          options={options}
          context={context}
          onSend={(text) =>
            send(
              content.kind === "draft"
                ? { draftProjectId: content.projectId }
                : { sessionId: content.id },
              text,
            )
          }
          onStop={() => session && void stop(session.id)}
          onOptions={(p) => (running ? setPending(p) : void setOptions(session?.id ?? null, p))}
          onAccount={(accountId) => void setOptions(null, { accountId })}
        />
      )}
      <Dialog open={pending !== null} onOpenChange={(o) => !o && setPending(null)}>
        <DialogContent>
          <DialogTitle>{t("chat.confirmStop.title")}</DialogTitle>
          <DialogDescription>{t("chat.confirmStop.body")}</DialogDescription>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPending(null)}
              className="rounded-[7px] border border-line2 bg-panel2 px-3 py-1 text-[12px]"
            >
              {t("chat.confirmStop.cancel")}
            </button>
            <button
              type="button"
              onClick={() => {
                if (pending) void setOptions(session?.id ?? null, pending);
                setPending(null);
              }}
              className="rounded-[7px] bg-amber px-3 py-1 text-[12px] font-semibold text-on-amber"
            >
              {t("chat.confirmStop.ok")}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
