/**
 * "Hand off": move a chat to another account when this one runs low. The
 * menu lists the other accounts that can chat, grouped by CLI; picking one
 * has its CLI summarize this chat into a new one (see `handOff` in the store).
 * The old chat then shows where it went.
 */
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import type { Account, ClientKind, Session } from "../../lib/api";
import { chatAccounts, findSession, useApp } from "../../stores/app";
import { accountMark } from "../accounts/mark";

const CLIENT_ORDER: ClientKind[] = ["claude", "codex", "gemini", "open_code"];

/** A small round mark in the account's color. */
export function AccountDot({ account }: { account: Account }) {
  return (
    <span
      className="grid h-5 w-5 flex-none place-items-center rounded-full text-[10px] font-bold text-on-amber"
      style={{ background: account.color }}
    >
      {accountMark(account)}
    </span>
  );
}

/** The header button and its account menu. */
export function HandOffMenu({ session }: { session: Session }) {
  const { t } = useTranslation();
  const accounts = useApp((s) => s.accounts);
  const status = useApp((s) => s.status);
  const usage = useApp((s) => s.usage);
  const working = useApp((s) => s.continuing === session.id);
  const handOff = useApp((s) => s.handOff);
  // An account known to be signed out can't write the summary.
  const usable = chatAccounts(accounts).filter((a) => {
    const st = status[a.id];
    return a.id !== session.accountId && !(st && st !== "unknown" && !st.signedIn);
  });
  const groups = CLIENT_ORDER.map((c) => [c, usable.filter((a) => a.client === c)] as const).filter(
    ([, list]) => list.length > 0,
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          // Mid-turn the summary would miss the end of the reply.
          disabled={working || session.status === "running"}
          className="rounded-[7px] border border-line2 bg-panel2 px-2.5 py-0.5 text-[12px] disabled:opacity-50"
        >
          {t(working ? "chat.handOff.working" : "chat.handOff.button")}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[240px]">
        <DropdownMenuLabel>{t("chat.handOff.title")}</DropdownMenuLabel>
        {groups.length === 0 && (
          <p className="px-2 py-1.5 text-[12px] text-dim">{t("chat.handOff.none")}</p>
        )}
        {groups.map(([client, list]) => (
          <Fragment key={client}>
            <DropdownMenuLabel>{t(`clients.${client}`)}</DropdownMenuLabel>
            {list.map((a) => {
              const pct = usage[a.id]?.usage?.five_hour_pct;
              return (
                <DropdownMenuItem key={a.id} onSelect={() => void handOff(session.id, a.id)}>
                  <AccountDot account={a} />
                  {a.name}
                  {pct != null && (
                    <span
                      className={`ml-auto font-mono text-[11px] ${pct >= 90 ? "text-amber" : "text-faint"}`}
                    >
                      {t("chat.handOff.used", { pct: Math.round(pct) })}
                    </span>
                  )}
                </DropdownMenuItem>
              );
            })}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Above the old chat's composer: which account took it over, and a way there. */
export function HandedOffNote({ session }: { session: Session }) {
  const { t } = useTranslation();
  const state = useApp();
  const next = session.handedTo ? findSession(state, session.handedTo) : undefined;
  const account = state.accounts.find((a) => a.id === next?.accountId);
  if (!next || !account) return null;
  return (
    <div className="mx-[18px] mb-2 flex items-center gap-2 rounded-lg border border-line2 px-3 py-1.5 text-[12px] text-dim">
      <AccountDot account={account} />
      {t("chat.handOff.note", { account: account.name })}
      <button
        type="button"
        onClick={() => void state.open({ kind: "session", id: next.id, view: "chat" })}
        className="ml-auto text-text underline"
      >
        {t("chat.handOff.open")}
      </button>
    </div>
  );
}
