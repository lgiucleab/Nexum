/**
 * The main area: the selected session's chat, a new-session draft, or an
 * empty state. Wires the store to the header, transcript and composer.
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import { findSession, focusedContent, useApp } from "../../stores/app";
import { ChatHeader } from "./ChatHeader";
import { Composer, type Options } from "./Composer";
import { ChatTranscript } from "./ChatTranscript";
import { buildTranscript, contextUse } from "./transcript";

/** A centered hint, with an optional action. */
function Empty({ text, action }: { text: string; action?: { label: string; run: () => void } }) {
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

/** The chat area. */
export function ChatView() {
  const { t } = useTranslation();
  const state = useApp();
  const selected = focusedContent(state);
  const { accounts, projects, draft, events, send, stop, answer, setOptions, addProject } = state;
  const session = selected?.kind === "session" ? findSession(state, selected.id) : undefined;
  const sessionEvents = session ? events[session.id] : undefined;
  const items = useMemo(() => buildTranscript(sessionEvents ?? []), [sessionEvents]);
  const context = useMemo(() => contextUse(sessionEvents ?? []), [sessionEvents]);
  // Option changes on a running session wait here for the user's OK (they stop the reply).
  const [pending, setPending] = useState<Partial<Options> | null>(null);

  if (!projects.length) {
    return (
      <Empty
        text={t("chat.emptyNoProjects")}
        action={{ label: t("sidebar.addProject"), run: () => void addProject() }}
      />
    );
  }
  if (
    !selected ||
    selected.kind === "terminal" ||
    selected.kind === "command" ||
    (selected.kind === "session" && !session)
  )
    return <Empty text={t("chat.emptyPick")} />;

  const isDraft = selected.kind === "draft";
  const account = accounts.find((a) => a.id === (session ? session.accountId : draft.accountId));
  const running = session?.status === "running";
  const options: Options = session
    ? { model: session.model, effort: session.effort, permissionMode: session.permissionMode }
    : { model: draft.model, effort: draft.effort, permissionMode: draft.permissionMode };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ChatHeader
        client={account?.client ?? "claude"}
        title={session?.title ?? t("chat.newSession")}
        account={account}
        branch={session?.branch ?? null}
      />
      {isDraft ? (
        <Empty text={t("chat.emptyDraft")} />
      ) : (
        <ChatTranscript
          items={items}
          client={session?.client ?? "claude"}
          onAnswer={(id, d) => session && void answer(session.id, id, d)}
        />
      )}
      <Composer
        key={selected.kind === "session" ? selected.id : selected.projectId}
        account={account}
        accounts={accounts}
        isDraft={isDraft}
        running={running}
        options={options}
        context={context}
        onSend={(text) =>
          send(
            selected.kind === "draft"
              ? { draftProjectId: selected.projectId }
              : { sessionId: selected.id },
            text,
          )
        }
        onStop={() => session && void stop(session.id)}
        onOptions={(p) => (running ? setPending(p) : void setOptions(session?.id ?? null, p))}
        onAccount={(accountId) => void setOptions(null, { accountId })}
      />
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
