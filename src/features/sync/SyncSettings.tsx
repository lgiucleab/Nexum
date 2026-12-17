/**
 * The Sync dialog, opened from the rail's settings menu. Its body follows
 * the state: not available, stopped (wiped elsewhere or removed), signed
 * out, the one-time recovery key, the merge list, first setup or join, and
 * finally the synced view with devices and "Delete synced data".
 */
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogTitle } from "../../components/ui/dialog";
import { LockIcon } from "../../components/icons";
import { useSetup } from "../../stores/setup";
import { usePro } from "../../stores/pro";
import { useSync } from "../../stores/sync";
import { planLine } from "../pro/UpgradeDialog";
import { Devices } from "./Devices";
import { JoinOrRecover } from "./JoinOrRecover";
import { MergeScreen } from "./MergeScreen";
import { SetupRecovery } from "./SetupRecovery";
import { card, footer, heading } from "./ui";
import { Alert } from "@heroui/react";

/** The dialog around `SyncSettings`. */
export function SyncDialog() {
  const { t } = useTranslation();
  const open = useSync((s) => s.dialogOpen);
  const setOpen = useSync((s) => s.setDialogOpen);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="w-[600px]" aria-describedby={undefined}>
        <DialogTitle className="sr-only">{t("sync.title")}</DialogTitle>
        <SyncSettings onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

/** The dialog body for the current state; without `onClose` (on the Settings page) there is no Done. */
export function SyncSettings({ onClose }: { onClose?: () => void }) {
  const { t } = useTranslation();
  const s = useSync();
  const status = s.status;
  if (!status) return null;
  if (!status.configured) return <p className="text-muted">{t("sync.notConfigured")}</p>;
  if (s.stopped) return <Stopped />;
  if (!status.signedIn) return <SignedOut />;
  if (s.recoveryKey) return <SetupRecovery />;
  if (!status.enabled)
    return (
      <div className="flex flex-col gap-3">
        <h3 className={heading}>{t("sync.title")}</h3>
        <p className="text-muted">{t("sync.notAllowed")}</p>
        <div className={footer}>
          <Button type="button" variant="ghost" onClick={() => void s.signOut()}>
            {t("sync.signOut")}
          </Button>
        </div>
      </div>
    );
  if (s.mergePairs?.length)
    return <MergeScreen pairs={s.mergePairs} busy={s.busy} onMerge={(p) => void s.merge(p)} />;
  if (!status.deviceReady)
    return status.accountHasData ? (
      <JoinOrRecover onNotNow={onClose} />
    ) : (
      <SetupFirst onNotNow={onClose} />
    );
  return <Synced onClose={onClose} />;
}

/** Signed out: what sync is, and Sign in. */
function SignedOut() {
  const { t } = useTranslation();
  const signIn = useSync((s) => s.signIn);
  const busy = useSync((s) => s.busy);
  return (
    <div className="flex flex-col gap-3.5">
      <h3 className={heading}>{t("sync.title")}</h3>
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 flex-none place-items-center rounded-[10px] bg-primary-soft text-[19px] text-primary">
          <LockIcon width="18" height="18" />
        </span>
        <div>
          <b>{t("sync.heroTitle")}</b>
          <p className="text-muted">{t("sync.heroBody")}</p>
        </div>
      </div>
      <p className={`${card} text-[13px] text-faint`}>
        {busy ? t("sync.signingIn") : t("sync.browserNote")}
      </p>
      <div className={footer}>
        <Button type="button" variant="default" disabled={busy} onClick={() => void signIn()}>
          {t("sync.signIn")}
        </Button>
      </div>
    </div>
  );
}

/** First device of the account: make the keys and the recovery key. `onNotNow` (dialog only) skips setup. */
function SetupFirst({ onNotNow }: { onNotNow?: () => void }) {
  const { t } = useTranslation();
  const setup = useSync((s) => s.setup);
  const signOut = useSync((s) => s.signOut);
  const busy = useSync((s) => s.busy);
  return (
    <div className="flex flex-col gap-3">
      <h3 className={heading}>{t("sync.setupTitle")}</h3>
      <p className="text-muted">{t("sync.setupBody")}</p>
      <div className={footer}>
        {onNotNow && (
          <Button type="button" variant="ghost" onClick={onNotNow}>
            {t("sync.notNow")}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={() => void signOut()}>
          {t("sync.signOut")}
        </Button>
        <Button type="button" variant="default" disabled={busy} onClick={() => void setup()}>
          {t("sync.setupButton")}
        </Button>
      </div>
    </div>
  );
}

/** Synced: account, progress, devices, sign out and delete. */
function Synced({ onClose }: { onClose?: () => void }) {
  const { t } = useTranslation();
  const s = useSync();
  const [wiping, setWiping] = useState(false);
  const [typed, setTyped] = useState("");
  const word = t("sync.wipeWord");

  if (wiping)
    return (
      <div className="flex flex-col gap-3">
        <h3 className={heading}>{t("sync.wipeTitle")}</h3>
        <p className="text-muted">{t("sync.wipeBody")}</p>
        <label className="flex flex-col gap-1.5">
          <span>{t("sync.wipeType", { word })}</span>
          <Input
            className="w-40 font-mono"
            value={typed}
            autoComplete="off"
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        <div className={footer}>
          <Button type="button" variant="ghost" onClick={() => setWiping(false)}>
            {t("sync.cancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={s.busy || typed.trim() !== word}
            onClick={() => void s.wipe().then(() => setWiping(false))}
          >
            {t("sync.wipeButton")}
          </Button>
        </div>
      </div>
    );

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex items-center gap-2.5">
        <h3 className={heading}>{t("sync.title")}</h3>
        <span className="rounded-full border border-green/35 px-2 py-px text-[12px] text-green">
          {t("sync.on")}
        </span>
      </div>
      <div className="flex items-center gap-2.5">
        <div>
          <b>{s.status?.email}</b>
          <p className="text-[13px] text-faint">
            {s.lastSync
              ? t("sync.lastSynced", { time: new Date(s.lastSync).toLocaleTimeString() })
              : t("sync.notSyncedYet")}
          </p>
        </div>
        <Button type="button" variant="ghost" className="ml-auto" onClick={() => void s.signOut()}>
          {t("sync.signOut")}
        </Button>
      </div>
      {s.progress && (
        <div className={card}>
          <p className="mb-1.5 text-[13px] text-faint">
            {t("sync.uploading", {
              pushed: s.progress.pushed.toLocaleString(),
              total: s.progress.total.toLocaleString(),
            })}
          </p>
          <div className="h-1.5 overflow-hidden rounded-full bg-border">
            <div
              className="h-full bg-primary"
              style={{ width: `${(100 * s.progress.pushed) / Math.max(1, s.progress.total)}%` }}
            />
          </div>
        </div>
      )}
      <PlanRow />
      {s.clockSkew && <p className="text-[13px] text-caution">{t("sync.clockSkew")}</p>}
      <Devices />
      <p className="text-[13px] text-faint">{t("sync.removeNote")}</p>
      <Button
        type="button"
        variant="ghost"
        className="self-start"
        onClick={() => {
          onClose?.();
          useSetup.getState().show();
        }}
      >
        {t("setup.openFromSettings")}
      </Button>
      <div className={`${footer} justify-between`}>
        <Button type="button" variant="destructive" onClick={() => setWiping(true)}>
          {t("sync.deleteData")}
        </Button>
        {onClose && (
          <Button type="button" variant="outline" onClick={onClose}>
            {t("sync.done")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Sync stopped: wiped elsewhere (sign out or start again) or removed (sign out). */
function Stopped() {
  const { t } = useTranslation();
  const s = useSync();
  const wiped = s.stopped === "wiped";
  return (
    <div className="flex flex-col gap-3">
      <h3 className={heading}>{t("sync.stoppedTitle")}</h3>
      <Alert status="warning" className="text-[13px]">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Description>{t(wiped ? "sync.wiped" : "sync.removed")}</Alert.Description>
        </Alert.Content>
      </Alert>
      {wiped && <p className="text-[13px] text-faint">{t("sync.startAgainNote")}</p>}
      <div className={footer}>
        <Button type="button" variant="ghost" onClick={() => void s.signOut()}>
          {t("sync.signOut")}
        </Button>
        {wiped && (
          <Button
            type="button"
            variant="default"
            disabled={s.busy}
            onClick={() => void s.startAgain()}
          >
            {t("sync.startAgain")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Nexum Pro on the synced view: "paused" without it, else the plan's state and "Manage subscription". */
function PlanRow() {
  const { t, i18n } = useTranslation();
  const paused = useSync((s) => s.paused);
  const plan = usePro((s) => s.plan);
  const busy = usePro((s) => s.busy);
  useEffect(() => void usePro.getState().load(), []);
  if (paused || (plan && !plan.pro))
    return (
      <p role="status" className={`${card} border-caution/40 text-[13.5px] text-caution`}>
        {t("sync.paused")}
      </p>
    );
  if (!plan) return null;
  return (
    <div className={`${card} flex items-center gap-3`}>
      <div className="flex-1">
        <b>{t("profileMenu.pro")}</b>
        <p className="text-[13px] text-faint">{planLine(plan, t, i18n.language)}</p>
      </div>
      <Button
        type="button"
        variant="secondary"
        disabled={busy}
        onClick={() => void usePro.getState().manage()}
      >
        {t("pro.manage")}
      </Button>
    </div>
  );
}
