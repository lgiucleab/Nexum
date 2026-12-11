/**
 * The consent box inside the detail panel. Either the command a Claude
 * plugin declares (shown exactly as the CLI reported it, confirmed by its
 * hash), the npm warning before an OpenCode install, or a CLI's official
 * install command (new-device setup).
 */
import { useTranslation } from "react-i18next";
import type { ShownCommand } from "../../lib/api";

/** What the box asks about. */
export type Consent =
  | { kind: "command"; shown: ShownCommand; changed: boolean }
  | { kind: "npm" }
  | { kind: "install"; command: string };

/** The box; `onConfirm` runs the install, `onCancel` drops it. */
export function ConsentDialog({
  consent,
  clientName,
  onConfirm,
  onCancel,
}: {
  consent: Consent;
  clientName: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const command = consent.kind !== "npm";
  return (
    <div
      role="alertdialog"
      aria-label={t(command ? "market.consentTitle" : "market.warnTitle")}
      className="flex flex-col gap-2 rounded-[10px] border border-primary/45 bg-primary-soft px-3 py-3 text-[12px]"
    >
      <b>{t(command ? "market.consentTitle" : "market.warnTitle")}</b>
      {consent.kind === "command" && consent.changed && (
        <span className="text-primary">{t("errors.market.command_changed")}</span>
      )}
      {consent.kind === "install" ? (
        <>
          <span>{t("market.consentInstall")}</span>
          <code className="rounded-[7px] border border-input bg-code px-2.5 py-2 font-mono text-[11.5px] break-all text-foreground">
            {consent.command}
          </code>
        </>
      ) : consent.kind === "command" ? (
        <>
          <span>{t("market.consentBody", { client: clientName })}</span>
          <code className="rounded-[7px] border border-input bg-code px-2.5 py-2 font-mono text-[11.5px] break-all text-foreground">
            {consent.shown.command}
          </code>
          {consent.shown.mode && (
            <span className="text-muted-foreground">
              {t("market.consentMode", { mode: consent.shown.mode })}
            </span>
          )}
        </>
      ) : (
        <span>{t("market.warnBody")}</span>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onConfirm}
          className="rounded-[7px] bg-primary px-3 py-1.5 font-semibold text-primary-foreground"
        >
          {t(command ? "market.runAndInstall" : "market.installAnyway")}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-[7px] border border-input bg-muted px-3 py-1.5"
        >
          {t("market.cancel")}
        </button>
      </div>
    </div>
  );
}
