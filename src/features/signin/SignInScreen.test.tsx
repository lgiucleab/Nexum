/** Tests for the first-launch sign-in screen, with the API mocked. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  syncEmailSend: vi.fn(async () => undefined),
  syncEmailSignIn: vi.fn(),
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

/** Types `email` and asks for a code; resolves once the code step shows. */
async function askForCode(email = "me@example.com") {
  render(<SignInScreen />);
  fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: email } });
  fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
  await screen.findByRole("textbox", { name: "Sign-in code" });
}

test("email sign-in sends a code, then signs in with the typed code", async () => {
  api.syncEmailSignIn.mockImplementation(async () => ({ ...signedOut, signedIn: true }));
  await askForCode();
  expect(api.syncEmailSend).toHaveBeenCalledWith("me@example.com", "en");
  expect(screen.getByText(/me@example\.com/)).toBeTruthy();
  // Six digits sign in at once, without a button.
  fireEvent.change(screen.getByRole("textbox", { name: "Sign-in code" }), {
    target: { value: "12 34 56" },
  });
  await waitFor(() => expect(api.syncEmailSignIn).toHaveBeenCalledWith("me@example.com", "123456"));
});

test("a wrong code shows why and lets you type it again", async () => {
  api.syncEmailSignIn.mockRejectedValue({ code: "sync.bad_code", message: "" });
  await askForCode();
  fireEvent.change(screen.getByRole("textbox", { name: "Sign-in code" }), {
    target: { value: "000000" },
  });
  expect((await screen.findByRole("alert")).textContent).toBe(
    "That code isn't right. Check it and try again.",
  );
  expect((screen.getByRole("textbox", { name: "Sign-in code" }) as HTMLInputElement).value).toBe(
    "",
  );
});

test("Use another email goes back to the email field", async () => {
  await askForCode();
  fireEvent.click(screen.getByRole("button", { name: "Use another email" }));
  expect(screen.getByRole("textbox", { name: "Email" })).toBeTruthy();
});

test("the email button waits for something that looks like an address", () => {
  render(<SignInScreen />);
  const button = screen.getByRole("button", { name: "Continue with email" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: "Email" }), {
    target: { value: "me@x.io" },
  });
  expect(button.disabled).toBe(false);
});
