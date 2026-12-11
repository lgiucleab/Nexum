/** Settings → Accounts: "Set up this device" and sharing one Claude account's config with the others. */
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { useSetup } from "../../../stores/setup";
import { SharedConfigPanel } from "../../accounts/SharedConfigDialog";
import { card } from "../../sync/ui";

/** The Accounts section. */
export function AccountsSection() {
  const { t } = useTranslation();
  return (
    <>
      <div className={`${card} flex items-center gap-3`}>
        <p className="flex-1 text-[12.5px] text-muted-foreground">
          {t("settings.accounts.setupBody")}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => useSetup.getState().show()}
        >
          {t("setup.openFromSettings")}
        </Button>
      </div>
      <div className={`${card} flex flex-col gap-3`}>
        <h3 className="text-[13px] font-medium">{t("shared.title")}</h3>
        <p className="text-[12px] text-muted-foreground">{t("shared.body")}</p>
        <SharedConfigPanel />
      </div>
    </>
  );
}
