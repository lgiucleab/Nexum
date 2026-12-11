/**
 * Whether the sessions sidebar is collapsed. The choice stays on this device
 * (localStorage under `nexum.sidebarCollapsed`, like the theme).
 */
import { create } from "zustand";

const KEY = "nexum.sidebarCollapsed";

/** The sidebar's collapsed state and its toggle. */
export const useSidebar = create<{ collapsed: boolean; toggle(): void }>((set, get) => ({
  collapsed: localStorage.getItem(KEY) === "true",
  toggle() {
    const collapsed = !get().collapsed;
    localStorage.setItem(KEY, String(collapsed));
    set({ collapsed });
  },
}));
