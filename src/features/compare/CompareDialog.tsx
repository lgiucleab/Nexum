/**
 * Starts a compare: two accounts and one prompt. Start opens two new chats
 * side by side and sends the prompt to both (see `startCompare`).
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import { Tip } from "../../components/ui/tooltip";
import { cn } from "../../lib/cn";
import { claudeAccounts, useApp } from "../../stores/app";

/** Chat accounts that aren't known to be signed out. */
function useUsable() {
  const accounts = useApp((s) => s.accounts);
  const status = useApp((s) => s.status);
  return claudeAccounts(accounts).filter((a) => {
    const st = status[a.id];
    return !(st && st !== "unknown" && !st.signedIn);
  });
}

/** The header's Compare button; greyed out, with the reason, until two accounts can answer. */
export function CompareButton({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  const ready = useUsable().length >= 2;
  const button = (
    <button
      type="button"
      // aria-disabled, not disabled: the tooltip still shows on hover.
      aria-disabled={!ready || undefined}
      onClick={() => ready && onOpen()}
      className={cn(
        "rounded-[7px] border border-input bg-muted px-2.5 py-0.5 text-[13px]",
        !ready && "cursor-default opacity-50",
      )}
    >
      {t("compare.button")}
    </button>
  );
  return ready ? button : <Tip label={t("compare.needTwo")}>{button}</Tip>;
}

/** Props: the project and the account chat A starts on; `onClose` hides the dialog. */
type Props = { projectId: string; accountId: string | undefined; onClose: () => void };

/** The compare dialog. */
export function CompareDialog({ projectId, accountId, onClose }: Props) {
  const { t } = useTranslation();
  const startCompare = useApp((s) => s.startCompare);
  // An account known to be signed out can't answer.
  const usable = useUsable();
  const first = usable.find((x) => x.id === accountId)?.id ?? usable[0]?.id ?? "";
  const [a, setA] = useState(first);
  const [b, setB] = useState(usable.find((x) => x.id !== first)?.id ?? "");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // With one usable account there is no second one to pick.
  const same = !b || a === b;

  /** Starts both chats; the dialog closes once they are open. */
  async function start() {
    if (!a || !b || same || !text.trim()) return;
    setBusy(true);
    const ok = await startCompare(projectId, [a, b], text.trim());
    setBusy(false);
    if (ok) onClose();
  }

  const picker = (label: string, value: string, set: (v: string) => void) => (
    <label className="flex flex-1 flex-col gap-1 text-[13px] text-muted-foreground">
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => set(e.target.value)}
        className="rounded-md border border-input bg-muted px-2 py-1.5 text-[14px] text-foreground"
      >
        {usable.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogTitle>{t("compare.title")}</DialogTitle>
        <DialogDescription>{t("compare.body")}</DialogDescription>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <div className="flex gap-3">
            {picker(t("compare.a"), a, setA)}
            {picker(t("compare.b"), b, setB)}
          </div>
          {same && <p className="text-[13px] text-caution">{t("compare.same")}</p>}
          <label className="flex flex-col gap-1 text-[13px] text-muted-foreground">
            {t("compare.prompt")}
            <textarea
              autoFocus
              rows={4}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t("compare.placeholder")}
              className="resize-none rounded-md border border-input bg-background px-2 py-1.5 text-[14px] text-foreground outline-none focus:border-attention"
            />
          </label>
          <button
            type="submit"
            disabled={busy || same || !a || !b || !text.trim()}
            className="self-end rounded-[7px] bg-primary px-3 py-1 text-[13px] font-semibold text-primary-foreground disabled:opacity-40"
          >
            {t(busy ? "compare.starting" : "compare.start")}
          </button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
