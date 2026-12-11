/** Settings → Sync and devices: the same body as the Sync dialog, which follows the sync state. */
import { SyncSettings } from "../../sync/SyncSettings";

/** The Sync and devices section; padded like a dialog, since the sync footers reach into that padding. */
export function SyncSection() {
  return (
    <div className="rounded-[10px] border border-border p-5">
      <SyncSettings />
    </div>
  );
}
