/** Settings → Updates: look for a new version now. */
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { useUpdates } from "../../updates/store";
import { ROWS, SettingRow } from "../rows";

/** The Updates section; the result shows in the update banner. */
export function UpdatesSection() {
  const { t } = useTranslation();
  return (
    <div className={ROWS}>
      <SettingRow title={t("updates.menu")} description={t("settings.updates.body")}>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void useUpdates.getState().checkNow(true)}
        >
          {t("updates.menu")}
        </Button>
      </SettingRow>
    </div>
  );
}
