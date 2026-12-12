/**
 * A project folder's files as a tree with git status letters and a filter:
 * the Files tab and the IDE view both show it. Clicking a file calls
 * `onPick`; the open button opens it in the default app. Given `actions`
 * (the IDE view), a ＋ menu and a right-click menu create, rename and trash
 * files and folders, with the name typed in the tree.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronIcon, DotsIcon, OpenIcon, PlusIcon } from "../../components/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import * as api from "../../lib/api";
import type { GitTarget } from "../../lib/api";
import { cn } from "../../lib/cn";
import { isWindows } from "../../lib/platform";
import { targetKey, useApp } from "../../stores/app";
import { MAX_ROWS, rank } from "../chat/mentions";
import { buildTree, statusLetter, type Node } from "./tree";

/** What the tree's menus do; each resolves to whether it worked. */
export type TreeActions = {
  create: (path: string, folder: boolean) => Promise<boolean>;
  rename: (from: string, to: string) => Promise<boolean>;
  /** Asks, then trashes (the caller shows the question); false if cancelled or failed. */
  trash: (path: string, folder: boolean) => Promise<boolean>;
};

/** Props: the folder's target, what a file click does, the file shown now, a note above the count, and the menus' actions. */
type Props = {
  target: GitTarget;
  onPick: (path: string) => void;
  active?: string | null;
  note?: React.ReactNode;
  actions?: TreeActions;
};

/** A name being typed: a new file or folder in `dir`, or a new name for `path`. */
type Editing = { kind: "file" | "folder"; dir: string } | { kind: "rename"; path: string };

