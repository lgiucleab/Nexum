/**
 * The trusted devices of the account. Names aren't shown: a device can't
 * encrypt one before it is approved, so others are listed by a short id.
 */
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { useSync } from "../../stores/sync";
import { DeviceIcon } from "../../components/icons";
import { card } from "./ui";

/** The device list with a Remove button for every other device. */
export function Devices() {
  const { t } = useTranslation();
  const devices = useSync((s) => s.devices);
  const removeDevice = useSync((s) => s.removeDevice);
  const busy = useSync((s) => s.busy);
  return (
    <div className={card}>
      <p className="mb-1 text-[12px] text-faint">{t("sync.devices")}</p>
      {devices.map((d) => (
        <div
          key={d.id}
          className="flex items-center gap-2.5 border-b border-border py-2 last:border-b-0"
        >
          <span className="grid h-[30px] w-[30px] place-items-center rounded-lg bg-muted text-muted-foreground">
            <DeviceIcon />
          </span>
          <b>
            {d.thisDevice ? t("sync.thisDevice") : t("sync.otherDevice", { id: d.id.slice(-6) })}
          </b>
          {!d.thisDevice && (
            <Button
              type="button"
              variant="ghost"
              className="ml-auto text-red hover:bg-red/10 hover:text-red"
              disabled={busy}
              onClick={() => void removeDevice(d.id)}
            >
              {t("sync.remove")}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
