/**
 * Settings → Sync and devices: the same body as the Sync dialog, which follows
 * the sync state. While shown, the sync store treats it like the open dialog
 * (fresh status, fast pairing checks, the merge shown here).
 */
import { useEffect } from "react";
import { useSync } from "../../../stores/sync";
import { SyncSettings } from "../../sync/SyncSettings";

/** The Sync and devices section; padded like a dialog, since the sync footers reach into that padding. */
export function SyncSection() {
  useEffect(() => {
    useSync.getState().setPageOpen(true);
    return () => useSync.getState().setPageOpen(false);
  }, []);
  return (
    <div className="rounded-[10px] border border-border p-5">
      <SyncSettings />
    </div>
  );
}
