/**
 * The IDE view's state per session, kept while the app runs (not saved):
 * open tabs and the preview's address.
 */
import { create } from "zustand";
import type { Tabs } from "./tabs";

/** IDE state for every session that opened the IDE view. */
type State = {
  tabs: Record<string, Tabs>;
  url: Record<string, string>;
  /** Applies `fn` to a session's tabs. */
  change(sessionId: string, fn: (t: Tabs) => Tabs): void;
  setUrl(sessionId: string, url: string): void;
};

/** No tabs open. */
export const NO_TABS: Tabs = { list: [], active: null };

/** The IDE store. */
export const useIde = create<State>((set) => ({
  tabs: {},
  url: {},
  change: (id, fn) =>
    set((s) => {
      const before = s.tabs[id] ?? NO_TABS;
      const after = fn(before);
      return after === before ? s : { tabs: { ...s.tabs, [id]: after } };
    }),
  setUrl: (id, url) => set((s) => (s.url[id] === url ? s : { url: { ...s.url, [id]: url } })),
}));
