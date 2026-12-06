/**
 * Add or edit a Claude account: name, color, and (when adding, and no
 * account uses it yet) whether to use the CLI's existing default login.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import type { Account } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useApp } from "../../stores/app";

/** The colors an account can take (plan 1b, Global Constraints). */
export const ACCOUNT_COLORS = ["#d97757", "#a78bfa", "#6b8afd", "#4ade80", "#f472b6", "#facc15"];

/** Props: `editing` is the account to edit, or null to add one; `onAdded` runs after adding. */
type Props = {
  open: boolean;
  editing: Account | null;
  onOpenChange: (open: boolean) => void;
  onAdded: (account: Account) => void;
};

/** The add/edit account dialog. */
export function AccountDialog({ open, editing, onOpenChange, onAdded }: Props) {
  const { t } = useTranslation();
  const accounts = useApp((s) => s.accounts);
  const addAccount = useApp((s) => s.addAccount);
  const updateAccount = useApp((s) => s.updateAccount);
  const defaultFree = !accounts.some((a) => a.client === "claude" && a.configDir === null);
  const unused =
    ACCOUNT_COLORS.find((c) => !accounts.some((a) => a.color === c)) ?? ACCOUNT_COLORS[0];
  const [name, setName] = useState(editing?.name ?? "");
  const [color, setColor] = useState(editing?.color ?? unused);
  const [useDefault, setUseDefault] = useState(defaultFree);

  /** Saves and closes; adding hands the new account to `onAdded`. */
  async function submit() {
    if (!name.trim()) return;
    if (editing) {
      await updateAccount(editing.id, name.trim(), color);
      onOpenChange(false);
      return;
    }
    const account = await addAccount(name.trim(), color, useDefault && defaultFree);
    onOpenChange(false);
    if (account) onAdded(account);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>{t(editing ? "accounts.editTitle" : "accounts.add")}</DialogTitle>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label className="flex flex-col gap-1 text-[12px] text-dim">
            {t("accounts.name")}
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("accounts.namePlaceholder")}
              className="rounded-md border border-line2 bg-bg px-2 py-1.5 text-[13px] text-text outline-none focus:border-amber"
            />
          </label>
          <div className="flex flex-col gap-1 text-[12px] text-dim">
            {t("accounts.color")}
            <div className="flex gap-2" role="radiogroup" aria-label={t("accounts.color")}>
              {ACCOUNT_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={c === color}
                  aria-label={c}
                  onClick={() => setColor(c)}
                  className={cn(
                    "h-6 w-6 rounded-full",
                    c === color && "ring-2 ring-text ring-offset-2 ring-offset-panel",
                  )}
                  style={{ background: c }}
                />
              ))}
            </div>
          </div>
          {!editing && defaultFree && (
            <label className="flex items-start gap-2 text-[12px]">
              <input
                type="checkbox"
                checked={useDefault}
                onChange={(e) => setUseDefault(e.target.checked)}
                className="mt-0.5 accent-amber"
              />
              <span>
                {t("accounts.useDefault")}
                <DialogDescription className="mt-0.5 mb-0">
                  {t("accounts.useDefaultHint")}
                </DialogDescription>
              </span>
            </label>
          )}
          <button
            type="submit"
            disabled={!name.trim()}
            className="self-end rounded-[7px] bg-amber px-3 py-1 text-[12px] font-semibold text-on-amber disabled:opacity-40"
          >
            {t(editing ? "accounts.save" : "accounts.create")}
          </button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
