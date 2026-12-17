/**
 * Sync state for the Sync dialog and the approve dialog: the account and
 * device status, the one-time recovery key, the join, pending approvals,
 * devices, merge pairs and upload progress. It listens to the engine's
 * `sync://*` events. Errors go to the app store's error bar, except the
 * ones that stop sync (wiped, removed, no Pro), which the dialog shows itself, and
 * the sign-in's, which the sign-in screen shows. A deletion of the account on
 * another computer signs this one out, back to the sign-in screen.
 */
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import i18n from "../i18n";
import * as api from "../lib/api";
import type {
  ApiError,
  DeviceInfo,
  JoinState,
  MergePair,
  PendingDevice,
  SyncStatus,
} from "../lib/api";
import { useApp } from "./app";
import { useSettings } from "./settings";
import { useSetup } from "./setup";

/** How often pending approvals and the join are checked. */
const POLL_MS = 5000;

/** The sync store's data. */
export type SyncState = {
  dialogOpen: boolean;
  /** Settings → Sync and devices is on screen: it shows what the dialog would. */
  pageOpen: boolean;
  status: SyncStatus | null;
  /** The first status read finished (or failed): the sign-in gate can decide. */
  checked: boolean;
  /** The provider whose browser sign-in is being waited for. */
  signingIn: "github" | "google" | null;
  /** An error code the sign-in screen shows above its buttons. */
  signInNotice: string | null;
  /** Shown once right after setup, until the last group is typed back. */
  recoveryKey: string | null;
  joinState: JoinState | null;
  pending: PendingDevice[];
  devices: DeviceInfo[];
  /** Pairs to offer after joining; null when there is nothing to show. */
  mergePairs: MergePair[] | null;
  /** The next successful sync should offer the merge (after a join or recovery). */
  mergeDue: boolean;
  /** The next successful sync (after the merge) should check this device's CLIs. */
  setupDue: boolean;
  progress: { pushed: number; total: number } | null;
  /** When the last cycle succeeded (this session). */
  lastSync: number | null;
  /** Sync stopped: the data was wiped elsewhere or this device was removed. */
  stopped: "wiped" | "removed" | null;
  /** Sync stopped because the account has no Nexum Pro; it starts again when it does. */
  paused: boolean;
  clockSkew: boolean;
  busy: boolean;
};

/** The sync store's actions. */
export type SyncActions = {
  setDialogOpen(open: boolean): void;
  /** Settings → Sync and devices shown or hidden; showing it refreshes, like the dialog. */
  setPageOpen(open: boolean): void;
  /** Re-reads the status (and the device list when set up). */
  refresh(): Promise<void>;
  /** Signs in in the browser; `provider` skips the server's provider choice. */
  signIn(provider?: "github" | "google"): Promise<void>;
  /** Stops waiting for the browser, then re-reads the status (the exchange may have won). */
  cancelSignIn(): Promise<void>;
  /** Signs in with an emailed code; throws the API error (e.g. `sync.bad_code`). */
  emailSignIn(email: string, code: string): Promise<void>;
  signOut(): Promise<void>;
  /** Deletes the account on the server; the backend has already signed out here. Throws on failure. */
  deleteAccount(): Promise<void>;
  setup(): Promise<void>;
  /** Resolves false when the typed group is wrong. */
  confirmSetup(lastGroup: string): Promise<boolean>;
  join(): Promise<void>;
  pollJoin(): Promise<void>;
  finishJoin(): Promise<void>;
  loadPending(): Promise<void>;
  approve(id: string): Promise<void>;
  reject(id: string): Promise<void>;
  /** Resolves false when the key is wrong. */
  recover(text: string): Promise<boolean>;
  removeDevice(id: string): Promise<void>;
  /** Names device `id`; an empty name clears it. */
  renameDevice(id: string, name: string): Promise<void>;
  wipe(): Promise<void>;
  startAgain(): Promise<void>;
  loadMerge(): Promise<void>;
  /** After each successful sync: the merge first, then the new-device setup. */
  synced(): Promise<void>;
  merge(picks: MergePair[]): Promise<void>;
  /** Starts listening to engine events and polling; returns a stop function. */
  init(): () => void;
};

/** The state on start and in tests. */
export const initialSync: SyncState = {
  dialogOpen: false,
  pageOpen: false,
  status: null,
  checked: false,
  signingIn: null,
  signInNotice: null,
  recoveryKey: null,
  joinState: null,
  pending: [],
  devices: [],
  mergePairs: null,
  mergeDue: false,
  setupDue: false,
  progress: null,
  lastSync: null,
  stopped: null,
  paused: false,
  clockSkew: false,
  busy: false,
};

/** Error codes that stop sync; the dialog shows them instead of the error bar. */
const STOPPING: Record<string, SyncState["stopped"]> = {
  "sync.wiped": "wiped",
  "sync.removed": "removed",
};

