/** Tests for the sync store's sign-in and sign-out, with the API mocked. */
import { beforeEach, expect, test, vi } from "vitest";
import type { Profile, SyncStatus } from "../lib/api";

/** What `profileGet` answers next. */
let profile: Profile;
/** Whether `syncStatus` answers signed in. */
let backendSignedIn = false;
/** The engine event handlers `init` registered, by event name. */
const listeners: Record<string, (e: { payload: unknown }) => void> = {};

vi.mock("../lib/api", () => ({
  syncSignIn: async () => ({
    configured: true,
    signedIn: true,
    enabled: false,
    deviceReady: false,
  }),
  syncSignOut: async () => undefined,
  syncStatus: async () => ({
    configured: true,
    signedIn: backendSignedIn,
    enabled: backendSignedIn,
    deviceReady: false,
  }),
  syncSignInCancel: async () => undefined,
  syncPending: async () => {
    throw { code: "sync.signed_out", message: "signed out" };
  },
  profileGet: async () => profile,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, f: (e: { payload: unknown }) => void) => {
    listeners[name] = f;
    return () => {};
  },
}));

const { useSync, initialSync } = await import("./sync");
const { useSettings } = await import("./settings");
const { useApp } = await import("./app");

const signedOut: Profile = {
  name: "Ana",
  alias: null,
  email: null,
  photo: null,
  source: "own",
  needsSignInAgain: false,
};
const signedIn: Profile = {
  name: "Ana B",
  alias: null,
  email: "ana@example.com",
  photo: "data:image/png;base64,AA==",
  source: "sync",
  needsSignInAgain: false,
};

beforeEach(() => {
  backendSignedIn = false;
  useSync.setState(initialSync);
});

test("sign-in reloads the profile so the avatar shows the synced identity", async () => {
  useSettings.setState({ profile: signedOut });
  profile = signedIn;
  await useSync.getState().signIn();
  expect(useSettings.getState().profile).toEqual(signedIn);
});

test("sign-out reloads the profile so the old identity is not left on screen", async () => {
  useSettings.setState({ profile: signedIn });
  profile = signedOut;
  await useSync.getState().signOut();
  expect(useSettings.getState().profile).toEqual(signedOut);
});

test("a sync.signed_out event refreshes and shows the gate", async () => {
  backendSignedIn = true;
  const stop = useSync.getState().init();
  await vi.waitFor(() => expect(useSync.getState().status?.signedIn).toBe(true));
  await vi.waitFor(() => expect(listeners["sync://error"]).toBeDefined());
  // The engine's refresh was refused: the backend is signed out now.
  backendSignedIn = false;
  listeners["sync://error"]({ payload: { code: "sync.signed_out" } });
  await vi.waitFor(() => expect(useSync.getState().status?.signedIn).toBe(false));
  stop();
});

test("cancel after the browser answered re-reads the sign-in state", async () => {
  // The exchange finished just before the cancel reached the backend.
  backendSignedIn = true;
  useSync.setState({
    checked: true,
    signingIn: "github",
    busy: true,
    status: { configured: true, signedIn: false, enabled: false, deviceReady: false } as SyncStatus,
  });
  await useSync.getState().cancelSignIn();
  expect(useSync.getState().status?.signedIn).toBe(true);
  expect(useSync.getState().signingIn).toBeNull();
});

test("a refused pending check shows the gate, not the error bar", async () => {
  useApp.setState({ error: null });
  useSync.setState({
    checked: true,
    status: { configured: true, signedIn: true, enabled: true, deviceReady: true } as SyncStatus,
  });
  await useSync.getState().loadPending();
  await vi.waitFor(() => expect(useSync.getState().status?.signedIn).toBe(false));
  expect(useApp.getState().error).toBeNull();
});
