/**
 * The Settings page: whether it fills the main area, which section it shows,
 * and the user's profile (name, email, photo) that the page and the rail's
 * avatar both draw.
 */
import { create } from "zustand";
import * as api from "../lib/api";
import type { Profile } from "../lib/api";

/** One section of the Settings page, in nav order. */
export type SectionId =
  | "profile"
  | "appearance"
  | "editor"
  | "language"
  | "accounts"
  | "sync"
  | "phone"
  | "notifications"
  | "updates"
  | "about";

/** Every section, in the order the nav lists them. */
export const SECTIONS: SectionId[] = [
  "profile",
  "appearance",
  "editor",
  "language",
  "accounts",
  "sync",
  "phone",
  "notifications",
  "updates",
  "about",
];

/** The settings store's data and actions. */
export type SettingsStore = {
  open: boolean;
  section: SectionId;
  /** Null until read, or when the backend could not tell. */
  profile: Profile | null;
  /** Opens the page, on `section` if given, else where it was left. */
  show(section?: SectionId): void;
  /** Hides the page. */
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
