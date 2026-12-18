/**
 * In-app updates: asks GitHub's latest release (through Tauri's updater) for
 * a newer Nexum. At startup it installs and restarts by itself when nothing is
 * running; otherwise, and for later checks, it waits for "Restart to update".
 * The update is signed with the owner's update key and checked before install.
 */
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { create } from "zustand";
import { useApp } from "../../stores/app";

/** Where people download an installer by hand when an update can't install. */
export const RELEASES_URL = "https://github.com/lgiucleab/Nexum/releases/latest";

/** Where an update stands. `failed`: the install broke, offer the download page. */
export type Phase = "idle" | "found" | "downloading" | "upToDate" | "failed";

/** The update state and its actions. */
type Updates = {
  update: Update | null;
  phase: Phase;
  /** Download progress 0–1, or null when the size is unknown. */
  progress: number | null;
  /** "Later" was clicked: hide until the next launch or a manual check. */
  hidden: boolean;
  /** The install was started by `autoUpdate`, not by a click. */
  auto: boolean;
  checkNow: (manual: boolean) => Promise<void>;
  install: () => Promise<void>;
  autoUpdate: () => Promise<void>;
  later: () => void;
};

/** State before any check. */
export const initialUpdates = {
  update: null,
  phase: "idle" as Phase,
  progress: null,
  hidden: false,
  auto: false,
};

/** True while a chat turn, CLI view, terminal or command runs: a restart would kill it. */
export function busy(s = useApp.getState()) {
  return (
    Object.values(s.running).some(Boolean) ||
    Object.values(s.sessions).some((list) => list.some((x) => x.status === "running"))
  );
}

/** Puts an update failure in the window's error bar. */
function fail(e: unknown) {
  useApp.setState({ error: { code: "update.failed", message: String(e) } });
}

/** The update store. */
export const useUpdates = create<Updates>()((set, get) => ({
  ...initialUpdates,

  async checkNow(manual) {
    try {
      const update = await check();
      if (update) set({ update, phase: "found", hidden: false });
      else if (manual) set({ phase: "upToDate" });
    } catch (e) {
      // At startup people are often offline: only a check they asked for reports.
      if (manual) fail(e);
    }
  },

  async install() {
    const { update } = get();
    if (!update) return;
    set({ phase: "downloading", progress: null });
    let total = 0;
    let done = 0;
    try {
      await update.download((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        else if (e.event === "Progress") {
          done += e.data.chunkLength;
          if (total > 0) set({ progress: Math.min(done / total, 1) });
        }
      });
      // Work started during an automatic download: leave it to "Restart to update".
      // shortcut: that click downloads again; keep the bytes if updates get large.
      if (get().auto && busy()) {
        set({ phase: "found", auto: false });
        return;
      }
      // Windows: this exits the app and its installer starts the new version.
      await update.install();
    } catch (e) {
      set({ phase: "failed", auto: false });
      fail(e);
      return;
    }
    await relaunch();
  },

  async autoUpdate() {
    await get().checkNow(false);
    if (!get().update || busy()) return;
    set({ auto: true });
    await get().install();
  },

  later() {
    set({ hidden: true });
  },
}));
