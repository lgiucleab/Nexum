/**
 * Nexum Pro (sync between computers) for the Upgrade window and the plan line
 * in Sync settings: the account's plan, the checkout and the wait for it.
 * Stripe's checkout opens in a small Nexum window; this store then re-reads
 * the plan every few seconds until it turns Pro, closes that window and
 * starts sync again.
 */
import { create } from "zustand";
import * as api from "../lib/api";
import type { ApiError, Plan } from "../lib/api";
import { useApp } from "./app";
import { useSync } from "./sync";

/** How often the plan is re-read while the checkout is open, and for how long. */
const POLL_MS = 4000;
const WAIT_MS = 10 * 60 * 1000;

/** The Pro store's data. */
export type ProState = {
  open: boolean;
  plan: Plan | null;
  /** The checkout window is open; the plan is being watched. */
  waiting: boolean;
  /** The plan just turned Pro in this window. */
  welcomed: boolean;
  busy: boolean;
};

/** The Pro store's actions. */
export type ProActions = {
  show(): void;
  hide(): void;
  /** Re-reads the plan; quiet on failure (signed out, offline). */
  load(): Promise<void>;
  /** Opens the checkout for `period` and waits for the plan to turn Pro. */
  buy(period: "monthly" | "yearly"): Promise<void>;
  /** Stops waiting and closes the checkout window. */
  stopWaiting(): void;
  /** Opens the subscription page in the browser. */
  manage(): Promise<void>;
};

/** The state on start and in tests. */
export const initialPro: ProState = {
  open: false,
  plan: null,
  waiting: false,
  welcomed: false,
  busy: false,
};

export const usePro = create<ProState & ProActions>()((set, get) => {
  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
    set({ waiting: false });
    void api.syncCheckoutClose().catch(() => {});
  };
  /** Runs `f` with `busy` set; errors go to the error bar. */
  const busy = async (f: () => Promise<void>) => {
    set({ busy: true });
    try {
      await f();
    } catch (e) {
      useApp.setState({ error: e as ApiError });
    } finally {
      set({ busy: false });
    }
  };
  return {
    ...initialPro,

    show() {
      set({ open: true, welcomed: false });
      void get().load();
    },

    hide() {
      set({ open: false });
    },

    async load() {
      try {
        const wasPro = get().plan?.pro;
        const plan = await api.syncPlan();
        set({ plan });
        if (plan.pro && !wasPro) {
          // Sync stopped on "Pro needed": start it again.
          useSync.setState({ paused: false });
          await api.syncResume().catch(() => {});
        }
      } catch {
        // Signed out or offline: the window shows the plan it last knew.
      }
    },

    async buy(period) {
      await busy(async () => {
        await api.syncCheckout(period);
        stop();
        set({ waiting: true });
        const until = Date.now() + WAIT_MS;
        timer = setInterval(() => {
          if (Date.now() > until) return stop();
          void get()
            .load()
            .then(() => {
              if (get().plan?.pro) {
                stop();
                set({ welcomed: true });
              }
            });
        }, POLL_MS);
      });
    },

    stopWaiting: stop,

    async manage() {
      await busy(api.syncBillingPortal);
    },
  };
});
