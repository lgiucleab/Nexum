/**
 * A session's IDE view: its folder's files (left), an editor with tabs
 * (centre), and a dock with a shell in that folder and a preview of a
 * localhost address (bottom). The agent keeps working while it is open; its
 * changes reload clean tabs and ask about tabs with unsaved edits. The left
 * side switches between the file tree (with create, rename and Trash) and a
 * search across files; the dock's height is dragged and remembered.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshIcon, OpenIcon, XIcon } from "../../components/icons";
import * as api from "../../lib/api";
import type { ApiError, Session } from "../../lib/api";
import { cn } from "../../lib/cn";
import { targetKey, useApp } from "../../stores/app";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../components/ui/dialog";
import { isWindows, modLabel } from "../../lib/platform";
import { FileTree, type TreeActions } from "../changes/FileTree";
import { buildTranscript, sessionLine } from "../chat/transcript";
import { TerminalView } from "../terminals/TerminalView";
import { terminals } from "../terminals/registry";
import { CodeEditor } from "./CodeEditor";
import { NO_TABS, useIde } from "./store";
import { SearchPanel } from "./SearchPanel";
import {
  closeTab,
  dropPath,
  edit,
  keepMine,
  loadTheirs,
  movePath,
  openTab,
  saved,
  sync,
  type Tabs,
} from "./tabs";
import { localUrl } from "./urls";

/** Shows a failed file call in the app's error bar. */
const report = (e: unknown) => useApp.setState({ error: e as ApiError });

