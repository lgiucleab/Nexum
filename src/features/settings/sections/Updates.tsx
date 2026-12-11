/** Settings → Updates: look for a new version now. */
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { useUpdates } from "../../updates/store";
import { card } from "../../sync/ui";

/** The Updates section; the result shows in the update banner. */
export function UpdatesSection() {
  const { t } = useTranslation();
  return (
    <div className={`${card} flex items-center gap-3`}>
      <p className="flex-1 text-[12.5px] text-muted-foreground">{t("settings.updates.body")}</p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => void useUpdates.getState().checkNow(true)}
      >
        {t("updates.menu")}
      </Button>
    </div>
  );
}
