/**
 * "Installing into: <account> ▾" plus the "All <provider> accounts" checkbox,
 * which makes every run go to all of the provider's accounts.
 */
import { useTranslation } from "react-i18next";
import { ChevronIcon } from "../../components/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import type { Account } from "../../lib/api";
import { useMarket } from "../../stores/market";

/** The picker for `accounts` (the current provider's accounts only). */
export function AccountPicker({ accounts }: { accounts: Account[] }) {
  const { t } = useTranslation();
  const client = useMarket((s) => s.client);
  const chosen = useMarket((s) => s.accountByClient[s.client]);
  const all = useMarket((s) => s.allAccounts);
  const setAccount = useMarket((s) => s.setAccount);
  const setAllAccounts = useMarket((s) => s.setAllAccounts);
  const current = accounts.find((a) => a.id === chosen);
  if (!current) return null;
  return (
    <div className="ml-auto flex items-center gap-3 text-[12px] text-muted-foreground">
      <span>{t("market.installingInto")}</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t("market.pickAccount")}
            className="flex items-center gap-1.5 rounded-[7px] border border-input bg-muted px-2.5 py-1 text-foreground"
          >
            <span className="h-[7px] w-[7px] rounded-full" style={{ background: current.color }} />
            {current.name}
            <ChevronIcon className="rotate-90 text-faint" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {accounts.map((a) => (
            <DropdownMenuItem key={a.id} onSelect={() => setAccount(a.id)}>
              <span className="mr-2 h-[7px] w-[7px] rounded-full" style={{ background: a.color }} />
              {a.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {accounts.length > 1 && (
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={all}
            onChange={(e) => setAllAccounts(e.target.checked)}
            className="accent-primary"
          />
          {t("market.allAccounts", { client: t(`clients.${client}`), count: accounts.length })}
        </label>
      )}
    </div>
  );
}
