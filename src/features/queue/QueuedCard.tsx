/**
 * A queued prompt at the end of its chat: when it sends, which device sends
 * it, and Cancel / Send now. Synced, so every device shows the same card.
 */
import { useTranslation } from "react-i18next";
import { ClockIcon } from "../../components/icons";
import type { QueueItem } from "../../lib/api";
import { sendTime } from "../chat/format";

/** Props: the item, its account's name, whether it can go now, and the two actions. */
type Props = {
  item: QueueItem;
  account: string;
  /** False while the chat can't take it (a reply running, the CLI view, no folder or sign-in here). */
  canSendNow: boolean;
  /** Another device won the claim and is sending it. */
  lost?: boolean;
  onCancel: () => void;
  onSendNow: () => void;
};

/** The queued-prompt card. */
export function QueuedCard({ item, account, canSendNow, lost, onCancel, onSendNow }: Props) {
  const { t, i18n } = useTranslation();
  const window = t(item.window === "five_hour" ? "queue.fiveHour" : "queue.sevenDay");
  return (
    <div className="mx-[18px] mb-2.5 rounded-[10px] border border-dashed border-primary/50 bg-primary-soft px-3 py-2.5">
      <div className="mb-1 flex items-center gap-2 text-[11px] text-primary">
        <ClockIcon width={12} height={12} />
        {t("queue.queuedAt", {
          time: sendTime(item.runAfter, i18n.language),
          account,
          window: window.toLowerCase(),
        })}
      </div>
      <p className="whitespace-pre-wrap text-foreground">{item.prompt}</p>
      <p className="mt-1.5 text-[11px] text-faint">
        {t(
          lost
            ? "queue.sendingElsewhere"
            : item.originDevice === null
              ? "queue.fromThisDevice"
              : "queue.fromOtherDevice",
        )}
      </p>
      <div className="mt-2 flex justify-end gap-1.5">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-[7px] border border-input bg-muted px-2.5 py-1 text-[12px] text-foreground"
        >
          {t("queue.cancel")}
        </button>
        {!lost && (
          <button
            type="button"
            onClick={onSendNow}
            disabled={!canSendNow}
            className="rounded-[7px] bg-primary px-2.5 py-1 text-[12px] font-semibold text-primary-foreground disabled:opacity-40"
          >
            {t("queue.sendNow")}
          </button>
        )}
      </div>
    </div>
  );
}
