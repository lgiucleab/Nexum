/**
 * "Hand off": a chat moved to another account (picked under the model menu's
 * "More models", see `ModelMenu`) has its CLI summarize it into a new chat.
 * The old chat then shows where it went.
 */
import { useTranslation } from "react-i18next";
import type { Account, Session } from "../../lib/api";
import { findSession, useAppQuiet } from "../../stores/app";
import { accountMark } from "../accounts/mark";

/** A small round mark in the account's color. */
export function AccountDot({ account }: { account: Account }) {
  return (
    <span
      className="grid h-5 w-5 flex-none place-items-center rounded-full text-[10px] font-bold text-primary-foreground"
      style={{ background: account.color }}
    >
      {accountMark(account)}
    </span>
  );
}

/** Above the old chat's composer: which account took it over, and a way there. */
export function HandedOffNote({ session }: { session: Session }) {
  const { t } = useTranslation();
  const state = useAppQuiet([]);
  const next = session.handedTo ? findSession(state, session.handedTo) : undefined;
  const account = state.accounts.find((a) => a.id === next?.accountId);
  if (!next || !account) return null;
  return (
    <div className="mx-[18px] mb-2 flex items-center gap-2 rounded-lg border border-input px-3 py-1.5 text-[12px] text-muted-foreground">
      <AccountDot account={account} />
      {t("chat.handOff.note", { account: account.name })}
      <button
        type="button"
        onClick={() => void state.open({ kind: "session", id: next.id, view: "chat" })}
        className="ml-auto text-foreground underline"
      >
        {t("chat.handOff.open")}
      </button>
    </div>
  );
}
