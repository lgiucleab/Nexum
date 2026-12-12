/**
 * A permission request: the amber card with Allow / Always allow in this
 * project / Deny while it is open, then a dim line saying what was decided.
 */
import { useTranslation } from "react-i18next";
import { CheckIcon, XIcon } from "../../components/icons";
import type { ClientKind, PermissionDecision } from "../../lib/api";
import { DOT, permissionDetail } from "./format";
import type { Item } from "./transcript";

/** Props: the permission item, the session's CLI, and what answering calls. */
type Props = {
  item: Extract<Item, { kind: "permission" }>;
  client: ClientKind;
  onAnswer: (requestId: string, decision: PermissionDecision) => void;
};

/** The card, or the answered/expired line. */
export function PermissionCard({ item, client, onAnswer }: Props) {
  const { t } = useTranslation();
  const detail = permissionDetail(item.input);
  if (item.state === "open") {
    return (
      <div className="max-w-[78%] rounded-xl border border-attention/45 bg-attention-soft px-3.5 py-3">
        <div className="font-semibold">
          {t("chat.permission.title", { client: t(`clients.${client}`), tool: item.tool })}
        </div>
        {detail && (
          <div className="mt-0.5 font-mono text-[12px] break-all select-text">{detail}</div>
        )}
        <div className="mt-2.5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onAnswer(item.id, "allow")}
            className="rounded-[7px] bg-primary px-3 py-1 text-[12px] font-semibold text-primary-foreground"
          >
            {t("chat.permission.allow")}
          </button>
          <button
            type="button"
            onClick={() => onAnswer(item.id, "always_allow")}
            className="rounded-[7px] border border-input bg-muted px-3 py-1 text-[12px]"
          >
            {t("chat.permission.always")}
          </button>
          <button
            type="button"
            onClick={() => onAnswer(item.id, "deny")}
            className="rounded-[7px] border border-input bg-muted px-3 py-1 text-[12px]"
          >
            {t("chat.permission.deny")}
          </button>
        </div>
      </div>
    );
  }
  if (item.state === "expired") {
    return <div className="text-[12px] text-faint">{t("chat.permission.expired")}</div>;
  }
  const label =
    item.state === "denied"
      ? "chat.permission.denied"
      : item.automatic
        ? "chat.permission.automatic"
        : item.state === "always"
          ? "chat.permission.alwaysAllowed"
          : "chat.permission.allowed";
  return (
    <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
      {item.state === "denied" ? (
        <XIcon className="text-red" />
      ) : (
        <CheckIcon className="text-green" />
      )}
      {t(label)}
      <code className="font-mono text-foreground">
        {detail ? item.tool + DOT + detail : item.tool}
      </code>
    </div>
  );
}
