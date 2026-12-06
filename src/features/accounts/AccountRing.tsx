/**
 * An account in the rail: a ring filled to its five-hour usage in the
 * account's color, its initial in the middle, and a sign-in status dot.
 */
import type { ComponentProps } from "react";
import type { Account, AccountStatus } from "../../lib/api";
import { cn } from "../../lib/cn";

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
        : "bg-amber";
  return (
    <button
      type="button"
      className={cn(
        "relative grid h-9 w-9 place-items-center rounded-full outline-none",
        className,
      )}
      style={{ background: `conic-gradient(${account.color} ${pct}%, var(--color-line2) 0)` }}
      {...rest}
    >
      <span className="grid h-7 w-7 place-items-center rounded-full bg-panel2 text-[10px] font-bold">
        {account.name.slice(0, 1).toUpperCase()}
      </span>
      <span
        data-testid="status-dot"
        className={cn(
          "absolute right-0 bottom-0 h-[9px] w-[9px] rounded-full border-2 border-bg",
          dot,
        )}
      />
    </button>
  );
}
