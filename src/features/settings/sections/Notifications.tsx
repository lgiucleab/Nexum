/** Settings → Notifications: a switch per kind of native notification, saved on this device. */
import { useTranslation } from "react-i18next";
import { NotificationsPanel } from "../../notifications/NotificationsDialog";
import { card } from "../../sync/ui";

/** The Notifications section. */
export function NotificationsSection() {
  const { t } = useTranslation();
  return (
    <div className={`${card} flex flex-col gap-2`}>
      <p className="text-[12px] text-muted-foreground">{t("notify.body")}</p>
      <NotificationsPanel />
      <p className="text-[12px] text-faint">{t("notify.clickNote")}</p>
    </div>
  );
}
