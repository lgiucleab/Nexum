/**
 * A project folder's files as a tree with git status letters and a filter,
 * shown in the Files tab. Clicking a file calls `onPick`; the @ button calls
 * `onMention`; the open button opens it in the default app.
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AtSignIcon } from "lucide-react";
import { ChevronIcon, OpenIcon } from "../../components/icons";
import * as api from "../../lib/api";
import type { GitTarget } from "../../lib/api";
import { cn } from "../../lib/cn";
import { targetKey, useApp } from "../../stores/app";
import { MAX_ROWS, rank } from "../chat/mentions";
import { buildTree, statusLetter, type Node } from "./tree";

/** Props: the folder's target, what a file click and its @ button do, the file shown now, and a note above the count. */
type Props = {
  target: GitTarget;
  onPick: (path: string) => void;
  onMention?: (path: string) => void;
  active?: string | null;
  note?: React.ReactNode;
};

/** The tree for one target (key it by the target: it reads the list once per change set). */
export function FileTree({ target, onPick, onMention, active, note }: Props) {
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
      className={cn(
        "group flex items-center gap-1.5 rounded-[5px] pr-1.5 hover:bg-default",
        path === active && "bg-default",
      )}
      style={{ paddingLeft: 6 + depth * 12 + 14 }}
    >
      <button
        type="button"
        onClick={() => onPick(path)}
        className="flex min-w-0 flex-1 items-center gap-1.5 py-[2px] text-left"
      >
        <span className="flex-1 truncate font-mono">{label}</span>
        {codes.get(path) && (
          <span
            className={cn(
              "w-3 text-center text-[11.5px] font-semibold",
              ["A", "U"].includes(codes.get(path)!) ? "text-green" : "text-primary",
            )}
          >
            {codes.get(path)}
          </span>
        )}
      </button>
      {onMention && (
        <button
          type="button"
          aria-label={`${t("changes.mention")} ${path}`}
          title={t("changes.mention")}
          onClick={() => onMention(path)}
          className="text-faint opacity-0 group-hover:opacity-100 hover:text-foreground focus:opacity-100"
        >
          <AtSignIcon aria-hidden size={12} />
        </button>
      )}
      <button
        type="button"
        aria-label={`${t("changes.openFile")} ${path}`}
        title={t("changes.openFile")}
        onClick={() =>
          void api.openProjectFile(target, path).catch((e) => useApp.setState({ error: e }))
        }
        className="text-faint opacity-0 group-hover:opacity-100 hover:text-foreground focus:opacity-100"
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
            <div
              key={n.path}
              className="group flex items-center rounded-[5px] pr-1.5 hover:bg-default"
            >
              <button
                type="button"
                aria-expanded={open.has(n.path)}
                onClick={() => toggle(n.path)}
                className="flex min-w-0 flex-1 items-center gap-1.5 py-[2px] text-left text-muted"
                style={{ paddingLeft: 6 + depth * 12 }}
              >
                <ChevronIcon
                  width={10}
                  height={10}
                  className={cn("flex-none text-faint", open.has(n.path) && "rotate-90")}
                />
                <span className="truncate font-mono">{n.name}</span>
              </button>
            </div>,
            ...(open.has(n.path) ? rows(n.children, depth + 1) : []),
          ]
        : [fileRow(n.path, n.name, depth)],
    );

  if (files === null)
    return <p className="px-3.5 py-2 text-[13px] text-faint">{t("changes.filesNotRepo")}</p>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mx-2.5 mb-2 flex items-center gap-1.5">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("changes.filterFiles")}
          aria-label={t("changes.filterFiles")}
          className="min-w-0 flex-1 rounded-[7px] border border-input bg-background px-2 py-1 text-[13px] outline-none placeholder:text-faint focus:border-focus"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 text-[13.5px]">
        {files === undefined ? (
          <p className="px-2 text-[13px] text-faint">{t("chat.mention.loading")}</p>
        ) : query.trim() ? (
          rank(files, query.trim())
            .slice(0, MAX_ROWS)
            .map((p) => fileRow(p, p, 0))
        ) : (
          rows(tree, 0)
        )}
      </div>
      {note}
      <p className="border-t border-border px-3 py-2 text-[12.5px] text-faint">
        {t("changes.fileCount", { count: files?.length ?? 0 })}
      </p>
    </div>
  );
}
