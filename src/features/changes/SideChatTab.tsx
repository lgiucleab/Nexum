/**
 * The right panel's Side chat tab: a quick, read-only-by-default chat beside
 * the focused main chat, in its folder. It follows the focused chat (each
 * main chat has its own side chat), starts blank, and offers "Ask about this
 * chat" (a summary into the side composer), "Send to main chat" under each
 * answer (into the main composer), "New side chat" and "Open as chat". None
 * of them sends anything by itself. Also holds ⌘; and Esc's focus moves.
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import * as api from "../../lib/api";
import {
  activeTab,
  chatAccounts,
  findSession,
  focusedContent,
  shownSideChat,
  sideKey,
  useApp,
  useAppQuiet,
  type State,
} from "../../stores/app";
import { ChatTranscript } from "../chat/ChatTranscript";
import { ConfirmStop, Empty } from "../chat/ChatView";
import { Composer, type Options } from "../chat/Composer";
import { fillComposer } from "../chat/mentions";
import { buildTranscript, contextUse } from "../chat/transcript";

/** The read-only mode a side chat starts in. */
const PLAN = "plan";

/** The composer id (session id, or a draft's project id) of the focused main chat, if it has one. */
function mainComposer(s: State): string | null {
  const c = focusedContent(s);
  return c?.kind === "session" ? c.id : c?.kind === "draft" ? c.projectId : null;
}

/** Puts the focus back in the main chat's composer. */
function focusMain() {
  const id = mainComposer(useApp.getState());
  if (id) fillComposer(id, "");
}

/**
 * ⌘; (Ctrl+;): shows the Side chat tab (an open one, else a new one) and
 * focuses the side composer; when that composer already has focus, returns
 * it to the main composer instead.
 */
export function sideChatShortcut() {
  const s = useApp.getState();
  const inSide = document.activeElement?.closest("[data-side-chat]");
  if (s.rightPanel && activeTab(s).kind === "sidechat" && inSide) return focusMain();
  s.panelShortcut("sidechat");
  // The tab is drawn on the next frame.
  requestAnimationFrame(() =>
    document.querySelector<HTMLElement>("[data-side-chat] [data-composer]")?.focus(),
  );
}

/** The tab: the focused main chat's side chat. */
export function SideChatTab() {
  const key = useApp(sideKey);
  // Keyed, so the blank side chat's picks start over for another main chat.
  return key ? <SideChat key={key} mainKey={key} /> : null;
}

