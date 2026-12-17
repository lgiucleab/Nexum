/**
 * The message box: Enter sends, Shift+Enter adds a line. The bar holds attach,
 * the text and Send (or Stop while a reply is running). Below it, the account
 * and worktree pills (new sessions only) and the clock (send later, when a
 * limit resets) sit left; the model button (model, effort, switching account),
 * the permission mode and the context ring sit right. `@` picks a project file
 * and `/` a command; picking only inserts text.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CLIENT_ACCENT } from "../../components/ClientBadge";
import { ArrowUpIcon, BranchIcon, ClipIcon, ClockIcon, StopIcon } from "../../components/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Tip } from "../../components/ui/tooltip";
import { cn } from "../../lib/cn";
import type { Account, AttachmentSource, QueueWindow } from "../../lib/api";
import { fromFile, fromPath, MAX_ATTACHMENTS, PendingChips, type Pending } from "./Attachments";
import { effortStops, levelFromStored } from "./effort";
import { sendTime } from "./format";
import {
  MENTION_EVENT,
  activeToken,
  insertPick,
  mentionValue,
  rank,
  type MentionDetail,
  type Token,
} from "./mentions";
import { ModelMenu } from "./ModelMenu";
import { displayModel } from "./modelName";
import { OptionPill, type Choice } from "./OptionPill";
import type { SwitchTarget } from "./switchTargets";
import { AccountListBox } from "../accounts/AccountListBox";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";

/** The CLI start-up options the model menu and pills edit. */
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
  /** The session id (or a draft's project id) the Files tab's `@` targets. */
  id?: string;
  /** Sends the text and attachments; resolves false when it failed (both are kept). */
  onSend: (text: string, attachments: AttachmentSource[]) => Promise<boolean>;
  /** Saves pasted or dropped bytes for sending; returns their path. */
  stageFile?: (name: string, bytes: Uint8Array) => Promise<string>;
  /** Opens the file picker for attachments; absent = no paperclip. */
  pickFiles?: () => Promise<string[]>;
  onStop: () => void;
  onOptions: (p: Partial<Options>) => void;
  onAccount: (id: string) => void;
  /** New sessions in a git repository: whether to work in a new worktree. */
  worktree?: { on: boolean; disabled: boolean; onToggle: () => void };
  /** Lists the project's files for `@` (null: not a git repository). */
  files?: () => Promise<string[] | null>;
  /** Models and modes the account's CLI offers (OpenCode); undefined = Claude's own lists. */
  cliOptions?: { models: string[]; modes: string[] };
  /** The account's `/` commands, as its CLI last reported them; null before it has run. */
  commands?: { names: string[]; skills: string[] } | null;
  /** Existing sessions: the limit windows to queue for (`resetsAt` null = no reading). */
  queue?: {
    windows: { window: QueueWindow; resetsAt: number | null }[];
    /** Queues the text; resolves false when it failed (the text is kept). */
    onQueue: (text: string, window: QueueWindow, runAfter: number) => Promise<boolean>;
  };
  /** The model id the CLI last reported, if any ("claude-opus-5-5"). */
  reportedModel?: string | null;
  /** The accounts "More models" offers. */
  targets?: SwitchTarget[];
  /** Picks one of `targets`; absent = none can be picked now. */
  onSwitch?: (accountId: string) => void;
  /** This chat is being handed off: the model button says so. */
  handingOff?: boolean;
};

/**
 * Exact Claude models (current, then recent), shown by name ("Sonnet 4.5"); null = the
 * CLI's default. Eight at most, so the 1–9 keys reach each one.
 */
const MODELS = [
  null,
  "claude-fable-5-2",
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-opus-4-1",
  "claude-sonnet-4-5",
  "claude-haiku-4-5",
] as const;
/** Permission modes offered; the modes that skip prompts are left out on purpose. */
const MODES = [null, "acceptEdits", "plan"] as const;

