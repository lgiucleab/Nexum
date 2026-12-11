/** Shown instead of the window when the backend could not open its database. */
import { useTranslation } from "react-i18next";
import type { ApiError } from "../../lib/api";

/** The startup failure message. */
export function StartupError({ error }: { error: ApiError }) {
  const { t, i18n } = useTranslation();
  const key = i18n.exists(`errors.${error.code}`) ? `errors.${error.code}` : "errors.unknown";
  return (
    <div className="grid h-full place-items-center p-8">
      <div className="max-w-md rounded-xl border border-input bg-card p-5">
        <h1 className="mb-2 font-semibold">{t("shell.startupFailed")}</h1>
        <p className="text-muted-foreground">{t(key)}</p>
      </div>
    </div>
  );
}
