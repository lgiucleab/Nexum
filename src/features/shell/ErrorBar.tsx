/** A dismissible card showing the last failed action, translated by its code. */
import { useTranslation } from "react-i18next";
import { XIcon } from "../../components/icons";
import { useApp } from "../../stores/app";

/** Codes whose backend message (git's or a CLI's own words) is shown after the text. */
const RAW_MESSAGE = new Set([
  "git.failed",
  "market.cli_failed",
  "market.catalog_failed",
  "shared.copy_failed",
  "file.failed",
  "update.failed",
]);

/** The error strip; renders nothing when there is no error. */
export function ErrorBar() {
  const { t, i18n } = useTranslation();
  const error = useApp((s) => s.error);
  const dismissError = useApp((s) => s.dismissError);
  if (!error) return null;
  const key = i18n.exists(`errors.${error.code}`) ? `errors.${error.code}` : "errors.unknown";
  return (
    <div
      role="alert"
      className="flex w-full max-w-[640px] items-center gap-2 rounded-xl border border-red/30 bg-surface px-3.5 py-2 text-[13px] text-red-text shadow-lg [background-image:linear-gradient(color-mix(in_srgb,var(--red)_10%,transparent),color-mix(in_srgb,var(--red)_10%,transparent))]"
    >
      <span className="flex-1">
        {t(key)}
        {/* The tool's own words are the useful part of a failure, and only the backend has them. */}
        {RAW_MESSAGE.has(error.code) && error.message && (
          <span className="ml-2 font-mono text-[12px]">{error.message}</span>
        )}
      </span>
      <button
        type="button"
        onClick={dismissError}
        aria-label={t("common.close")}
        className="text-faint hover:text-foreground"
      >
        <XIcon />
      </button>
    </div>
  );
}
