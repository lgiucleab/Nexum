/**
 * "A new device wants to join", shown on a synced device while a pairing
 * request waits for it. The user compares the code with the new device's
 * screen; a request the server changed (commitment mismatch) can only be
 * rejected.
 */
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogTitle } from "../../components/ui/dialog";
import { useSync } from "../../stores/sync";
import { footer, formatCode } from "./ui";

/** The approve dialog for the first pending request, if any. */
export function ApproveDevice() {
  const { t } = useTranslation();
  const request = useSync((s) => s.pending[0]);
  const approve = useSync((s) => s.approve);
  const reject = useSync((s) => s.reject);
  const busy = useSync((s) => s.busy);
  if (!request) return null;
  return (
    // Closing without a choice leaves the request pending; it reopens on the next poll.
    <Dialog open onOpenChange={() => {}}>
      <DialogContent className="w-[520px]">
        <DialogTitle className="text-[15px]">{t("sync.approveTitle")}</DialogTitle>
        {request.tampered ? (
          <p className="rounded-[10px] border border-red/30 bg-red/10 px-3 py-2.5 text-[12px] text-red">
            {t("sync.tampered")}
          </p>
        ) : request.code ? (
          <>
            <p className="text-muted-foreground">{t("sync.approveBody")}</p>
            <p className="py-2.5 text-center font-mono text-[30px] tracking-[0.18em]">
              {formatCode(request.code)}
            </p>
            <p className="rounded-[10px] border border-red/30 bg-red/10 px-3 py-2.5 text-[12px] text-red">
              {t("sync.approveWarn")}
            </p>
          </>
        ) : (
          <p className="text-muted-foreground">{t("sync.waitingCode")}</p>
        )}
        <div className={footer}>
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() => void reject(request.id)}
          >
            {t("sync.reject")}
          </Button>
          {request.code && !request.tampered && (
            <Button
              type="button"
              variant="default"
              disabled={busy}
              onClick={() => void approve(request.id)}
            >
              {t("sync.approve")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
