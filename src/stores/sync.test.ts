/** Tests for the sync store's sign-in and sign-out, with the API mocked. */
import { beforeEach, expect, test, vi } from "vitest";
import type { Profile } from "../lib/api";

/** What `profileGet` answers next. */
let profile: Profile;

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
    signedIn: false,
    enabled: false,
    deviceReady: false,
  }),
  profileGet: async () => profile,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const { useSync, initialSync } = await import("./sync");
const { useSettings } = await import("./settings");

const signedOut: Profile = {
  name: "Ana",
  email: null,
  photo: null,
  source: "own",
  needsSignInAgain: false,
};
const signedIn: Profile = {
  name: "Ana B",
  email: "ana@example.com",
  photo: "data:image/png;base64,AA==",
  source: "sync",
  needsSignInAgain: false,
};

beforeEach(() => useSync.setState(initialSync));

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
