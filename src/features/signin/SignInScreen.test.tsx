/** Tests for the first-launch sign-in screen, with the API mocked. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { SyncStatus } from "../../lib/api";
import "../../i18n";

const signedOut: SyncStatus = {
  configured: true,
  signedIn: false,
  email: null,
  enabled: false,
  deviceReady: false,
  accountHasData: null,
  syncUrl: "https://sync.example.dev",
};

/** Settles the pending sign-in: `undefined` keeps it waiting. */
let finish: ((r: { ok: SyncStatus } | { err: unknown }) => void) | undefined;

const api = vi.hoisted(() => ({
  syncSignIn: vi.fn(),
  syncSignInCancel: vi.fn(async () => undefined),
  syncStatus: vi.fn(),
  syncDevices: vi.fn(async () => []),
  syncMergeCandidates: vi.fn(async () => []),
  profileGet: vi.fn(async () => null),
  openLink: vi.fn(async () => undefined),
}));
vi.mock("../../lib/api", () => api);
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const { useSync, initialSync } = await import("../../stores/sync");
const { SignInScreen } = await import("./SignInScreen");

beforeEach(() => {
  vi.clearAllMocks();
  api.syncStatus.mockImplementation(async () => signedOut);
  api.syncSignIn.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        finish = (r) => ("ok" in r ? resolve(r.ok) : reject(r.err));
      }),
  );
  useSync.setState({ ...initialSync, status: signedOut });
});

test("GitHub button signs in with github", () => {
  render(<SignInScreen />);
  fireEvent.click(screen.getByRole("button", { name: "Continue with GitHub" }));
  expect(api.syncSignIn).toHaveBeenCalledWith(expect.objectContaining({ provider: "github" }));
});

test("Google button signs in with google", () => {
  render(<SignInScreen />);
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  expect(api.syncSignIn).toHaveBeenCalledWith(expect.objectContaining({ provider: "google" }));
});

test("waiting state shows the provider and Cancel cancels", async () => {
  render(<SignInScreen />);
  fireEvent.click(screen.getByRole("button", { name: "Continue with GitHub" }));
  expect(await screen.findByText("Finish signing in in your browser")).toBeInTheDocument();
  expect(screen.getByText(/We opened a page for GitHub/)).toBeInTheDocument();
  expect(screen.getByLabelText("Waiting for your browser")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Continue with GitHub" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(api.syncSignInCancel).toHaveBeenCalled();
  await act(async () => finish?.({ err: { code: "sync.cancelled", message: "" } }));
  expect(screen.getByRole("button", { name: "Continue with GitHub" })).toBeInTheDocument();
  // A cancel is the user's choice, not an error.
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a refused sign-in shows the error above the buttons", async () => {
  render(<SignInScreen />);
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  await act(async () => finish?.({ err: { code: "sync.sign_in_failed", message: "" } }));
  expect(screen.getByRole("alert")).toHaveTextContent("Sign-in didn't finish. Try again.");
  expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
});

test("privacy link opens the sync server's /privacy", () => {
  render(<SignInScreen />);
  fireEvent.click(screen.getByRole("button", { name: "Privacy Policy" }));
  expect(api.openLink).toHaveBeenCalledWith("https://sync.example.dev/privacy");
});

test("a sign-in on a device that isn't set up opens the sync dialog", async () => {
  render(<SignInScreen />);
  fireEvent.click(screen.getByRole("button", { name: "Continue with GitHub" }));
  const signedIn = { ...signedOut, signedIn: true, enabled: true };
  api.syncStatus.mockImplementation(async () => signedIn);
  await act(async () => finish?.({ ok: signedIn }));
  expect(useSync.getState().dialogOpen).toBe(true);
});
