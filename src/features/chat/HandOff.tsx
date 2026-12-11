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
import { Tip } from "../../components/ui/tooltip";
import type { Account, ClientKind, Session } from "../../lib/api";
import { claudeAccounts, findSession, useApp } from "../../stores/app";
import { accountMark } from "../accounts/mark";

const CLIENT_ORDER: ClientKind[] = ["claude", "codex", "gemini", "open_code"];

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

/** The header button and its account menu. */
export function HandOffMenu({ session }: { session: Session }) {
  const { t } = useTranslation();
  const accounts = useApp((s) => s.accounts);
  const status = useApp((s) => s.status);
  const usage = useApp((s) => s.usage);
  const working = useApp((s) => s.continuing === session.id);
  const handOff = useApp((s) => s.handOff);
  // An account known to be signed out can't write the summary.
  const usable = claudeAccounts(accounts).filter((a) => {
    const st = status[a.id];
    return a.id !== session.accountId && !(st && st !== "unknown" && !st.signedIn);
  });
  const groups = CLIENT_ORDER.map((c) => [c, usable.filter((a) => a.client === c)] as const).filter(
    ([, list]) => list.length > 0,
  );

  const button = "rounded-[7px] border border-input bg-muted px-2.5 py-0.5 text-[12px]";
  // Nobody to hand to: greyed out, and the tooltip says why (aria-disabled keeps it hoverable).
  if (groups.length === 0 && !working)
    return (
      <Tip label={t("chat.handOff.none")}>
        <button
          type="button"
          aria-disabled="true"
          className={`${button} cursor-default opacity-50`}
        >
          {t("chat.handOff.button")}
        </button>
      </Tip>
    );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          // Mid-turn the summary would miss the end of the reply.
          disabled={working || session.status === "running"}
          className={`${button} disabled:opacity-50`}
        >
          {t(working ? "chat.handOff.working" : "chat.handOff.button")}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[240px]">
        <DropdownMenuLabel>{t("chat.handOff.title")}</DropdownMenuLabel>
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
                      className={`ml-auto font-mono text-[11px] ${pct >= 90 ? "text-primary" : "text-faint"}`}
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
