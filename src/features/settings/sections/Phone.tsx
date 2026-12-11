/** Settings → Phone: phone control, its pairing QR code and the paired phones. */
import { useTranslation } from "react-i18next";
import { useSettings } from "../../../stores/settings";
import { PhonePanel } from "../../phone/PhoneDialog";
import { card } from "../../sync/ui";

/** The Phone section; signing in goes to the Sync section. */
export function PhoneSection() {
  const { t } = useTranslation();
  return (
    <div className={`${card} flex flex-col gap-3`}>
      <p className="text-[12px] text-muted-foreground">{t("phone.body")}</p>
      <PhonePanel onSignIn={() => useSettings.getState().show("sync")} />
    </div>
  );
}