export const useSync = create<SyncState & SyncActions>()((set, get) => {
  /** Counts sign-in attempts, so an older one ending late leaves a newer one alone. */
  let attempt = 0;
  /**
   * The account was deleted (here or elsewhere): the backend has already
   * forgotten it, so only this store and the profile reset; the gate then
   * shows the sign-in screen, with the notice unless the user chose it here.
   */
  const accountDeleted = async (notice = true) => {
    const s = get().status;
    // Signed out at once, so the gate never flashes the app before the refresh answers.
    const status = s && { ...s, signedIn: false, email: null, enabled: false, deviceReady: false };
    set({
      ...initialSync,
      status,
      checked: true,
      signInNotice: notice ? "sync.account_deleted" : null,
    });
    await useSettings.getState().loadProfile();
    await get().refresh();
  };
  /** Shows `e` where it belongs and returns its code. */
  const fail = (e: unknown): string => {
    const err = e as ApiError;
    const stop = STOPPING[err.code];
    if (err.code === "sync.account_deleted") void accountDeleted();
    // No Pro: Sync settings shows "paused", not an error.
    else if (err.code === "sync.pro_required") set({ paused: true });
    else if (stop) set({ stopped: stop });
    else useApp.setState({ error: err });
    return err.code;
  };
  /** Runs `f` with `busy` set; errors go to `fail`. */
  const busy = async <T>(f: () => Promise<T>): Promise<T | undefined> => {
    set({ busy: true });
    try {
      return await f();
    } catch (e) {
      fail(e);
      return undefined;
    } finally {
      set({ busy: false });
    }
  };
  /** After either sign-in: load the account's profile, then sync setup. */
  const signedIn = async (status: SyncStatus) => {
    set({ status });
    // The avatar and Profile switch to the synced name, email and photo.
    await useSettings.getState().loadProfile();
    await get().refresh();
    // The gate now shows the app; sync setup (or "Not now") comes first.
    if (!get().status?.deviceReady) set({ dialogOpen: true });
  };
  const ready = () => {
    const s = get().status;
    return !!s?.enabled && s.deviceReady && !get().stopped;
  };

  return {
    ...initialSync,

    setDialogOpen(dialogOpen) {
      set({ dialogOpen });
      if (dialogOpen) void get().refresh();
    },

    setPageOpen(pageOpen) {
      set({ pageOpen });
      if (pageOpen) void get().refresh();
    },

    async refresh() {
      try {
        const status = await api.syncStatus();
        set({ status });
        if (status.enabled && status.deviceReady && !get().stopped) {
          set({ devices: await api.syncDevices() });
          if (get().mergePairs === null) {
            const pairs = await api.syncMergeCandidates();
            if (pairs.length) set({ mergePairs: pairs });
          }
        }
      } catch (e) {
        fail(e);
      } finally {
        set({ checked: true });
      }
    },

    async signIn(provider) {
      const mine = ++attempt;
      set({ busy: true, signingIn: provider ?? null, signInNotice: null });
      try {
        const status = await api.syncSignIn({
          provider,
          approvedText: i18n.t("sync.result.approved"),
          closeText: i18n.t("sync.result.close"),
          refusedText: i18n.t("sync.result.refused"),
          retryText: i18n.t("sync.result.retry"),
        });
        if (mine !== attempt) return;
        await signedIn(status);
      } catch (e) {
        const code = (e as ApiError).code;
        // A cancel is the user's own choice: back to the buttons, no error.
        if (mine === attempt && code !== "sync.cancelled") set({ signInNotice: code });
      } finally {
        if (mine === attempt) set({ busy: false, signingIn: null });
      }
    },

    async emailSignIn(email, code) {
      await signedIn(await api.syncEmailSignIn(email, code));
    },

    async cancelSignIn() {
      // The buttons come back at once; the pending sign-in ends on its own.
      attempt++;
      set({ busy: false, signingIn: null });
      await api.syncSignInCancel().catch(fail);
      // A cancel that came after the browser answered may lose to the
      // exchange, whose late result is dropped: show the backend's real state.
      await get().refresh();
    },

    async signOut() {
      const done = await busy(async () => {
        await api.syncSignOut();
        return true;
      });
      set({
        ...initialSync,
        checked: true,
        dialogOpen: get().dialogOpen,
        pageOpen: get().pageOpen,
      });
      // The synced identity must not stay on screen after signing out.
      if (done) await useSettings.getState().loadProfile();
      await get().refresh();
    },

    async deleteAccount() {
      await api.syncDeleteAccount();
      // The backend already forgot tokens and keys: reset only, no syncSignOut, no notice.
      await accountDeleted(false);
    },

    async setup() {
      const key = await busy(api.syncSetup);
      if (key) set({ recoveryKey: key });
      await get().refresh();
    },

    async confirmSetup(lastGroup) {
      set({ busy: true });
      try {
        await api.syncSetupConfirm(lastGroup);
        set({ recoveryKey: null });
        await get().refresh();
        return true;
      } catch (e) {
        if ((e as ApiError).code === "sync.wrong_recovery_key") return false;
        fail(e);
        return false;
      } finally {
        set({ busy: false });
      }
    },

    async join() {
      await busy(api.syncJoinRequest);
      await get().pollJoin();
    },

    async pollJoin() {
      try {
        set({ joinState: await api.syncJoinPoll() });
      } catch (e) {
        fail(e);
      }
    },

    async finishJoin() {
      await busy(api.syncJoinFinish);
      set({ joinState: null, mergeDue: true, setupDue: true, stopped: null });
      await get().refresh();
    },

    async loadPending() {
      if (!ready()) return;
      try {
        set({ pending: await api.syncPending() });
      } catch (e) {
        // Signed out by a refused refresh: the gate shows, not the error bar.
        if ((e as ApiError).code === "sync.signed_out") void get().refresh();
        else fail(e);
      }
    },

    async approve(id) {
      await busy(() => api.syncApprove(id));
      set({ pending: get().pending.filter((p) => p.id !== id) });
      await get().refresh();
    },

    async reject(id) {
      await busy(() => api.syncReject(id));
      set({ pending: get().pending.filter((p) => p.id !== id) });
    },

    async recover(text) {
      set({ busy: true });
      try {
        await api.syncRecover(text);
        set({ mergeDue: true, setupDue: true, stopped: null });
        await get().refresh();
        return true;
      } catch (e) {
        if ((e as ApiError).code === "sync.wrong_recovery_key") return false;
        fail(e);
        return false;
      } finally {
        set({ busy: false });
      }
    },

    async renameDevice(id, name) {
      await busy(() => api.syncRenameDevice(id, name));
      await get().refresh();
    },

    async removeDevice(id) {
      await busy(() => api.syncRemoveDevice(id));
      await get().refresh();
    },

    async wipe() {
      await busy(api.syncWipe);
      set({ devices: [], lastSync: null, progress: null });
      await get().refresh();
    },

    async startAgain() {
      const key = await busy(api.syncStartAgain);
      if (key) set({ recoveryKey: key, stopped: null });
      await get().refresh();
    },

    async loadMerge() {
      try {
        const pairs = await api.syncMergeCandidates();
        set({ mergeDue: false });
        // Nothing to pair: finish the merge so this device's data uploads.
        if (pairs.length === 0) await api.syncMerge([]);
        // The open Settings section shows the merge itself; a dialog on top would repeat it.
        else set({ mergePairs: pairs, dialogOpen: get().dialogOpen || !get().pageOpen });
      } catch (e) {
        fail(e);
      }
    },

    async synced() {
      set({ lastSync: Date.now(), progress: null });
      if (get().mergeDue) await get().loadMerge();
      else if (get().setupDue) {
        set({ setupDue: false });
        await useSetup.getState().autoOpen();
      }
    },

    async merge(picks) {
      await busy(() => api.syncMerge(picks));
      set({ mergePairs: null });
      await useApp.getState().load();
    },

    init() {
      const unlisten = [
        listen<{ pushed: number; total: number }>("sync://progress", (e) =>
          set({ progress: e.payload.pushed >= e.payload.total ? null : e.payload }),
        ),
        listen("sync://warning", () => set({ clockSkew: true })),
        listen<ApiError>("sync://error", (e) => {
          // A refused refresh signed this computer out: re-read the status so
          // the gate shows the sign-in screen. Not the error bar. The engine
          // emits at most once per cycle, so this doesn't loop.
          if (e.payload.code === "sync.signed_out") void get().refresh();
          else fail(e.payload);
        }),
        listen("sync://changed", () => void useApp.getState().load()),
        listen("sync://synced", () => {
          set({ paused: false });
          void get().synced();
        }),
      ];
      let tick = 0;
      const timer = setInterval(() => {
        const js = get().joinState;
        if (js && js.step !== "rejected" && js.step !== "approved") void get().pollJoin();
        // Fast while someone is pairing, else every sixth tick (30 s).
        const active = get().dialogOpen || get().pageOpen || get().pending.length > 0;
        if (active || ++tick % 6 === 0) void get().loadPending();
      }, POLL_MS);
      // On start, a signed-in device checks its CLIs once.
      void get()
        .refresh()
        .then(() => (ready() ? useSetup.getState().autoOpen() : undefined));
      return () => {
        clearInterval(timer);
        for (const u of unlisten) void u.then((f) => f());
      };
    },
  };
});
