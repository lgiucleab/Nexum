/**
 * Open a project's folder in a code editor: `useEditor` (also used by the Git
 * card) and `OpenInEditorItem`, the project right-click menu entry.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ContextMenuItem } from "../../components/ui/context-menu";
import * as api from "../../lib/api";
import { useEditorPref } from "../../lib/editor";
import { useApp } from "../../stores/app";

/** An installed code editor. */
type Editor = { id: string; name: string };

/**
 * The installed editors, the one "Open in" uses (the saved choice if still
 * installed, else the first found, else null) and `open` for a project.
 * Failures go to the app's error bar.
 */
export function useEditor(): {
  editors: Editor[];
  current: Editor | null;
  open: (projectId: string) => Promise<void>;
} {
  const [editors, setEditors] = useState<Editor[]>([]);
  const pref = useEditorPref();
  useEffect(() => {
    let live = true;
    // No list means no editor: the menu then shows its disabled item.
    api
      .listEditors()
      .then((list) => live && setEditors(list))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const current = editors.find((e) => e.id === pref) ?? editors[0] ?? null;
  const open = async (projectId: string) => {
    if (!current) return;
    await api
      .openInEditor(projectId, current.id)
      .catch((e: api.ApiError) => useApp.setState({ error: e }));
  };
  return { editors, current, open };
}

/** The menu item: "Open in <editor>", or a disabled note when none is installed. */
export function OpenInEditorItem({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const { current, open } = useEditor();
  return (
    <ContextMenuItem disabled={!current} onSelect={() => void open(projectId)}>
      {current ? t("sidebar.openIn", { name: current.name }) : t("sidebar.noEditor")}
    </ContextMenuItem>
  );
}