/** The view for one session. */
export function IdeView({ session }: { session: Session }) {
  const { t } = useTranslation();
  const id = session.id;
  const target = { sessionId: id };
  const termKey = `ide:${id}`;
  const tabs = useIde((s) => s.tabs[id] ?? NO_TABS);
  const change = (fn: (t: Tabs) => Tabs) => useIde.getState().change(id, fn);
  const status = useApp((s) => s.git[targetKey({ sessionId: id })]);
  const tab = tabs.list.find((x) => x.path === tabs.active) ?? null;
  // A permission card lives in the chat, which this view hides.
  const events = useApp((s) => s.events[id]);
  const waiting = useMemo(() => sessionLine(buildTranscript(events ?? [])), [events]);
  const [side, setSide] = useState<"files" | "search">("files");
  const [goto, setGoto] = useState<{ path: string; line: number } | null>(null);
  // The question on screen, and how to tell the tree what came of it.
  const [trashing, setTrashing] = useState<{
    path: string;
    done: (ok: boolean) => void;
  } | null>(null);
  /** Re-reads git status, which refreshes the tree. */
  const refresh = () => void useApp.getState().refreshGit(target);
  const trashWord = { context: isWindows ? "win" : undefined };

  // The shell, and the dev server address it prints. Watch first, so no output is missed.
  useEffect(() => {
    // Whole lines only: an address can arrive split across two chunks.
    let partial = "";
    const stop = terminals.watch(termKey, (text) => {
      const lines = (partial + text).split(/\r?\n/);
      partial = lines.pop()!.slice(-500);
      for (const line of lines) {
        const url = localUrl(line);
        if (url) useIde.getState().setUrl(id, url);
      }
    });
    void terminals.start(termKey, (c, r, ch) => api.ptyOpenSessionShell(id, c, r, ch));
    return stop;
  }, [id, termKey]);

  // This session's git status, on its own clock: the app's refresh only covers the
  // right panel's target, and a changed status is what re-reads the open files.
  useEffect(() => {
    const refresh = () => void useApp.getState().refreshGit({ sessionId: id });
    refresh();
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), 10_000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [id]);

  // When the status changes (after a turn, or files changed), re-read the open files.
  useEffect(() => {
    const open = useIde.getState().tabs[id]?.list ?? [];
    if (!open.length) return;
    // A save that lands while these reads run makes their text stale: drop those.
    const bases = new Map(open.map((x) => [x.path, x.base]));
    let live = true;
    void Promise.all(
      open.map((x) =>
        api.readProjectFile({ sessionId: id }, x.path).then(
          (text) => [x.path, text] as const,
          () => null,
        ),
      ),
    ).then((read) => {
      if (!live) return;
      change((t) => {
        const fresh = read.filter(
          (r) => r !== null && t.list.find((x) => x.path === r[0])?.base === bases.get(r[0]),
        );
        return sync(t, Object.fromEntries(fresh as [string, string][]));
      });
    });
    return () => {
      live = false;
    };
    // `change` only wraps the store; the status object is what signals a re-read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, id]);

  /** Opens a file in a tab (reading it the first time). */
  async function open(path: string) {
    if (tabs.list.some((x) => x.path === path)) return change((t) => openTab(t, path, ""));
    try {
      const text = await api.readProjectFile(target, path);
      change((t) => openTab(t, path, text));
    } catch (e) {
      report(e);
    }
  }

  const actions: TreeActions = {
    async create(path, folder) {
      try {
        await api.createProjectFile(target, path, folder);
        refresh();
        if (!folder) await open(path);
        return true;
      } catch (e) {
        report(e);
        return false;
      }
    },
    async rename(from, to) {
      try {
        await api.renameProjectFile(target, from, to);
        change((t) => movePath(t, from, to));
        refresh();
        return true;
      } catch (e) {
        report(e);
        return false;
      }
    },
    trash: (path) => new Promise((done) => setTrashing({ path, done })),
  };

  /** Moves the file or folder the dialog asked about to the Trash. */
  async function trash(path: string): Promise<boolean> {
    try {
      await api.trashProjectFile(target, path);
      change((t) => dropPath(t, path));
      refresh();
      return true;
    } catch (e) {
      report(e);
      return false;
    }
  }

  /** Saves the active tab. */
  async function save() {
    if (!tab) return;
    const { path, text } = tab;
    try {
      await api.writeProjectFile(target, path, text);
      change((t) => saved(t, path, text));
    } catch (e) {
      report(e);
    }
  }

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-[220px] flex-none flex-col border-r border-border bg-card pt-2">
        <div role="tablist" className="mx-2.5 mb-2 flex gap-1 text-[11.5px]">
          {(["files", "search"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={side === k}
              onClick={() => setSide(k)}
              className={cn(
                "rounded-[5px] px-2.5",
                side === k
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(`ide.${k}`)}
            </button>
          ))}
        </div>
        {side === "files" ? (
          <FileTree
            key={targetKey(target)}
            target={target}
            active={tabs.active}
            onPick={(p) => void open(p)}
            actions={actions}
          />
        ) : (
          <SearchPanel
            key={id}
            target={target}
            onPick={(path, line) => void open(path).then(() => setGoto({ path, line }))}
          />
        )}
      </aside>
      <Dialog
        open={!!trashing}
        onOpenChange={(o) => {
          if (o || !trashing) return;
          trashing.done(false);
          setTrashing(null);
        }}
      >
        <DialogContent>
          <DialogTitle>
            {t("ide.trashTitle", { ...trashWord, name: trashing?.path.split("/").pop() })}
          </DialogTitle>
          <DialogDescription>{t("ide.trashText", trashWord)}</DialogDescription>
          <div className="flex justify-end gap-2">
            <DialogClose className="rounded-[7px] border border-input bg-muted px-3 py-1 text-[12px]">
              {t("ide.cancel")}
            </DialogClose>
            <button
              type="button"
              onClick={() => {
                if (trashing) void trash(trashing.path).then(trashing.done);
                setTrashing(null);
              }}
              className="rounded-[7px] bg-red px-3 py-1 text-[12px] font-semibold text-background"
            >
              {t("ide.trash", trashWord)}
            </button>
          </div>
        </DialogContent>
      </Dialog>
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          role="tablist"
          className="flex h-8 flex-none overflow-x-auto border-b border-border bg-card"
        >
          {tabs.list.map((x) => {
            const name = x.path.split("/").pop()!;
            return (
              <div
                key={x.path}
                title={x.path}
                className={cn(
                  "flex items-center gap-1.5 border-r border-border px-3 text-[12px]",
                  x.path === tabs.active
                    ? "bg-background text-foreground"
                    : "text-muted-foreground",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  className="font-mono"
                  aria-selected={x.path === tabs.active}
                  onClick={() => change((t) => openTab(t, x.path, ""))}
                >
                  {name}
                </button>
                {x.text !== x.base ? (
                  <span
                    role="img"
                    aria-label={t("ide.unsaved")}
                    className="h-[7px] w-[7px] rounded-full bg-primary"
                  />
                ) : (
                  <button
                    type="button"
                    aria-label={t("ide.close", { name })}
                    onClick={() => change((t) => closeTab(t, x.path))}
                    className="text-faint hover:text-foreground"
                  >
                    <XIcon width={10} height={10} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {waiting?.kind === "needs" && (
          <div className="flex flex-none items-center gap-2.5 border-b border-warn-line bg-warn-bg px-3 py-1 text-[12px] text-warn-text">
            {t("ide.waiting", { tool: waiting.tool })}
            <button
              type="button"
              onClick={() => void useApp.getState().showView(id, "chat")}
              className="rounded-[5px] border border-warn-line px-2 text-foreground"
            >
              {t("ide.toChat")}
            </button>
          </div>
        )}
        {tab?.conflict != null && (
          <div className="flex flex-none items-center gap-2.5 border-b border-warn-line bg-warn-bg px-3 py-1 text-[12px] text-warn-text">
            {t("ide.conflict", { name: tab.path.split("/").pop() })}
            <button
              type="button"
              onClick={() => change((t) => loadTheirs(t, tab.path))}
              className="rounded-[5px] border border-warn-line px-2 text-foreground"
            >
              {t("ide.loadTheirs")}
            </button>
            <button
              type="button"
              onClick={() => change((t) => keepMine(t, tab.path))}
              className="rounded-[5px] border border-warn-line px-2 text-foreground"
            >
              {t("ide.keepMine")}
            </button>
          </div>
        )}
        {tab ? (
          <CodeEditor
            scope={id}
            path={tab.path}
            text={tab.text}
            onChange={(text) => change((t) => edit(t, tab.path, text))}
            onSave={() => void save()}
            goto={goto?.path === tab.path ? goto : undefined}
          />
        ) : (
          <p className="grid flex-1 place-items-center text-[12px] text-faint">
            {t("ide.empty", { key: `${modLabel}S` })}
          </p>
        )}
        <Dock sessionId={id} termKey={termKey} />
      </div>
    </div>
  );
}

/** Where the dock's height is kept, per device. */
const DOCK_KEY = "nexum.ide.dock";

/** The bottom dock: the shell and the preview, side by side when wide, as tabs when narrow. */
function Dock({ sessionId, termKey }: { sessionId: string; termKey: string }) {
  const { t } = useTranslation();
  const [height, setHeight] = useState(() => Number(localStorage.getItem(DOCK_KEY)) || 220);
  /** Sets and remembers the height, kept between 80 px and 70% of the window. */
  const resize = (h: number) => {
    const v = Math.round(Math.min(Math.max(h, 80), window.innerHeight * 0.7));
    setHeight(v);
    localStorage.setItem(DOCK_KEY, String(v));
  };
  const drag = useRef<{ y: number; h: number } | null>(null);
  const [show, setShow] = useState<"terminal" | "preview">("terminal");
  const url = useIde((s) => s.url[sessionId] ?? "");
  const [typed, setTyped] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  // Only a localhost page may be shown (Nexum's security policy allows nothing else).
  const valid = url !== "" && localUrl(url) === url;

  const tabButton = (k: "terminal" | "preview") => (
    <button
      type="button"
      role="tab"
      aria-selected={show === k}
      onClick={() => setShow(k)}
      className={cn(
        "rounded-[5px] px-2.5",
        show === k ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {t(`ide.${k}`)}
    </button>
  );

  return (
    <div
      className="@container flex flex-none flex-col border-t border-border"
      style={{ height: Math.min(height, Math.max(80, window.innerHeight * 0.7)) }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={t("ide.resize")}
        aria-valuenow={height}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") resize(height + 20);
          if (e.key === "ArrowDown") resize(height - 20);
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { y: e.clientY, h: height };
        }}
        onPointerMove={(e) => drag.current && resize(drag.current.h + drag.current.y - e.clientY)}
        onPointerUp={() => (drag.current = null)}
        onLostPointerCapture={() => (drag.current = null)}
        className="flex h-[7px] flex-none cursor-row-resize items-center justify-center border-b border-border outline-none focus-visible:bg-muted"
      >
        <span className="h-[3px] w-9 rounded-full bg-input" />
      </div>
      <div role="tablist" className="flex gap-1 border-b border-border px-2 py-1 text-[11.5px]">
        {tabButton("terminal")}
        {tabButton("preview")}
      </div>
      <div className="flex min-h-0 flex-1">
        <div
          className={cn(
            "min-w-0 flex-1 @3xl:flex @3xl:border-r @3xl:border-border",
            show === "terminal" ? "flex" : "hidden",
          )}
        >
          <TerminalView termKey={termKey} />
        </div>
        <div
          className={cn(
            "min-w-0 flex-1 flex-col @3xl:flex @3xl:w-[45%] @3xl:flex-none",
            show === "preview" ? "flex" : "hidden",
          )}
        >
          <form
            className="flex items-center gap-1.5 border-b border-border px-2 py-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed !== null) useIde.getState().setUrl(sessionId, typed.trim(), true);
              setTyped(null);
            }}
          >
            <button
              type="button"
              aria-label={t("ide.reload")}
              onClick={() => setReloads((n) => n + 1)}
              className="text-faint hover:text-foreground"
            >
              <RefreshIcon width={12} height={12} />
            </button>
            <input
              aria-label={t("ide.url")}
              value={typed ?? url}
              placeholder={t("ide.urlExample")}
              onChange={(e) => setTyped(e.target.value)}
              onBlur={(e) => e.currentTarget.form?.requestSubmit()}
              className="flex-1 rounded-[6px] border border-input bg-card px-2 py-px text-[11.5px] outline-none"
            />
            <button
              type="button"
              aria-label={t("ide.openBrowser")}
              disabled={!valid}
              onClick={() => void api.openLink(url).catch(report)}
              className="text-faint enabled:hover:text-foreground"
            >
              <OpenIcon width={12} height={12} />
            </button>
          </form>
          {valid ? (
            <iframe
              key={reloads}
              title={t("ide.preview")}
              src={url}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
              className="min-h-0 flex-1 bg-white"
            />
          ) : (
            <p className="grid flex-1 place-items-center px-4 text-center text-[12px] text-faint">
              {url ? t("ide.onlyLocal") : t("ide.previewEmpty")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
