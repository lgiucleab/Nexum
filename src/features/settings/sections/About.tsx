/** Settings → About: Nexum's version and licence, and the credits for the third-party work it includes. */
import { getVersion } from "@tauri-apps/api/app";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { card } from "../../sync/ui";

/** Credit lines, in `settings.about`. */
const CREDITS = ["lumesec", "lobe", "simpleIcons", "magicUi"] as const;

/** The About section. */
export function AboutSection() {
  const { t } = useTranslation();
  // The app's own version, which the updater compares releases against.
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    getVersion().then(setVersion, () => {});
  }, []);
  return (
    <div className={`${card} flex flex-col gap-2 text-[12.5px]`}>
      {version && (
        <p className="text-[13px] font-medium">{t("settings.about.version", { version })}</p>
      )}
      <p className="text-muted-foreground">{t("settings.about.body")}</p>
      <h3 className="mt-2 text-[13px] font-medium">{t("settings.about.credits")}</h3>
      <ul className="flex flex-col gap-1 text-muted-foreground">
        {CREDITS.map((c) => (
          <li key={c}>{t(`settings.about.${c}`)}</li>
        ))}
      </ul>
    </div>
  );
}
