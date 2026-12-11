/** Settings → Appearance: the theme (match system, dark or light), kept on this device. */
import { useTranslation } from "react-i18next";
import { setTheme, useThemePref, type ThemePref } from "../../../lib/theme";
import { card } from "../../sync/ui";
import { Choice } from "./Language";

/** The Appearance section. */
export function AppearanceSection() {
  const { t } = useTranslation();
  const theme = useThemePref();
  return (
    <div
      className={`${card} flex flex-wrap gap-5`}
      role="radiogroup"
      aria-label={t("settings.theme")}
    >
      {(["system", "dark", "light"] as ThemePref[]).map((pref) => (
        <Choice key={pref} on={theme === pref} onPick={() => setTheme(pref)}>
          {t(`settings.${pref}`)}
        </Choice>
      ))}
    </div>
  );
}