/** The folder holding `path` ("" for the top level). */
const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
/** `name` in folder `dir`. */
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** The tree for one target (key it by the target: it reads the list once per change set). */
export function FileTree({ target, onPick, active, note, actions }: Props) {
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
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; path: string; folder: boolean } | null>(
    null,
  );
  // Folders made here stay visible while empty (git only lists files).
  const [dirs, setDirs] = useState<string[]>([]);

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

  const tree = useMemo(() => buildTree(files ?? [], dirs), [files, dirs]);

  /** Starts typing a new file's or folder's name in `dir`, opening it. */
  const startNew = (kind: "file" | "folder", dir: string) => {
    setQuery("");
    if (dir) setOpen((o) => new Set(o).add(dir));
    setEditing({ kind, dir });
  };

  /** Finishes the name box: creates or renames, or cancels on null. */
  async function finish(name: string | null) {
    const was = editing;
    setEditing(null);
    if (!was || !actions || !name) return;
    if (was.kind === "rename") {
      const to = join(parentOf(was.path), name);
      if (to !== was.path && (await actions.rename(was.path, to)))
        setDirs((d) =>
          d.map((x) =>
            x === was.path || x.startsWith(`${was.path}/`) ? to + x.slice(was.path.length) : x,
          ),
        );
      return;
    }
    const path = join(was.dir, name);
    if ((await actions.create(path, was.kind === "folder")) && was.kind === "folder")
      setDirs((d) => [...d, path]);
  }

  /** Trashes after the caller's question; folders made here go from the tree too. */
  async function trash(path: string, folder: boolean) {
    if (actions && (await actions.trash(path, folder)))
      setDirs((d) => d.filter((x) => x !== path && !x.startsWith(`${path}/`)));
  }

  /** The name box, `depth` levels in. */
  const nameBox = (key: string, depth: number, initial = "") => (
    <NameBox
      key={key}
      depth={depth}
      initial={initial}
      label={t("files.name")}
      onDone={(n) => void finish(n)}
    />
  );

  /** Opens the actions menu for a row at the pointer (or under its ⋯ button). */
  const openMenu = (e: React.MouseEvent, path: string, folder: boolean) => {
    if (!actions) return;
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    setMenu({ x: e.clientX || box.left, y: e.clientY || box.bottom, path, folder });
  };

  /** The ⋯ button that opens a row's menu without a right-click. */
  const moreButton = (path: string, folder: boolean) =>
    actions && (
      <button
        type="button"
        aria-label={t("files.more", { name: path.split("/").pop() })}
        onClick={(e) => openMenu(e, path, folder)}
        className="text-faint opacity-0 group-hover:opacity-100 hover:text-foreground focus:opacity-100"
      >
        <DotsIcon width={12} height={12} />
      </button>
    );

  /** Opens or closes a folder. */
  const toggle = (path: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  /** One file row; `label` is its name in the tree, its path in the filter. */
  const fileRow = (path: string, label: string, depth: number) =>
    editing?.kind === "rename" && editing.path === path ? (
      nameBox(path, depth, path.split("/").pop())
    ) : (
      <div
        key={path}
        onContextMenu={(e) => openMenu(e, path, false)}
        className={cn(
          "group flex items-center gap-1.5 rounded-[5px] pr-1.5 hover:bg-muted",
          path === active && "bg-muted",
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
                "w-3 text-center text-[10.5px] font-semibold",
                ["A", "U"].includes(codes.get(path)!) ? "text-green" : "text-primary",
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
          className="text-faint opacity-0 group-hover:opacity-100 hover:text-foreground focus:opacity-100"
        >
          <OpenIcon width={12} height={12} />
        </button>
        {moreButton(path, false)}
      </div>
    );

  /** A folder's rows (and, when open, its children's). */
  const rows = (nodes: Node[], depth: number): React.ReactNode[] =>
    nodes.flatMap((n) =>
      n.children
        ? [
            editing?.kind === "rename" && editing.path === n.path ? (
              nameBox(n.path, depth, n.name)
            ) : (
              <div
                key={n.path}
                onContextMenu={(e) => openMenu(e, n.path, true)}
                className="group flex items-center rounded-[5px] pr-1.5 hover:bg-muted"
              >
                <button
                  type="button"
                  aria-expanded={open.has(n.path)}
                  onClick={() => toggle(n.path)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 py-[2px] text-left text-muted-foreground"
                  style={{ paddingLeft: 6 + depth * 12 }}
                >
                  <ChevronIcon
                    width={10}
                    height={10}
                    className={cn("flex-none text-faint", open.has(n.path) && "rotate-90")}
                  />
                  <span className="truncate font-mono">{n.name}</span>
                </button>
                {moreButton(n.path, true)}
              </div>
            ),
            ...(open.has(n.path)
              ? [
                  ...(editing && editing.kind !== "rename" && editing.dir === n.path
                    ? [nameBox("new", depth + 1)]
                    : []),
                  ...rows(n.children, depth + 1),
                ]
              : []),
          ]
        : [fileRow(n.path, n.name, depth)],
    );

  if (files === null)
    return <p className="px-3.5 py-2 text-[12px] text-faint">{t("changes.filesNotRepo")}</p>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mx-2.5 mb-2 flex items-center gap-1.5">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("changes.filterFiles")}
          className="min-w-0 flex-1 rounded-[7px] border border-input bg-background px-2 py-1 text-[12px] outline-none placeholder:text-faint"
        />
        {actions && (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={t("files.new")}
              className="rounded-[6px] p-1 text-faint hover:bg-muted hover:text-foreground"
            >
              <PlusIcon width={13} height={13} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
              <DropdownMenuItem onSelect={() => startNew("file", "")}>
                {t("files.newFile")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => startNew("folder", "")}>
                {t("files.newFolder")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 text-[12.5px]">
        {files === undefined ? (
          <p className="px-2 text-[12px] text-faint">{t("chat.mention.loading")}</p>
        ) : query.trim() ? (
          rank(files, query.trim())
            .slice(0, MAX_ROWS)
            .map((p) => fileRow(p, p, 0))
        ) : (
          <>
            {editing && editing.kind !== "rename" && editing.dir === "" && nameBox("new", 0)}
            {rows(tree, 0)}
          </>
        )}
      </div>
      {menu && actions && (
        <DropdownMenu open onOpenChange={(o) => !o && setMenu(null)}>
          <DropdownMenuTrigger asChild>
            <span aria-hidden className="fixed h-0 w-0" style={{ left: menu.x, top: menu.y }} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" onCloseAutoFocus={(e) => e.preventDefault()}>
            <DropdownMenuItem
              onSelect={() => startNew("file", menu.folder ? menu.path : parentOf(menu.path))}
            >
              {t("files.newFile")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => startNew("folder", menu.folder ? menu.path : parentOf(menu.path))}
            >
              {t("files.newFolder")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setEditing({ kind: "rename", path: menu.path })}>
              {t("files.rename")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(menu.path)}>
              {t("files.copyPath")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => void trash(menu.path, menu.folder)}
              className="text-red"
            >
              {t("files.trash", { context: isWindows ? "win" : undefined })}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {note}
      <p className="border-t border-border px-3 py-2 text-[11.5px] text-faint">
        {t("changes.fileCount", { count: files?.length ?? 0 })}
      </p>
    </div>
  );
}

/** Props: how deep the box sits, the name to start from, its label, and what happens on Enter (the name) or Esc / leaving it (null). */
type NameBoxProps = {
  depth: number;
  initial: string;
  label: string;
  onDone: (name: string | null) => void;
};

/** The box a new or changed name is typed in, in place of a tree row. */
function NameBox({ depth, initial, label, onDone }: NameBoxProps) {
  const [value, setValue] = useState(initial);
  // Enter and then blur would finish twice: only the first counts.
  const done = useRef(false);
  const box = useRef<HTMLInputElement>(null);
  // Focus after the menu that opened this box has closed: while it is open,
  // its focus trap takes focus back from an autoFocus.
  useEffect(() => {
    const timer = setTimeout(() => box.current?.focus());
    return () => clearTimeout(timer);
  }, []);
  const end = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <div className="py-[1px] pr-1.5" style={{ paddingLeft: 6 + depth * 12 + 14 }}>
      <input
        ref={box}
        aria-label={label}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) =>
          e.currentTarget.setSelectionRange(
            0,
            value.lastIndexOf(".") > 0 ? value.lastIndexOf(".") : value.length,
          )
        }
        onKeyDown={(e) => {
          if (e.key === "Enter") end(value.trim() || null);
          if (e.key === "Escape") end(null);
        }}
        onBlur={() => end(null)}
        className="w-full rounded-[4px] border border-attention bg-background px-1.5 text-[12.5px] outline-none"
      />
    </div>
  );
}
