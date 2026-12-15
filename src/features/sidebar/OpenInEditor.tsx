/**
 * Open a project's folder in a code editor: `useEditor` (also used by the Git
 * card) and `OpenInEditorItem`, the entry the project and chat right-click
 * menus share (a chat opens its worktree, or the project folder).
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ContextMenuItem } from "../../components/ui/context-menu";
import * as api from "../../lib/api";
import { useEditorPref } from "../../lib/editor";
import { useApp } from "../../stores/app";

/** An installed code editor. */
type Editor = { id: string; name: string };

/** The last list read; null until the first read finishes. Shared by every user of the hook. */
let cache: Editor[] | null = null;

/** Reads the list again (the backend re-detects) and caches it; a failed read counts as none. */
export function loadEditors(): Promise<Editor[]> {
  return api
    .listEditors()
    .catch(() => [] as Editor[])
    .then((list) => (cache = list));
}

/** Forgets the cached list (tests). */
export function forgetEditors() {
  cache = null;
}

/**
 * The installed editors, the one "Open in" uses (the saved choice if still
 * installed, else the first found, else null) and `open` for a project or a
 * session (its worktree), on one of its files when given a relative path.
 * `loaded` is false until the first read finishes, so callers never show
 * "none found" for a list that has not arrived. Failures go to the error bar.
 */
export function useEditor(): {
  editors: Editor[];
  current: Editor | null;
  loaded: boolean;
  open: (target: api.GitTarget, path?: string) => Promise<void>;
} {
  const [list, setList] = useState(cache);
  const pref = useEditorPref();
  useEffect(() => {
    let live = true;
    void loadEditors().then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, []);
  const editors = list ?? [];
  const current = editors.find((e) => e.id === pref) ?? editors[0] ?? null;
  const open = async (target: api.GitTarget, path?: string) => {
    if (!current) return;
    await api
      .openInEditor(target, current.id, path)
      .catch((e: api.ApiError) => useApp.setState({ error: e }));
  };
  return { editors, current, loaded: list !== null, open };
}

/** The menu item: "Open in <editor>", or a disabled note when none is installed. */
export function OpenInEditorItem({ target }: { target: api.GitTarget }) {
  const { t } = useTranslation();
  const { current, loaded, open } = useEditor();
  if (!loaded) return null;
  return (
    <ContextMenuItem disabled={!current} onSelect={() => void open(target)}>
      {current ? t("sidebar.openIn", { name: current.name }) : t("sidebar.noEditor")}
    </ContextMenuItem>
  );
}
