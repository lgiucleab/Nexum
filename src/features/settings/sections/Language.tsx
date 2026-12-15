/** Settings → Language: English or Spanish, kept on this device. */
import { useTranslation } from "react-i18next";
import { setLanguage } from "../../../i18n";
import { ROWS, Segmented, SettingRow } from "../rows";

/** The Language section. */
export function LanguageSection() {
  const { t, i18n } = useTranslation();
  return (
    <div className={ROWS}>
      <SettingRow title={t("settings.language")}>
        <Segmented
          label={t("settings.language")}
          value={i18n.language.startsWith("es") ? "es" : "en"}
          onChange={(v) => void setLanguage(v)}
          options={(["en", "es"] as const).map((v) => ({ value: v, label: t(`settings.${v}`) }))}
        />
      </SettingRow>
    </div>
  );
}
