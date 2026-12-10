/** Tests for Settings → Phone: turning phone control on and off, and pairing. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import en from "../../i18n/en.json";
import type { PhoneStatus } from "../../lib/api";

const off: PhoneStatus = { enabled: false, signedIn: true, link: null, qrSvg: null, phones: [] };
const on: PhoneStatus = {
  enabled: true,
  signedIn: true,
  link: "https://x/m/#k",
  qrSvg: "<svg></svg>",
  phones: [{ name: "iPhone · Safari", connected: true }],
};
const api = {
  phoneStatus: vi.fn(async () => off),
  phoneEnable: vi.fn(async () => on),
  phoneDisable: vi.fn(async () => off),
};
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<object>()), ...api }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
const openSync = vi.fn();
vi.mock("../../stores/sync", () => ({
  useSync: { getState: () => ({ setDialogOpen: openSync }) },
}));

const { PhoneDialog } = await import("./PhoneDialog");

beforeEach(() => vi.clearAllMocks());

test("off shows the switch only", async () => {
  render(<PhoneDialog onClose={() => {}} />);
  const sw = await screen.findByRole("switch", { name: en.phone.allow });
  expect(sw).toHaveAttribute("aria-checked", "false");
  expect(screen.queryByRole("img", { name: en.phone.qr })).toBeNull();
});

test("turning on shows the QR and the phones", async () => {
  render(<PhoneDialog onClose={() => {}} />);
  await userEvent.click(await screen.findByRole("switch", { name: en.phone.allow }));
  expect(api.phoneEnable).toHaveBeenCalled();
  expect(await screen.findByRole("img", { name: en.phone.qr })).toBeInTheDocument();
  expect(screen.getByText("iPhone · Safari")).toBeInTheDocument();
  expect(screen.getByText(en.phone.connected)).toBeInTheDocument();
});

test("a phone that goes quiet stops showing as connected", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  api.phoneStatus.mockResolvedValueOnce(on);
  render(<PhoneDialog onClose={() => {}} />);
  expect(await screen.findByText(en.phone.connected)).toBeInTheDocument();
  // No event says a phone left: the open dialog looks again by itself.
  api.phoneStatus.mockResolvedValueOnce({
    ...on,
    phones: [{ name: "iPhone · Safari", connected: false }],
  });
  await vi.advanceTimersByTimeAsync(16_000);
  expect(await screen.findByText(en.phone.notConnected)).toBeInTheDocument();
  vi.useRealTimers();
});

test("forget asks the backend to pair again", async () => {
  api.phoneStatus.mockResolvedValueOnce(on);
  render(<PhoneDialog onClose={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: en.phone.forget }));
  await waitFor(() => expect(api.phoneEnable).toHaveBeenCalled());
  expect(api.phoneDisable).toHaveBeenCalled();
});

test("not signed in offers sign-in", async () => {
  api.phoneStatus.mockResolvedValueOnce({ ...off, signedIn: false });
  const onClose = vi.fn();
  render(<PhoneDialog onClose={onClose} />);
  await userEvent.click(await screen.findByRole("button", { name: en.phone.signIn }));
  expect(openSync).toHaveBeenCalledWith(true);
  expect(onClose).toHaveBeenCalled();
  expect(screen.queryByRole("switch")).toBeNull();
});
