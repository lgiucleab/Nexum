/**
 * The Settings window: whether it is open, which section it shows, and the
 * user's profile (name, email, photo) that the window and the sidebar's
 * profile button both draw.
 */
import { create } from "zustand";
import * as api from "../lib/api";
import type { Profile } from "../lib/api";

/** One section of the Settings window. */
export type SectionId =
  | "profile"
  | "accounts"
  | "limits"
  | "appearance"
  | "editor"
  | "language"
  | "notifications"
  | "plugins"
  | "sync"
  | "phone"
  | "updates"
  | "about";

/** The sections in nav order, in groups the nav separates with a line. */
export const SECTION_GROUPS: SectionId[][] = [
  ["profile", "accounts", "limits"],
  ["appearance", "editor", "language", "notifications"],
  ["plugins", "sync", "phone", "updates", "about"],
];

/** Every section, in the order the nav lists them. */
export const SECTIONS: SectionId[] = SECTION_GROUPS.flat();

/** The settings store's data and actions. */
export type SettingsStore = {
  open: boolean;
  section: SectionId;
  /** Null until read, or when the backend could not tell. */
  profile: Profile | null;
  /** Opens the window, on `section` if given, else where it was left. */
  show(section?: SectionId): void;
  /** Closes the window. */
  close(): void;
  /** Reads the profile again (after a photo change or a sign-in). */
  loadProfile(): Promise<void>;
};

/** The Settings store. */
export const useSettings = create<SettingsStore>()((set, get) => ({
  open: false,
  section: "profile",
  profile: null,
  show(section) {
    set({ open: true, section: section ?? get().section });
  },
  close() {
    set({ open: false });
  },
  async loadProfile() {
    // The avatar falls back to a glyph, so a failed read only keeps what was shown.
    const profile = await api.profileGet().catch(() => null);
    if (profile) set({ profile });
  },
}));
