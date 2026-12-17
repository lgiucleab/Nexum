/** Settings → Appearance: the theme (match system, dark or light) and the language, kept on this device. */
import { useTranslation } from "react-i18next";
import { setLanguage } from "../../../i18n";
import { setTheme, useThemePref, type ThemePref } from "../../../lib/theme";
import { ROWS, Segmented, SettingRow } from "../rows";

/** The Appearance section. */
export function AppearanceSection() {
  const { t, i18n } = useTranslation();
  const theme = useThemePref();
  return (
    <div className={ROWS}>
      <SettingRow title={t("settings.theme")}>
        <Segmented
          label={t("settings.theme")}
          value={theme}
          onChange={setTheme}
          options={(["system", "dark", "light"] as ThemePref[]).map((v) => ({
            value: v,
            label: t(`settings.${v}`),
          }))}
        />
      </SettingRow>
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
