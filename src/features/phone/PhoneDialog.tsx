/**
 * Settings → Phone: turns phone control on and off, shows the pairing QR
 * code while it is on, and lists the phones that connected. "Forget phones"
 * makes a new pairing key, which cuts every paired phone off. Turning it on
 * needs the Nexum account; signed out, the dialog sends the user to sync's
 * sign-in instead.
 */
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import * as api from "../../lib/api";
import type { ApiError, PhoneStatus } from "../../lib/api";
import { cn } from "../../lib/cn";
import { useSync } from "../../stores/sync";
import { btnGhost, btnPrimary } from "../sync/ui";

/** The dialog; `onClose` hides it. */
export function PhoneDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const refresh = () =>
      void api
        .phoneStatus()
        .then((s) => live && setStatus(s))
        .catch((e) => live && setError(e as ApiError));
    refresh();
    // Phones connecting or dropping off update the list.
    const unlisten = listen("phone://changed", refresh);
    // Nothing announces a phone going quiet, so look again now and then.
    const timer = setInterval(refresh, 15_000);
    return () => {
      live = false;
      clearInterval(timer);
      void unlisten.then((u) => u());
    };
  }, []);

  /** Runs a status-changing call and shows its result. */
  const run = async (f: () => Promise<PhoneStatus>) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await f());
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[460px]">
        <DialogTitle>{t("phone.title")}</DialogTitle>
        <DialogDescription>{t("phone.body")}</DialogDescription>
        {status && !status.signedIn && !status.enabled ? (
          <div className="flex items-center gap-3 border-t border-border pt-3">
            <p className="flex-1 text-muted-foreground">{t("phone.signInBody")}</p>
            <button
              type="button"
              className={btnPrimary}
              onClick={() => {
                useSync.getState().setDialogOpen(true);
                onClose();
              }}
            >
              {t("phone.signIn")}
            </button>
          </div>
        ) : status ? (
          <>
            <div className="flex items-center justify-between border-t border-border py-2.5">
              <span>{t("phone.allow")}</span>
              <button
                type="button"
                role="switch"
                aria-checked={status.enabled}
                aria-label={t("phone.allow")}
                disabled={busy}
                onClick={() => void run(status.enabled ? api.phoneDisable : api.phoneEnable)}
                className={cn(
                  "relative h-[17px] w-[30px] flex-none rounded-full transition-colors",
                  status.enabled ? "bg-primary" : "bg-input",
                )}
              >
                <span
                  className={cn(
                    "absolute top-[2px] h-[13px] w-[13px] rounded-full transition-[left]",
                    status.enabled
                      ? "left-[15px] bg-primary-foreground"
                      : "left-[2px] bg-muted-foreground",
                  )}
                />
              </button>
            </div>
            {status.enabled && status.qrSvg && (
              <div className="flex items-center gap-4 border-t border-border py-3.5">
                <img
                  alt={t("phone.qr")}
                  src={`data:image/svg+xml;utf8,${encodeURIComponent(status.qrSvg)}`}
                  className="h-[132px] w-[132px] flex-none rounded-lg bg-white"
                />
                <div className="text-[12.5px] text-muted-foreground">
                  <p className="font-medium text-foreground">{t("phone.scan")}</p>
                  <p className="mt-1">{t("phone.how")}</p>
                  <p className="mt-3">{t("phone.private")}</p>
                </div>
              </div>
            )}
            {status.enabled && (
              <div className="border-t border-border pt-3">
                <div className="text-[11px] tracking-wide text-faint uppercase">
                  {t("phone.phones")}
                </div>
                {status.phones.length === 0 ? (
                  <p className="py-1.5 text-[12.5px] text-faint">{t("phone.none")}</p>
                ) : (
                  status.phones.map((p, i) => (
                    <div key={i} className="flex items-center gap-2 py-1.5">
                      <span
                        className={cn(
                          "h-[7px] w-[7px] rounded-full",
                          p.connected ? "bg-green" : "bg-input",
                        )}
                      />
                      <span className="flex-1">{p.name}</span>
                      <span className="text-[12px] text-faint">
                        {t(p.connected ? "phone.connected" : "phone.notConnected")}
                      </span>
                    </div>
                  ))
                )}
                <div className="mt-2 flex items-center gap-3">
                  <p className="flex-1 text-[11.5px] text-faint">{t("phone.forgetHint")}</p>
                  <button
                    type="button"
                    className={btnGhost}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await api.phoneDisable();
                        return api.phoneEnable();
                      })
                    }
                  >
                    {t("phone.forget")}
                  </button>
                </div>
              </div>
            )}
          </>
        ) : null}
        {error && (
          <p role="alert" className="text-[12.5px] text-red">
            {t(`errors.${error.code}`, { defaultValue: error.message })}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