/** The composer. */
export function Composer(p: ComposerProps) {
  const { t } = useTranslation();
  const [text, setText] = useState(p.initialText ?? "");
  // One state for both, so a refusal decided while adding can't be lost.
  const [{ pending, attachError }, setAttached] = useState<{
    pending: Pending[];
    attachError: string | null;
  }>({ pending: [], attachError: null });
  const canSend = (text.trim() !== "" || pending.length > 0) && !(p.isDraft && !p.account);
  const box = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [caret, setCaret] = useState(text.length);
  // The menu only shows while the box has focus.
  const [focused, setFocused] = useState(false);
  // Esc hides the menu until the text changes.
  const [dismissed, setDismissed] = useState(false);
  // undefined: not read yet; read when the caret reaches an `@` word, dropped when it leaves.
  const [fileList, setFileList] = useState<string[] | null | "loading" | undefined>(undefined);
  // onChange and onSelect both fire for one keystroke: this keeps it to one read.
  const reading = useRef(false);
  const [selected, setSelected] = useState(0);
  // The effort stop under the pointer while dragging; null shows the stored one.
  const [liveEffort, setLiveEffort] = useState<string | null>(null);
  // A file picked in the Files tab for this composer goes at the end of the text;
  // text from elsewhere (a side chat) goes on its own paragraph.
  useEffect(() => {
    if (!p.id) return;
    const onMention = (e: Event) => {
      const detail = (e as CustomEvent<MentionDetail>).detail;
      if (detail.id !== p.id) return;
      detail.received = true;
      const { path, text: added } = detail;
      if (path !== undefined)
        setText((t) => `${t}${t && !/\s$/.test(t) ? " " : ""}${mentionValue(path)} `);
      else if (added) setText((t) => (t.trim() ? `${t.trimEnd()}\n\n${added}` : added));
      box.current?.focus();
    };
    window.addEventListener(MENTION_EVENT, onMention);
    return () => window.removeEventListener(MENTION_EVENT, onMention);
  }, [p.id]);
  // Where the caret goes after a pick, applied once the new text is on screen.
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    box.current?.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [text]);

  const token = focused && !dismissed ? activeToken(text, caret) : null;
  // `@` needs a file source; `/` a CLI that reports commands (undefined = it doesn't).
  const menu = token && (token.kind === "@" ? p.files : p.commands !== undefined) ? token : null;
  const list = menu?.kind === "@" ? fileList : menu ? p.commands?.names : undefined;
  const query = menu?.query;
  // Ranking 20 000 paths is too slow to redo on every arrow press.
  const rows = useMemo(
    () => (Array.isArray(list) && query !== undefined ? rank(list, query) : []),
    [list, query],
  );
  const loading = menu?.kind === "@" && fileList === "loading";
  const empty = !menu
    ? null
    : loading
      ? t("chat.mention.loading")
      : menu.kind === "/" && !p.commands
        ? t("chat.mention.noCommands")
        : menu.kind === "@" && fileList === null
          ? t("chat.mention.notRepo")
          : null;
  const current = Math.min(selected, rows.length - 1);

  /** Tracks the caret; reads the files when it reaches an `@` word, forgets them when it leaves. */
  function follow(next: string, at: number) {
    setCaret(at);
    if (activeToken(next, at)?.kind !== "@") {
      if (!reading.current) setFileList(undefined);
    } else if (fileList === undefined && p.files && !reading.current) {
      reading.current = true;
      setFileList("loading");
      p.files()
        .then(setFileList, () => setFileList(null))
        .finally(() => (reading.current = false));
    }
  }

  /** Takes in typed text: a fresh menu (Esc undone, first row chosen). */
  function edit(next: string, at: number) {
    setText(next);
    setDismissed(false);
    setSelected(0);
    follow(next, at);
  }

  /** Inserts the picked row in place of the token. */
  function pick(t: Token, value: string) {
    const r = insertPick(text, caret, t, value);
    pendingCaret.current = r.caret;
    setText(r.text);
    setCaret(r.caret);
    setFileList(undefined);
  }

  /** Adds checked attachments; the last refusal (if any) is shown under the chips. */
  async function attach(
    found: Promise<Pending | { error: string; values?: Record<string, string> }>[],
  ) {
    const results = await Promise.all(found);
    let error: string | null = null;
    const ok: Pending[] = [];
    for (const r of results) {
      if ("error" in r) error = t(r.error, r.values ?? {});
      else ok.push(r);
    }
    setAttached(({ pending: now }) => {
      const room = Math.max(0, MAX_ATTACHMENTS - now.length);
      return {
        pending: [...now, ...ok.slice(0, room)],
        attachError: ok.length > room ? t("chat.attach.tooMany") : error,
      };
    });
  }

  /** A pasted or dropped file, staged in the backend. */
  const stagedFrom = (file: File) =>
    fromFile(file, p.stageFile ?? (() => Promise.reject(new Error("no staging"))));

  /** Removes one pending attachment. */
  function unattach(index: number) {
    const gone = pending[index];
    if (gone?.preview) URL.revokeObjectURL(gone.preview);
    setAttached({ pending: pending.filter((_, i) => i !== index), attachError: null });
  }

  /** Sends and clears the box, unless sending failed. */
  async function send() {
    if (!canSend) return;
    if (
      await p.onSend(
        text,
        pending.map((a) => a.source),
      )
    ) {
      setText("");
      pending.forEach((a) => a.preview && URL.revokeObjectURL(a.preview));
      setAttached({ pending: [], attachError: null });
    }
  }

  const modeLabel = (m: string | null) => t(`chat.options.${m ?? "ask"}`);
  const client = p.account?.client ?? "claude";
  const opencode = client === "open_code";
  // OpenCode starts in `build`; its modes have no separate "ask" state.
  const cliModeLabel = (m: string | null) => t(`chat.options.${m ?? "build"}`, m ?? "build");
  // A value OpenCode doesn't offer (kept from a Claude account) isn't sent, so show the default.
  const offered = (v: string | null, list: string[] | undefined) =>
    // Before the CLI has reported its list, trust the stored value.
    list === undefined || (v !== null && list.includes(v)) ? v : null;
  /** Menu choices from a list of values. */
  const choices = <V,>(values: readonly V[], label: (v: V) => string): Choice<V>[] =>
    values.map((value) => ({ value, label: label(value) }));
  const model = opencode ? offered(p.options.model, p.cliOptions?.models) : p.options.model;
  // OpenCode takes no effort: no slider.
  const stops = effortStops(client);
  const savedLevel = stops ? levelFromStored(stops, p.options.effort) : "";
  // The pill follows the drag; the slider gets only the saved level, or it would see the
  // dragged level as already committed and never report the release.
  const level = liveEffort ?? savedLevel;

  return (
    <div
      // Same 760px column as the transcript; 18px side margins on narrow panes.
      className="relative mx-auto mb-3.5 w-[calc(100%-36px)] max-w-[760px]"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length === 0) return;
        // Files are attachments here, not a pane being moved.
        e.preventDefault();
        e.stopPropagation();
        void attach(Array.from(e.dataTransfer.files, stagedFrom));
      }}
    >
      {menu && (
        <MentionMenu
          kind={menu.kind}
          rows={rows}
          skills={p.commands?.skills ?? []}
          selected={current}
          empty={empty}
          id={listId}
          onPick={(v) => pick(menu, v)}
        />
      )}
      <div className="rounded-[14px] border border-input bg-background-secondary px-3 py-2.5 shadow-sm">
        <PendingChips items={pending} onRemove={unattach} />
        {attachError && <p className="pb-1.5 text-[13px] text-red">{attachError}</p>}
        <textarea
          ref={box}
          // Lets the chat's approval shortcuts tell the composer from other text fields.
          data-composer=""
          onPaste={(e) => {
            const files = e.clipboardData?.files;
            if (!files || files.length === 0) return;
            e.preventDefault();
            void attach(Array.from(files, stagedFrom));
          }}
          value={text}
          rows={Math.max(2, Math.min(8, text.split("\n").length))}
          aria-controls={menu ? listId : undefined}
          aria-activedescendant={menu && rows.length > 0 ? `${listId}-${current}` : undefined}
          onChange={(e) => edit(e.target.value, e.target.selectionStart)}
          onSelect={(e) => follow(e.currentTarget.value, e.currentTarget.selectionStart)}
          onFocus={(e) => {
            setFocused(true);
            follow(e.currentTarget.value, e.currentTarget.selectionStart);
          }}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            // Keys inside an IME composition belong to the IME (picking a candidate).
            if (e.nativeEvent.isComposing) return;
            if (menu && e.key === "Escape") {
              e.preventDefault();
              setDismissed(true);
              return;
            }
            if (menu && rows.length > 0) {
              const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
              if (move) {
                e.preventDefault();
                setSelected((current + move + rows.length) % rows.length);
                return;
              }
              if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
                e.preventDefault();
                pick(menu, rows[current]);
                return;
              }
            }
            // A half-typed `@path` must not be sent while the list is still coming.
            if (loading && (e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
              e.preventDefault();
              return;
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={t("chat.placeholder")}
          className="min-h-[3.25rem] w-full resize-none overflow-x-hidden bg-transparent px-0.5 py-1 outline-none placeholder:text-faint"
        />
        <div className="flex items-center gap-1.5">
          {p.pickFiles && (
            <button
              type="button"
              aria-label={t("chat.attach.button")}
              title={t("chat.attach.button")}
              onClick={() =>
                void p
                  .pickFiles?.()
                  .then((paths) => attach(paths.map((path) => Promise.resolve(fromPath(path)))))
              }
              className="grid h-7 w-7 flex-none place-items-center rounded-md text-muted hover:bg-default hover:text-foreground"
            >
              <ClipIcon />
            </button>
          )}
          <span className="ml-auto flex items-center gap-1.5">
            <ModelMenu
              accent={CLIENT_ACCENT[client]}
              label={
                p.handingOff ? (
                  t("chat.handOff.working")
                ) : (
                  <>
                    {displayModel(model, p.reportedModel)}
                    {stops && <span className="text-muted">{t(`effort.levels.${level}`)}</span>}
                  </>
                )
              }
              disabled={p.handingOff}
              models={opencode ? [null, ...(p.cliOptions?.models ?? [])] : [...MODELS]}
              model={model}
              onModel={(m) => p.onOptions({ model: m })}
              stops={stops}
              effort={savedLevel}
              onEffortInput={setLiveEffort}
              onEffortCommit={(id) => {
                setLiveEffort(null);
                p.onOptions({ effort: id });
              }}
              targets={p.targets ?? []}
              onSwitch={p.onSwitch}
            />
            {p.running ? (
              <button
                type="button"
                onClick={p.onStop}
                aria-label={t("chat.stop")}
                className="grid h-[26px] w-[26px] flex-none place-items-center rounded-full bg-default text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <StopIcon />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void send()}
                disabled={!canSend}
                aria-label={t("chat.send")}
                className="grid h-[26px] w-[26px] flex-none place-items-center rounded-full bg-primary text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40"
              >
                <ArrowUpIcon />
              </button>
            )}
          </span>
        </div>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 px-1">
        {p.isDraft && (
          <DraftAccount
            account={p.account}
            targets={p.targets ?? []}
            accounts={p.accounts}
            onPick={p.onAccount}
          />
        )}
        {p.worktree && <WorktreePill {...p.worktree} />}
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
        <span className="ml-auto flex items-center gap-1.5">
          {opencode ? (
            <OptionPill
              label={cliModeLabel(
                offered(p.options.permissionMode, p.cliOptions?.modes ?? ["build", "plan"]),
              )}
              heading={t("chat.options.opencodeMode")}
              choices={choices(p.cliOptions?.modes ?? ["build", "plan"], cliModeLabel)}
              onPick={(permissionMode) => p.onOptions({ permissionMode })}
            />
          ) : (
            <OptionPill
              label={modeLabel(p.options.permissionMode)}
              heading={t("chat.options.mode")}
              choices={choices(MODES, modeLabel)}
              onPick={(permissionMode) => p.onOptions({ permissionMode })}
            />
          )}
          {p.context !== null && <ContextRing use={p.context} />}
        </span>
      </div>
    </div>
  );
}

