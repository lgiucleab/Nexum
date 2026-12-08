/**
 * What stands for an account in small places (rail ring, header chip,
 * menus): its icon, or else its name's initial.
 */
import type { Account } from "../../lib/api";

/** The icons an account can pick; plain glyphs, so no icon font is needed. */
export const ACCOUNT_ICONS = [
  "◆",
  "●",
  "▲",
  "★",
  "⌂",
  "☕",
  "⚡",
  "✿",
  "☾",
  "♣",
  "⚑",
  "✦",
  "♥",
  "✎",
  "⚙",
];

/** The account's icon, or its initial when it has none. */
export function accountMark(account: Pick<Account, "name" | "icon">): string {
  return account.icon ?? account.name.slice(0, 1).toUpperCase();
}
