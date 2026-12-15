/**
 * Shown when the account already syncs and this device has no key: join by
 * approval from another device (both show the same code), or recover with
 * the recovery key when no device is left.
 */
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSync } from "../../stores/sync";
import { card, footer, formatCode, heading } from "./ui";

/** The two ways in, side by side. `onNotNow` (dialog only) skips joining. */
export function JoinOrRecover({ onNotNow }: { onNotNow?: () => void }) {
  const { t } = useTranslation();
  const state = useSync((s) => s.joinState);
  const join = useSync((s) => s.join);
  const finishJoin = useSync((s) => s.finishJoin);
  const recover = useSync((s) => s.recover);
  const busy = useSync((s) => s.busy);
  const [text, setText] = useState("");
  const [wrong, setWrong] = useState(false);

  return (
    <div className="flex flex-col gap-3.5">
      <h3 className={heading}>{t("sync.joinTitle")}</h3>
      <p className="text-muted-foreground">{t("sync.joinBody")}</p>
      <div className="grid grid-cols-2 gap-3">
        <div className={`${card} flex flex-col gap-2.5`}>
          <h4 className="font-semibold">{t("sync.fromOther")}</h4>
          <p className="text-[13px] text-faint">{t("sync.fromOtherBody")}</p>
          {state?.step === "rejected" ? (
            <p className="text-[13px] text-red">{t("sync.joinRejected")}</p>
          ) : state?.code ? (
            <>
              <p className="py-1 text-center font-mono text-[24px] tracking-[0.18em]">
                {formatCode(state.code)}
              </p>
              <p className="text-[13px] text-faint">{t("sync.compareHint")}</p>
            </>
          ) : null}
          {!state || state.step === "rejected" ? (
            <Button type="button" variant="default" disabled={busy} onClick={() => void join()}>
              {t("sync.joinStart")}
            </Button>
          ) : state.step === "approved" ? (
            <Button
              type="button"
              variant="default"
              disabled={busy}
              onClick={() => void finishJoin()}
            >
              {t("sync.finishJoin")}
            </Button>
          ) : (
            <Button type="button" variant="default" disabled>
              {t("sync.waiting")}
            </Button>
          )}
        </div>
        <div className={`${card} flex flex-col gap-2.5`}>
          <h4 className="font-semibold">{t("sync.useRecovery")}</h4>
          <p className="text-[13px] text-faint">{t("sync.useRecoveryBody")}</p>
          <Input
            className="font-mono text-[13px]"
            aria-label={t("sync.useRecovery")}
            placeholder={t("sync.recoveryPlaceholder")}
            value={text}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setText(e.target.value);
              setWrong(false);
            }}
          />
          {wrong && (
            <p role="alert" className="text-[13px] text-red">
              {t("errors.sync.wrong_recovery_key")}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={busy || text.trim().length === 0}
            onClick={() => void recover(text).then((ok) => setWrong(!ok))}
          >
            {t("sync.recover")}
          </Button>
        </div>
      </div>
      {onNotNow && (
        <div className={footer}>
          <Button type="button" variant="ghost" onClick={onNotNow}>
            {t("sync.notNow")}
          </Button>
        </div>
      )}
    </div>
  );
}