/** A small ring filled to the context use (0..1); the tooltip gives the percentage. */
function ContextRing({ use }: { use: number }) {
  const { t } = useTranslation();
  const label = t("chat.context", { pct: Math.round(use * 100) });
  const r = 6;
  const length = 2 * Math.PI * r;
  return (
    <Tip label={label}>
      <span role="img" aria-label={label} tabIndex={0} className="grid h-6 w-6 place-items-center">
        <svg viewBox="0 0 16 16" width={16} height={16} fill="none" strokeWidth={2}>
          <circle cx={8} cy={8} r={r} stroke="var(--color-input)" />
          <circle
            cx={8}
            cy={8}
            r={r}
            stroke="var(--color-primary)"
            strokeLinecap="round"
            strokeDasharray={`${Math.min(1, Math.max(0, use)) * length} ${length}`}
            transform="rotate(-90 8 8)"
          />
        </svg>
      </span>
    </Tip>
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
          className="grid h-7 w-7 place-items-center rounded-full text-muted hover:bg-default hover:text-foreground disabled:opacity-40"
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
              <span className="text-[13px] text-faint">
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
        "flex items-center gap-1 rounded-md px-2 py-0.5 text-[12.5px] whitespace-nowrap disabled:opacity-50",
        on ? "bg-primary-soft text-primary" : "bg-default text-muted hover:text-foreground",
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

/** The popover above the composer listing files (`@`) or commands (`/`). */
function MentionMenu(p: {
  kind: "@" | "/";
  rows: string[];
  skills: string[];
  selected: number;
  /** Shown instead of rows (loading, no repository, no command list yet). */
  empty: string | null;
  /** The listbox id; row `i` is `${id}-${i}` (the textarea points at it). */
  id: string;
  onPick: (value: string) => void;
}) {
  const { t } = useTranslation();
  const list = useRef<HTMLUListElement>(null);
  // Arrows can move the choice past the visible rows: keep it in view.
  useEffect(() => {
    list.current?.children[p.selected]?.scrollIntoView?.({ block: "nearest" });
  }, [p.selected]);
  // The dimmed part: a file's folder, or a command's plugin.
  const split = (v: string) => {
    const at = p.kind === "@" ? v.lastIndexOf("/") + 1 : v.indexOf(":") + 1;
    return [v.slice(0, at), v.slice(at)];
  };
  return (
    <div className="absolute bottom-full left-0 mb-1.5 w-[420px] max-w-full overflow-hidden rounded-[10px] border border-input bg-surface shadow-[0_10px_30px_#0008]">
      <div className="px-3 pt-2 pb-1 text-[11.5px] tracking-[.06em] text-faint uppercase">
        {t(p.kind === "@" ? "chat.mention.files" : "chat.mention.commands")}
      </div>
      {p.empty ? (
        <p className="px-3 py-2.5 text-[13px] text-faint">{p.empty}</p>
      ) : p.rows.length === 0 ? (
        <p className="px-3 py-2.5 text-[13px] text-faint">{t("chat.mention.noMatch")}</p>
      ) : (
        <ul ref={list} id={p.id} role="listbox" className="max-h-[240px] overflow-y-auto">
          {p.rows.map((v, i) => {
            const [dim, main] = split(v);
            return (
              <li
                key={v}
                id={`${p.id}-${i}`}
                role="option"
                aria-selected={i === p.selected}
                // mousedown, not click: the textarea keeps its focus and caret.
                onMouseDown={(e) => {
                  e.preventDefault();
                  p.onPick(v);
                }}
                className={cn(
                  "flex cursor-pointer items-baseline gap-2 px-3 py-[5px] font-mono text-[13px]",
                  i === p.selected && "bg-default shadow-[inset_2px_0_var(--color-primary)]",
                )}
              >
                <span className="truncate">
                  {p.kind === "/" && "/"}
                  <span className="text-faint">{dim}</span>
                  {main}
                </span>
                {p.skills.includes(v) && (
                  <span className="ml-auto rounded border border-input px-1.5 font-sans text-[11px] text-muted">
                    {t("chat.mention.skill")}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="border-t border-border px-3 py-1.5 text-[11.5px] text-faint">
        {t("chat.mention.help")}
      </div>
    </div>
  );
}

/** A new chat's account: a pill that opens the accounts list box, grouped by provider. */
function DraftAccount(p: {
  account?: Account;
  targets: SwitchTarget[];
  accounts: Account[];
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // Only the accounts a chat can use are offered; the rest of `targets` isn't shown here.
  const ids = new Set(p.accounts.map((a) => a.id));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "rounded-md bg-default px-2 py-0.5 text-[12.5px] whitespace-nowrap text-muted hover:text-foreground",
            !p.account && "bg-warn-bg text-warn-text",
          )}
        >
          {p.account?.name ?? t("chat.pickAccount")}
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="p-1">
        <AccountListBox
          targets={p.targets.filter((x) => ids.has(x.account.id))}
          onSelect={(id) => {
            p.onPick(id);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
