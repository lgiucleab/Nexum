/**
 * Saves a command line in a project (e.g. `bun run tauri dev`), to run later
 * from the sidebar in the project's folder.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import { useApp } from "../../stores/app";

/** Props: the project, and the dialog's open state. */
type Props = { projectId: string; open: boolean; onOpenChange: (open: boolean) => void };

/** One required input; the command is saved trimmed. */
export function AddCommandDialog({ projectId, open, onOpenChange }: Props) {
  const { t } = useTranslation();
  const addCommand = useApp((s) => s.addCommand);
  const [text, setText] = useState("");
  const command = text.trim();

  async function submit() {
    if (!command) return;
    if (await addCommand(projectId, command)) {
      setText("");
      onOpenChange(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>{t("sidebar.addCommandTitle")}</DialogTitle>
        <DialogDescription>{t("sidebar.addCommandHint")}</DialogDescription>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
            {t("sidebar.command")}
            <input
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t("sidebar.commandPlaceholder")}
              spellCheck={false}
              className="rounded-md border border-input bg-background px-2 py-1.5 font-mono text-[12.5px] text-foreground outline-none focus:border-attention"
            />
          </label>
          <button
            type="submit"
            disabled={!command}
            className="self-end rounded-[7px] bg-primary px-3 py-1 text-[12px] font-semibold text-primary-foreground disabled:opacity-40"
          >
            {t("sidebar.saveCommand")}
          </button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
