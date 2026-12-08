/**
 * The message box: Enter sends, Shift+Enter adds a line. Pills choose the
 * account and worktree (new sessions only), model, effort and permission mode; the right
 * side shows context use, the clock (send later, when a limit resets) and
 * Send, or Stop while a reply is running.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpIcon, BranchIcon, ClockIcon, StopIcon } from "../../components/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Tip } from "../../components/ui/tooltip";
import { cn } from "../../lib/cn";
import type { Account, QueueWindow } from "../../lib/api";
import { sendTime } from "./format";
import { OptionPill, type Choice } from "./OptionPill";

/** The CLI start-up options the pills edit. */
export type Options = {
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
};

/** Props for the composer. */
export type ComposerProps = {
  account: Account | undefined;
  accounts: Account[];
  isDraft: boolean;
  running: boolean;
  options: Options;
  /** Context use 0..1, or null when unknown. */
  context: number | null;
  /** What the box starts with ("Continue here" puts its summary there). */
  initialText?: string;
  /** Sends the text; resolves false when it failed (the text is kept). */
  onSend: (text: string) => Promise<boolean>;
  onStop: () => void;
  onOptions: (p: Partial<Options>) => void;
  onAccount: (id: string) => void;
  /** New sessions in a git repository: whether to work in a new worktree. */
  worktree?: { on: boolean; disabled: boolean; onToggle: () => void };
  /** Existing sessions: the limit windows to queue for (`resetsAt` null = no reading). */
  queue?: {
    windows: { window: QueueWindow; resetsAt: number | null }[];
    /** Queues the text; resolves false when it failed (the text is kept). */
    onQueue: (text: string, window: QueueWindow, runAfter: number) => Promise<boolean>;
  };
};

/** Model aliases the Claude CLI accepts; null = its default. */
const MODELS = [null, "opus", "sonnet", "haiku"] as const;
/** `--effort` levels; null = the CLI's default. */
const EFFORTS = [null, "low", "medium", "high", "xhigh", "max"] as const;
/** Permission modes offered; the modes that skip prompts are left out on purpose. */
const MODES = [null, "acceptEdits", "plan"] as const;

/** The composer. */
export function Composer(p: ComposerProps) {
  const { t } = useTranslation();
  const [text, setText] = useState(p.initialText ?? "");
  const canSend = text.trim() !== "" && !(p.isDraft && !p.account);

  /** Sends and clears the box, unless sending failed. */
  async function send() {
    if (!canSend) return;
    if (await p.onSend(text)) setText("");
  }

  const modelLabel = (m: string | null) => t(m ? `chat.options.${m}` : "chat.options.defaultModel");
  const effortLabel = (e: string | null) =>
    e
      ? t("chat.options.effortValue", { value: t(`chat.options.${e}`) })
      : t("chat.options.defaultEffort");
  const modeLabel = (m: string | null) => t(`chat.options.${m ?? "ask"}`);
  /** Menu choices from a list of values. */
  const choices = <V,>(values: readonly V[], label: (v: V) => string): Choice<V>[] =>
    values.map((value) => ({ value, label: label(value) }));

  return (
    <div className="mx-[18px] mb-3.5 rounded-[14px] border border-line2 bg-panel px-3 py-2.5">
      <textarea
        value={text}
        rows={Math.min(8, Math.max(2, text.split("\n").length))}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
        placeholder={t("chat.placeholder", {
          client: t(`clients.${p.account?.client ?? "claude"}`),
        })}
        className="w-full resize-none bg-transparent px-0.5 pt-1 pb-2 outline-none placeholder:text-faint"
      />
      <div className="flex items-center gap-1.5">
        {p.isDraft && (
          <OptionPill
            label={p.account?.name ?? t("chat.pickAccount")}
            heading={t("shell.rail")}
            attention={!p.account}
            choices={p.accounts.map((a) => ({ value: a.id, label: a.name }))}
            onPick={p.onAccount}
          />
        )}
        <OptionPill
          label={modelLabel(p.options.model)}
          heading={t("chat.options.model")}
          choices={choices(MODELS, modelLabel)}
          onPick={(model) => p.onOptions({ model })}
        />
        <OptionPill
          label={effortLabel(p.options.effort)}
          heading={t("chat.options.effort")}
          choices={choices(EFFORTS, effortLabel)}
          onPick={(effort) => p.onOptions({ effort })}
        />
        <OptionPill
          label={modeLabel(p.options.permissionMode)}
          heading={t("chat.options.mode")}
          choices={choices(MODES, modeLabel)}
          onPick={(permissionMode) => p.onOptions({ permissionMode })}
        />
        {p.worktree && <WorktreePill {...p.worktree} />}
        <span className="ml-auto flex items-center gap-2">
          {p.context !== null && (
            <span className="font-mono text-[11px] text-faint">
              {t("chat.context", { pct: Math.round(p.context * 100) })}
            </span>
          )}
          {p.queue && (
            <SendLater
              {...p.queue}
              account={p.account?.name ?? ""}
              disabled={text.trim() === ""}
              onPick={async (w, at) => {
                if (await p.queue?.onQueue(text, w, at)) setText("");
              }}
            />
          )}
          {p.running ? (
            <button
              type="button"
              onClick={p.onStop}
              aria-label={t("chat.stop")}
              className="grid h-7 w-7 place-items-center rounded-full bg-panel2 text-text"
            >
              <StopIcon />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void send()}
              disabled={!canSend}
              aria-label={t("chat.send")}
              className="grid h-7 w-7 place-items-center rounded-full bg-amber text-on-amber disabled:opacity-40"
            >
              <ArrowUpIcon />
            </button>
          )}
        </span>
      </div>
    </div>
  );
}

