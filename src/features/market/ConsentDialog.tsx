/**
 * The consent box inside the detail panel. Either the command a Claude
 * plugin declares (shown exactly as the CLI reported it, confirmed by its
 * hash) or the npm warning before an OpenCode install.
 */
import { useTranslation } from "react-i18next";
import type { ShownCommand } from "../../lib/api";

/** What the box asks about. */
export type Consent = { kind: "command"; shown: ShownCommand; changed: boolean } | { kind: "npm" };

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
  const command = consent.kind === "command";
  return (
    <div
      role="alertdialog"
      aria-label={t(command ? "market.consentTitle" : "market.warnTitle")}
      className="flex flex-col gap-2 rounded-[10px] border border-amber/45 bg-amber-bg px-3 py-3 text-[12px]"
    >
      <b>{t(command ? "market.consentTitle" : "market.warnTitle")}</b>
      {command && consent.changed && (
        <span className="text-amber">{t("errors.market.command_changed")}</span>
      )}
      {command ? (
        <>
          <span>{t("market.consentBody", { client: clientName })}</span>
          <code className="rounded-[7px] border border-line2 bg-code px-2.5 py-2 font-mono text-[11.5px] break-all text-text">
            {consent.shown.command}
          </code>
          {consent.shown.mode && (
            <span className="text-dim">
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
          className="rounded-[7px] bg-amber px-3 py-1.5 font-semibold text-on-amber"
        >
          {t(command ? "market.runAndInstall" : "market.installAnyway")}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-[7px] border border-line2 bg-panel2 px-3 py-1.5"
        >
          {t("market.cancel")}
        </button>
      </div>
    </div>
  );
}