/** The side chat of main chat `mainKey` (a session id, or `p:<project>`). */
function SideChat({ mainKey }: { mainKey: string }) {
  const { t } = useTranslation();
  const watchId = useApp((s) => shownSideChat(s, mainKey)?.id ?? "");
  const state = useAppQuiet([watchId]);
  const { stop, answer, setOptions, sendSide, newSideChat, openAsChat } = state;
  const main = findSession(state, mainKey);
  const side = shownSideChat(state, mainKey);
  const accounts = chatAccounts(state.accounts);
  // The blank side chat's picks: the main chat's account preselected (never switched by itself).
  const [draft, setDraft] = useState({
    accountId: main?.accountId ?? accounts[0]?.id ?? null,
    model: null as string | null,
    effort: null as string | null,
    permissionMode: PLAN as string | null,
  });
  const [asking, setAsking] = useState(false);
  // Option changes on a running side chat wait for the user's OK (they stop the reply).
  const [pending, setPending] = useState<Partial<Options> | null>(null);
  const sideEvents = side ? state.events[side.id] : undefined;
  const items = useMemo(() => buildTranscript(sideEvents ?? []), [sideEvents]);
  const context = useMemo(() => contextUse(sideEvents ?? []), [sideEvents]);
  const loadHistory = state.loadHistory;
  const sideId = side?.id;
  useEffect(() => {
    if (sideId) void loadHistory(sideId);
  }, [sideId, loadHistory]);

  // A draft or a terminal has no chat to sit beside: offer the project's folder instead.
  if (!main && state.sideChats[mainKey] === undefined)
    return (
      <Empty
        text={t("sidechat.noChat")}
        action={{ label: t("sidechat.startInFolder"), run: () => newSideChat(mainKey) }}
      />
    );

  const account = state.accounts.find((a) => a.id === (side ? side.accountId : draft.accountId));
  const options: Options = side
    ? { model: side.model, effort: side.effort, permissionMode: side.permissionMode }
    : draft;
  const running = side?.status === "running";
  const composerId = side?.id ?? `side:${mainKey}`;
  const projectId = main?.projectId ?? mainKey.slice(2);
  const toMain = mainComposer(state);

  /** "Ask about this chat": the summary goes into the side composer, unsent. */
  async function ask() {
    if (!main || !account) return;
    setAsking(true);
    const text = await useApp.getState().sideContext(main.id, account.id);
    setAsking(false);
    if (text) fillComposer(composerId, text);
  }

  return (
    <div data-side-chat className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2 text-[12px] text-muted-foreground">
        <span className="truncate text-foreground">{account?.name}</span>
        <span className="min-w-0 flex-1 truncate text-faint">
          {main ? t("sidechat.beside", { title: main.title }) : t("sidechat.inFolder")}
        </span>
        {side && (
          <>
            <button
              type="button"
              onClick={() => newSideChat(mainKey)}
              className="rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
            >
              {t("sidechat.new")}
            </button>
            <button
              type="button"
              onClick={() => void openAsChat(side.id)}
              className="rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
            >
              {t("sidechat.openAsChat")}
            </button>
          </>
        )}
      </div>
      {side ? (
        <ChatTranscript
          compact
          items={items}
          client={side.client}
          jumpTo={state.jump?.sessionId === side.id ? state.jump.index : undefined}
          onJumped={state.clearJump}
          onAnswer={(id, d) => void answer(side.id, id, d)}
          onSendText={
            toMain
              ? (text) => {
                  // Into the main composer when it is on screen, else its saved prefill.
                  if (!fillComposer(toMain, text))
                    useApp.setState((s) => ({ prefill: { ...s.prefill, [toMain]: text } }));
                }
              : undefined
          }
        />
      ) : (
        <Empty text={t("sidechat.empty")} />
      )}
      {options.permissionMode !== PLAN && (
        <p className="mx-3 mb-2 text-[11.5px] text-caution">{t("sidechat.editsNote")}</p>
      )}
      {main && (
        <div className="mx-3 mb-1.5">
          <button
            type="button"
            disabled={asking || !account}
            onClick={() => void ask()}
            className="rounded-full border border-input px-2.5 py-0.5 text-[11.5px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            {asking ? t("sidechat.asking") : t("sidechat.ask")}
          </button>
        </div>
      )}
      {/* Esc (unless the composer's own menu took it) goes back to the main chat. */}
      <div
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing) focusMain();
        }}
      >
        <Composer
          account={account}
          accounts={accounts}
          isDraft={!side}
          id={composerId}
          running={running}
          options={options}
          context={context}
          // The first message creates the side chat with these picks; later ones just send.
          onSend={(text, attachments) =>
            sendSide(mainKey, { ...draft, accountId: draft.accountId ?? "" }, text, attachments)
          }
          pickFiles={api.attachmentsPick}
          stageFile={api.attachmentsStage}
          files={() =>
            api.gitFiles(
              side ? { sessionId: side.id } : main ? { sessionId: main.id } : { projectId },
            )
          }
          commands={account ? (state.cliCommands[account.id] ?? null) : undefined}
          cliOptions={account ? state.cliOptions[account.id] : undefined}
          onStop={() => side && void stop(side.id)}
          onOptions={(p) =>
            !side
              ? setDraft((d) => ({ ...d, ...p }))
              : running
                ? setPending(p)
                : void setOptions(side.id, p)
          }
          onAccount={(accountId) => setDraft((d) => ({ ...d, accountId }))}
        />
      </div>
      <ConfirmStop
        open={pending !== null}
        onCancel={() => setPending(null)}
        onOk={() => {
          if (pending && side) void setOptions(side.id, pending);
          setPending(null);
        }}
      />
    </div>
  );
}