/** The clock button and its "Send when <account>'s limit resets" menu. */
function SendLater(
  p: NonNullable<ComposerProps["queue"]> & {
    account: string;
    disabled: boolean;
    onPick: (window: QueueWindow, at: number) => void;
  },
) {
  const { t, i18n } = useTranslation();
  // Read when the menu opens: a reset already past would send at once.
  const [now, setNow] = useState(() => Date.now());
  return (
    <DropdownMenu onOpenChange={(open) => open && setNow(Date.now())}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={p.disabled}
          aria-label={t("queue.sendLater")}
          className="grid h-7 w-7 place-items-center rounded-full text-dim hover:bg-panel2 hover:text-text disabled:opacity-40"
        >
          <ClockIcon />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end">
        <DropdownMenuLabel>{t("queue.menuTitle", { account: p.account })}</DropdownMenuLabel>
        {p.windows.map(({ window, resetsAt: at }) => {
          const resetsAt = at !== null && at > now ? at : null;
          return (
            <DropdownMenuItem
              key={window}
              disabled={resetsAt === null}
              onSelect={() => resetsAt !== null && p.onPick(window, resetsAt)}
              className="flex justify-between gap-6"
            >
              {t(window === "five_hour" ? "queue.fiveHour" : "queue.sevenDay")}
              <span className="text-[12px] text-faint">
                {resetsAt === null ? t("queue.noReading") : sendTime(resetsAt, i18n.language)}
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** `⑂ New worktree` (amber) or `⑂ Same folder`; a click toggles it. */
function WorktreePill({ on, disabled, onToggle }: NonNullable<ComposerProps["worktree"]>) {
  const { t } = useTranslation();
  const pill = (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        "flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] disabled:opacity-50",
        on ? "bg-amber-bg text-amber" : "bg-panel2 text-dim hover:text-text",
      )}
    >
      <BranchIcon width={12} height={12} />
      {t(on ? "chat.worktreeOn" : "chat.worktreeOff")}
    </button>
  );
  if (!disabled) return pill;
  return (
    <Tip label={t("chat.worktreeNeedsCommit")}>
      {/* A disabled button gets no hover events, so the tip sits on a wrapper. */}
      <span className="inline-flex">{pill}</span>
    </Tip>
  );
}
