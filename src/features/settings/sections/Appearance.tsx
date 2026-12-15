/** Settings → Appearance: the theme (match system, dark or light), kept on this device. */
import { useTranslation } from "react-i18next";
import { setTheme, useThemePref, type ThemePref } from "../../../lib/theme";
import { ROWS, Segmented, SettingRow } from "../rows";

/** The Appearance section. */
export function AppearanceSection() {
  const { t } = useTranslation();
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
    </div>
  );
}
