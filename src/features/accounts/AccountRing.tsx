/**
 * An account in the rail: a ring filled to its five-hour usage in the
 * account's color, its CLI's logo in the middle, a sign-in status dot, and a
 * small round chip with its icon (or initial).
 */
import type { ComponentProps } from "react";
import { ClientBadge } from "../../components/ClientBadge";
import type { Account, AccountStatus } from "../../lib/api";
import { cn } from "../../lib/cn";
import { accountMark } from "./mark";

/** Props: the account, its status and usage; other props go to the button (menus, tooltips). */
type Props = {
  account: Account;
  status: AccountStatus | "unknown" | undefined;
  fiveHourPct: number | null;
} & ComponentProps<"button">;

/** The ring button. */
export function AccountRing({ account, status, fiveHourPct, className, ...rest }: Props) {
  const pct = Math.max(0, Math.min(100, fiveHourPct ?? 0));
  const dot =
    status === undefined || status === "unknown"
      ? "bg-faint"
      : status.signedIn
        ? "bg-green"
        : "bg-caution";
  return (
    <button
      type="button"
      className={cn(
        "relative grid h-9 w-9 place-items-center rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        className,
      )}
      style={{ background: `conic-gradient(${account.color} ${pct}%, var(--color-input) 0)` }}
      {...rest}
    >
      <span className="grid h-7 w-7 place-items-center rounded-full bg-default">
        <ClientBadge client={account.client} size={18} />
      </span>
      <span
        className="absolute -top-0.5 -left-0.5 grid h-4 w-4 place-items-center rounded-full bg-background text-[10px] leading-none font-bold"
        data-testid="account-mark"
      >
        {accountMark(account)}
      </span>
      <span
        data-testid="status-dot"
        className={cn(
          "absolute right-0 bottom-0 h-[9px] w-[9px] rounded-full border-2 border-background",
          dot,
        )}
      />
    </button>
  );
}
