/**
 * The trusted devices of the account, by the name the user gave each one
 * (synced, sealed with the sync key) or else a short id, with Rename and,
 * for other devices, Remove.
 */
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSync } from "../../stores/sync";
import { DeviceIcon } from "../../components/icons";
import { card } from "./ui";

/** The device list with a Remove button for every other device. */
export function Devices() {
  const { t } = useTranslation();
  const devices = useSync((s) => s.devices);
  const removeDevice = useSync((s) => s.removeDevice);
  const renameDevice = useSync((s) => s.renameDevice);
  const busy = useSync((s) => s.busy);
  // The device whose name is being edited, and the draft.
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  /** Saves the draft name and leaves editing. */
  const save = () => {
    if (editing) void renameDevice(editing.id, editing.name);
    setEditing(null);
  };
  /** A device's label without a name: "This device" or "Device 1a2b3c". */
  const fallback = (d: { id: string; thisDevice: boolean }) =>
    d.thisDevice ? t("sync.thisDevice") : t("sync.otherDevice", { id: d.id.slice(-6) });
  return (
    <div className={card}>
      <p className="mb-1 text-[13px] text-faint">{t("sync.devices")}</p>
      {devices.map((d) => (
        <div
          key={d.id}
          className="flex items-center gap-2.5 border-b border-border py-2 last:border-b-0"
        >
          <span className="grid h-[30px] w-[30px] place-items-center rounded-lg bg-default text-muted">
            <DeviceIcon />
          </span>
          {editing?.id === d.id ? (
            <Input
              autoFocus
              aria-label={t("sync.deviceName")}
              maxLength={60}
              value={editing.name}
              onChange={(e) => setEditing({ id: d.id, name: e.target.value })}
              onBlur={save}
              onKeyDown={(e) => {
                if (e.key === "Enter") save();
                if (e.key === "Escape") setEditing(null);
              }}
              className="max-w-[260px]"
            />
          ) : (
            <span className="flex min-w-0 flex-col">
              <b className="truncate">{d.name ?? fallback(d)}</b>
              {d.name && <span className="text-[12px] text-faint">{fallback(d)}</span>}
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            className="ml-auto"
            aria-label={t("sync.rename", { name: d.name ?? fallback(d) })}
            disabled={busy || editing?.id === d.id}
            onClick={() => setEditing({ id: d.id, name: d.name ?? "" })}
          >
            {t("sync.renameShort")}
          </Button>
          {!d.thisDevice && (
            <Button
              type="button"
              variant="ghost"
              className="text-red hover:bg-red/10 hover:text-red"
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
