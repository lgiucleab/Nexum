/**
 * In-app updates: asks GitHub's latest release (through Tauri's updater) for
 * a newer Nexum, and installs it when the user clicks "Restart to update".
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
  checkNow: (manual: boolean) => Promise<void>;
  install: () => Promise<void>;
  later: () => void;
};

/** State before any check. */
export const initialUpdates = {
  update: null,
  phase: "idle" as Phase,
  progress: null,
  hidden: false,
};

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
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        else if (e.event === "Progress") {
          done += e.data.chunkLength;
          if (total > 0) set({ progress: Math.min(done / total, 1) });
        }
      });
    } catch (e) {
      set({ phase: "failed" });
      fail(e);
      return;
    }
    await relaunch();
  },

  later() {
    set({ hidden: true });
  },
}));
