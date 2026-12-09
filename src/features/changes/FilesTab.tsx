/**
 * The right panel's Files tab: the focused session's (or project's) files as
 * a tree, with git status letters. Clicking a file adds `@path` to that
 * session's composer; ↗ opens it in the default app.
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { OpenIcon } from "../../components/icons";
import * as api from "../../lib/api";
import type { GitTarget } from "../../lib/api";
import { cn } from "../../lib/cn";
import { panelTarget, targetKey, useApp } from "../../stores/app";
import { MAX_ROWS, mention, rank } from "../chat/mentions";
import { buildTree, statusLetter, type Node } from "./tree";

/** The tab, for whatever the focused pane shows. */
export function FilesTab() {
  const target = useApp(useShallow(panelTarget));
  if (!target) return null;
  // Keyed, so folders opened and the filter belong to one target.
  return <Files key={targetKey(target)} target={target} />;
}

/** The tab for one target. */
function Files({ target }: { target: GitTarget }) {
  const { t } = useTranslation();
  const status = useApp((s) => s.git[targetKey(target)]);
  const codes = useMemo(
    () =>
      new Map(
        status && status !== "loading"
          ? status.files.map((f) => [f.path, statusLetter(f.code)])
          : [],
      ),
    [status],
  );
  // New or deleted files show up in git's status: re-read the list when it changes.
  const changed = [...codes.keys()].join("\n");
  const [files, setFiles] = useState<string[] | null | undefined>(undefined);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  // Shown when a file was clicked but no chat composer (CLI view, terminal) took it.
  const [noComposer, setNoComposer] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .gitFiles(target)
      .then((list) => live && setFiles(list))
      .catch(() => live && setFiles(null));
    return () => {
      live = false;
    };
    // `target` is fixed for this component (it's keyed by it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changed]);

  const tree = useMemo(() => buildTree(files ?? []), [files]);
  const id = "sessionId" in target ? target.sessionId : target.projectId;

  /** Opens or closes a folder. */
  const toggle = (path: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  /** One file row; `label` is its name in the tree, its path in the filter. */
  const fileRow = (path: string, label: string, depth: number) => (
    <div
      key={path}
      className="group flex items-center gap-1.5 rounded-[5px] pr-1.5 hover:bg-panel2"
      style={{ paddingLeft: 6 + depth * 12 + 14 }}
    >
      <button
        type="button"
        onClick={() => setNoComposer(!mention(id, path))}
        className="flex min-w-0 flex-1 items-center gap-1.5 py-[2px] text-left"
      >
        <span className="flex-1 truncate">{label}</span>
        {codes.get(path) && (
          <span
            className={cn(
              "w-3 text-center text-[10.5px] font-semibold",
              ["A", "U"].includes(codes.get(path)!) ? "text-green" : "text-amber",
            )}
          >
            {codes.get(path)}
          </span>
        )}
      </button>
      <button
        type="button"
        aria-label={`${t("changes.openFile")} ${path}`}
        title={t("changes.openFile")}
        onClick={() =>
          void api.openProjectFile(target, path).catch((e) => useApp.setState({ error: e }))
        }
        className="hidden text-faint group-hover:inline hover:text-text"
      >
        <OpenIcon width={12} height={12} />
      </button>
    </div>
  );

  /** A folder's rows (and, when open, its children's). */
  const rows = (nodes: Node[], depth: number): React.ReactNode[] =>
    nodes.flatMap((n) =>
      n.children
        ? [
            <button
              key={n.path}
              type="button"
              aria-expanded={open.has(n.path)}
              onClick={() => toggle(n.path)}
              className="flex w-full items-center gap-1.5 rounded-[5px] py-[2px] text-left text-dim hover:bg-panel2"
              style={{ paddingLeft: 6 + depth * 12 }}
            >
              <span aria-hidden className="w-2.5 text-[10px] text-faint">
                {open.has(n.path) ? "▾" : "▸"}
              </span>
              <span className="truncate">{n.name}</span>
            </button>,
            ...(open.has(n.path) ? rows(n.children, depth + 1) : []),
          ]
        : [fileRow(n.path, n.name, depth)],
    );

  if (files === null)
    return <p className="px-3.5 py-2 text-[12px] text-faint">{t("changes.filesNotRepo")}</p>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t("changes.filterFiles")}
        className="mx-2.5 mb-2 rounded-[7px] border border-line2 bg-bg px-2 py-1 text-[12px] outline-none placeholder:text-faint"
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 text-[12.5px]">
        {files === undefined ? (
          <p className="px-2 text-[12px] text-faint">{t("chat.mention.loading")}</p>
        ) : query.trim() ? (
          rank(files, query.trim())
            .slice(0, MAX_ROWS)
            .map((p) => fileRow(p, p, 0))
        ) : (
          rows(tree, 0)
        )}
      </div>
      {noComposer && (
        <p role="status" className="border-t border-line px-3 py-2 text-[11.5px] text-amber">
          {t("changes.noComposer")}
        </p>
      )}
      <p className="border-t border-line px-3 py-2 text-[11.5px] text-faint">
        {t("changes.fileCount", { count: files?.length ?? 0 })}
      </p>
    </div>
  );
}
