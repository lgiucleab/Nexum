/**
 * Sends queued prompts when they are due: checks every 15 seconds while the
 * app is open, one item at a time. Mounted once, in `App`.
 */
import { useEffect } from "react";
import { useApp } from "../../stores/app";
import { dueItems } from "./due";

/** How often the runner looks for due items. */
const TICK_MS = 15_000;

/** Starts the runner while `active` (the app has loaded). */
export function useQueueRunner(active: boolean) {
  useEffect(() => {
    if (!active) return;
    let busy = false;
    const tick = async () => {
      // A send can outlast a tick; the next tick picks up what is left.
      if (busy) return;
      busy = true;
      try {
        const s = useApp.getState();
        const ctx = {
          sessions: Object.values(s.sessions).flat(),
          projects: s.projects,
          status: s.status,
          running: s.running,
        };
        for (const item of dueItems(s.queue, ctx, Date.now())) await s.sendQueued(item);
      } finally {
        busy = false;
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), TICK_MS);
    return () => clearInterval(timer);
  }, [active]);
}
