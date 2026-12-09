/**
 * A session's IDE view: its folder's files (left), an editor with tabs
 * (centre), and a dock with a shell in that folder and a preview of a
 * localhost address (bottom). The agent keeps working while it is open; its
 * changes reload clean tabs and ask about tabs with unsaved edits.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshIcon, OpenIcon, XIcon } from "../../components/icons";
import * as api from "../../lib/api";
import type { ApiError, Session } from "../../lib/api";
import { cn } from "../../lib/cn";
import { targetKey, useApp } from "../../stores/app";
import { FileTree } from "../changes/FileTree";
import { TerminalView } from "../terminals/TerminalView";
import { terminals } from "../terminals/registry";
import { CodeEditor } from "./CodeEditor";
import { NO_TABS, useIde } from "./store";
import { closeTab, edit, keepMine, loadTheirs, openTab, saved, sync, type Tabs } from "./tabs";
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

  // The shell, and the dev server address it prints. Watch first, so no output is missed.
  useEffect(() => {
    const stop = terminals.watch(termKey, (text) => {
      const url = localUrl(text);
      if (url) useIde.getState().setUrl(id, url);
    });
    void terminals.start(termKey, (c, r, ch) => api.ptyOpenSessionShell(id, c, r, ch));
    return stop;
  }, [id, termKey]);

  // Git status is re-read after each turn and every few seconds: check open files then.
  useEffect(() => {
    const open = useIde.getState().tabs[id]?.list ?? [];
    if (!open.length) return;
    let live = true;
    void Promise.all(
      open.map((x) =>
        api.readProjectFile({ sessionId: id }, x.path).then(
          (text) => [x.path, text] as const,
          () => null,
        ),
      ),
    ).then((read) => {
      if (live) change((t) => sync(t, Object.fromEntries(read.filter((r) => r !== null))));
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
      <aside className="flex w-[220px] flex-none flex-col border-r border-line bg-panel pt-2">
        <FileTree
          key={targetKey(target)}
          target={target}
          active={tabs.active}
          onPick={(p) => void open(p)}
        />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          role="tablist"
          className="flex h-8 flex-none overflow-x-auto border-b border-line bg-panel"
        >
          {tabs.list.map((x) => {
            const name = x.path.split("/").pop()!;
            return (
              <div
                key={x.path}
                title={x.path}
                className={cn(
                  "flex items-center gap-1.5 border-r border-line px-3 text-[12px]",
                  x.path === tabs.active ? "bg-bg text-text" : "text-dim",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={x.path === tabs.active}
                  onClick={() => change((t) => openTab(t, x.path, ""))}
                >
                  {name}
                </button>
                {x.text !== x.base ? (
                  <span
                    role="img"
                    aria-label={t("ide.unsaved")}
                    className="h-[7px] w-[7px] rounded-full bg-amber"
                  />
                ) : (
                  <button
                    type="button"
                    aria-label={t("ide.close", { name })}
                    onClick={() => change((t) => closeTab(t, x.path))}
                    className="text-faint hover:text-text"
                  >
                    <XIcon width={10} height={10} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {tab?.conflict != null && (
          <div className="flex flex-none items-center gap-2.5 border-b border-[#5a4016] bg-[#2a1f0c] px-3 py-1 text-[12px] text-[#f5d39b]">
            {t("ide.conflict", { name: tab.path.split("/").pop() })}
            <button
              type="button"
              onClick={() => change((t) => loadTheirs(t, tab.path))}
              className="rounded-[5px] border border-[#5a4016] px-2 text-text"
            >
              {t("ide.loadTheirs")}
            </button>
            <button
              type="button"
              onClick={() => change((t) => keepMine(t, tab.path))}
              className="rounded-[5px] border border-[#5a4016] px-2 text-text"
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
          />
        ) : (
          <p className="grid flex-1 place-items-center text-[12px] text-faint">{t("ide.empty")}</p>
        )}
        <Dock sessionId={id} termKey={termKey} />
      </div>
    </div>
  );
}

/** The bottom dock: the shell and the preview, side by side when wide, as tabs when narrow. */
function Dock({ sessionId, termKey }: { sessionId: string; termKey: string }) {
  const { t } = useTranslation();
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
        show === k ? "bg-panel2 text-text" : "text-dim hover:text-text",
      )}
    >
      {t(`ide.${k}`)}
    </button>
  );

  return (
    <div className="@container flex h-[220px] flex-none flex-col border-t border-line">
      <div role="tablist" className="flex gap-1 border-b border-line px-2 py-1 text-[11.5px]">
        {tabButton("terminal")}
        {tabButton("preview")}
      </div>
      <div className="flex min-h-0 flex-1">
        <div
          className={cn(
            "min-w-0 flex-1 @3xl:flex @3xl:border-r @3xl:border-line",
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
            className="flex items-center gap-1.5 border-b border-line px-2 py-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed !== null) useIde.getState().setUrl(sessionId, typed.trim());
              setTyped(null);
            }}
          >
            <button
              type="button"
              aria-label={t("ide.reload")}
              onClick={() => setReloads((n) => n + 1)}
              className="text-faint hover:text-text"
            >
              <RefreshIcon width={12} height={12} />
            </button>
            <input
              aria-label={t("ide.url")}
              value={typed ?? url}
              placeholder={t("ide.urlExample")}
              onChange={(e) => setTyped(e.target.value)}
              onBlur={(e) => e.currentTarget.form?.requestSubmit()}
              className="flex-1 rounded-[6px] border border-line2 bg-panel px-2 py-px text-[11.5px] outline-none"
            />
            <button
              type="button"
              aria-label={t("ide.openBrowser")}
              disabled={!valid}
              onClick={() => void api.openLink(url).catch(report)}
              className="text-faint enabled:hover:text-text"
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
