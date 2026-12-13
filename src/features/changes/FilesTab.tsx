/**
 * The right panel's Files tab: the focused session's (or project's) files as
 * a tree, with git status letters. Clicking a file previews it in the panel;
 * its @ button adds `@path` to that session's composer; the open button opens
 * it in the default app.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import type { GitTarget } from "../../lib/api";
import { panelTarget, targetKey, useApp } from "../../stores/app";
import { mention } from "../chat/mentions";
import { FileTree } from "./FileTree";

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
  // Shown when a file was clicked but no chat composer (CLI view, terminal) took it.
  const [noComposer, setNoComposer] = useState(false);
  const id = "sessionId" in target ? target.sessionId : target.projectId;
  const openPreview = useApp((s) => s.openPreview);
  return (
    <FileTree
      target={target}
      onPick={(path) => openPreview(target, path)}
      onMention={(path) => setNoComposer(!mention(id, path))}
      note={
        noComposer && (
          <p role="status" className="border-t border-border px-3 py-2 text-[11.5px] text-caution">
            {t("changes.noComposer")}
          </p>
        )
      }
    />
  );
}
