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
  /** Sessions whose preview address the user typed: the terminal no longer changes it. */
  typed: Record<string, boolean>;
  /** Applies `fn` to a session's tabs. */
  change(sessionId: string, fn: (t: Tabs) => Tabs): void;
  /** Sets the preview address; one found in output is ignored once the user typed one. */
  setUrl(sessionId: string, url: string, typed?: boolean): void;
};

/** No tabs open. */
export const NO_TABS: Tabs = { list: [], active: null };

/** The IDE store. */
export const useIde = create<State>((set) => ({
  tabs: {},
  url: {},
  typed: {},
  change: (id, fn) =>
    set((s) => {
      const before = s.tabs[id] ?? NO_TABS;
      const after = fn(before);
      return after === before ? s : { tabs: { ...s.tabs, [id]: after } };
    }),
  setUrl: (id, url, typed = false) =>
    set((s) =>
      !typed && s.typed[id]
        ? s
        : { url: { ...s.url, [id]: url }, typed: typed ? { ...s.typed, [id]: true } : s.typed },
    ),
}));
