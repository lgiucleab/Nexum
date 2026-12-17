/**
 * The accounts as a HeroUI list box, grouped by provider (Claude Code, Codex, Gemini,
 * OpenCode): each row shows the account's mark, its name and either its 5-hour use, "This
 * chat", or why it can't be picked. Used by the chat header's account chip and the
 * composer's "More models". Picking is always the user's click: nothing switches by itself.
 */
import { Description, Header, Label, ListBox } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { ClientBadge } from "../../components/ClientBadge";
import { cn } from "../../lib/cn";
import { CLIENT_ORDER, type SwitchTarget } from "../chat/switchTargets";
import { accountMark } from "./mark";

/** Props: the rows, and what a pick does (none: the list only shows). */
type Props = {
  targets: SwitchTarget[];
  onSelect?: (accountId: string) => void;
  className?: string;
};

/** The grouped list; the current account is marked selected. */
export function AccountListBox({ targets, onSelect, className }: Props) {
  const { t } = useTranslation();
  const current = targets.find((x) => x.state === "current")?.account.id;
  // Only rows that can take the chat are pickable; the current one stays readable.
  const disabled = targets
    .filter((x) => x.state !== "ok" || !onSelect)
    .map((x) => x.account.id)
    .filter((id) => id !== current);
  return (
    <ListBox
      aria-label={t("chat.switchTitle")}
      selectionMode="single"
      selectedKeys={current ? [current] : []}
      disabledKeys={disabled}
      // With single selection a click selects (no action fires): treat the new key as the pick.
      onSelectionChange={(keys) => {
        const key = keys === "all" ? undefined : [...keys][0];
        if (key !== undefined && key !== current) onSelect?.(String(key));
      }}
      className={cn("w-full", className)}
    >
      {CLIENT_ORDER.map((client) => {
        const list = targets.filter((x) => x.account.client === client);
        if (list.length === 0) return null;
        return (
          <ListBox.Section key={client} aria-label={t(`clients.${client}`)}>
            <Header className="flex items-center gap-2">
              <ClientBadge client={client} size={13} />
              {t(`clients.${client}`)}
            </Header>
            {list.map(({ account, state, pct }) => (
              <ListBox.Item
                key={account.id}
                id={account.id}
                textValue={account.name}
                aria-label={t("chat.switchRow", {
                  provider: t(`clients.${client}`),
                  name: account.name,
                })}
              >
                <span
                  className="grid size-6 flex-none place-items-center rounded-md bg-default font-mono text-[12px] font-semibold"
                  style={{ color: account.color }}
                >
                  {accountMark(account)}
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <Label className="truncate">{account.name}</Label>
                  <Description
                    className={cn(state === "ok" && pct != null && pct >= 90 && "text-warn-text")}
                  >
                    {state === "current"
                      ? t("chat.thisChat")
                      : state === "soon"
                        ? t("chat.chatSoon")
                        : state === "signedOut"
                          ? t("accounts.signedOut")
                          : pct != null
                            ? t("chat.switchUsed", { pct: Math.round(pct) })
                            : t("accounts.signedIn")}
                  </Description>
                </div>
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
          </ListBox.Section>
        );
      })}
    </ListBox>
  );
}
