/**
 * Settings → About: Nexum's version and licence, links to the docs, problem
 * reports, feedback and release notes, and the credits for the third-party work it includes.
 */
import { getVersion } from "@tauri-apps/api/app";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { openLink } from "../../../lib/api";

/** Nexum's repository: the docs (README), the issue tracker and the releases. */
const REPO = "https://github.com/lgiucleab/Nexum";

/** The help links, as [label key, URL]. */
const LINKS = [
  ["docs", `${REPO}#readme`],
  ["reportProblem", `${REPO}/issues/new`],
  ["feedback", `${REPO}/issues/new?title=Feedback%3A%20`],
  ["releaseNotes", `${REPO}/releases`],
] as const;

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
    <div className={`flex flex-col gap-2 text-[13.5px]`}>
      {version && (
        <p className="text-[14px] font-medium">{t("settings.about.version", { version })}</p>
      )}
      <p className="text-muted">{t("settings.about.body")}</p>
      <div className="flex flex-wrap gap-2">
        {LINKS.map(([key, url]) => (
          <Button
            key={key}
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void openLink(url)}
          >
            {t(`profileMenu.${key}`)}
          </Button>
        ))}
      </div>
      <h3 className="mt-2 text-[14px] font-medium">{t("settings.about.credits")}</h3>
      <ul className="flex flex-col gap-1 text-muted">
        {CREDITS.map((c) => (
          <li key={c}>{t(`settings.about.${c}`)}</li>
        ))}
      </ul>
    </div>
  );
}
