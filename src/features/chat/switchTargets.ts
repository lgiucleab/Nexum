/**
 * The accounts the model menu's "More models" pane offers, grouped by provider,
 * and whether each one can take this chat.
 */
import type { Account, AccountStatus, ClientKind } from "../../lib/api";

/** One row of the switch pane; only `"ok"` rows can be picked. */
export type SwitchTarget = { account: Account; state: "current" | "ok" | "signedOut" | "soon" };

/** Provider order in the pane. */
export const CLIENT_ORDER: ClientKind[] = ["claude", "codex", "gemini", "open_code"];

/** Every account as a switch target, ordered Claude, Codex, Gemini, OpenCode. */
export function switchTargets(
  accounts: Account[],
  status: Record<string, AccountStatus | "unknown">,
  currentId: string,
): SwitchTarget[] {
  return CLIENT_ORDER.flatMap((c) => accounts.filter((a) => a.client === c)).map((account) => {
    const st = status[account.id];
    return {
      account,
      state:
        account.id === currentId
          ? "current"
          : // Codex and Gemini have no chat adapter yet.
            account.client === "codex" || account.client === "gemini"
            ? "soon"
            : // Only a known sign-out greys a row; an unread status may well be fine.
              st && st !== "unknown" && !st.signedIn
              ? "signedOut"
              : "ok",
    };
  });
}
