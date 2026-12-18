/** Tests for in-app updates: the check, the banner and restarting into the new version. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";

const check = vi.fn();
const relaunch = vi.fn(async () => {});
const openLink = vi.fn<(url: string) => Promise<void>>(async () => {});
vi.mock("@tauri-apps/plugin-updater", () => ({ check: () => check() }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: () => relaunch() }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  openLink: (url: string) => openLink(url),
}));

const { useApp, initialState } = await import("../../stores/app");
const { useUpdates, initialUpdates } = await import("./store");
const { UpdateBanner } = await import("./UpdateBanner");

/** An update the mocked updater finds; `install` resolves unless told to fail. */
function found(version = "0.2.0", fail = false) {
  const download = vi.fn(async () => {});
  const install = vi.fn(async () => {
    if (fail) throw new Error("dpkg failed");
  });
  check.mockResolvedValue({ version, download, install });
  return install;
}

beforeEach(() => {
  check.mockReset();
  relaunch.mockClear();
  openLink.mockClear();
  useApp.setState({ ...initialState });
  useUpdates.setState(initialUpdates);
});

test("shows the found version and restarts after installing", async () => {
  const install = found();
  render(<UpdateBanner />);
  await act(() => useUpdates.getState().checkNow(false));
  expect(screen.getByText("NexumAI Studio 0.2.0 is ready")).toBeInTheDocument();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Restart to update" })));
  expect(install).toHaveBeenCalled();
  expect(relaunch).toHaveBeenCalled();
});

test("asks before restarting over a running session", async () => {
  const install = found();
  useApp.setState({
    sessions: { p1: [{ id: "s1", status: "running" } as never] },
  });
  render(<UpdateBanner />);
  await act(() => useUpdates.getState().checkNow(false));
  fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
  expect(
    screen.getByText("Restarting stops running sessions and terminals. Restart anyway?"),
  ).toBeInTheDocument();
  expect(install).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Restart" })));
  expect(install).toHaveBeenCalled();
});

test("a failed install shows the error and a download link", async () => {
  found("0.2.0", true);
  render(<UpdateBanner />);
  await act(() => useUpdates.getState().checkNow(false));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Restart to update" })));
  expect(relaunch).not.toHaveBeenCalled();
  expect(useApp.getState().error?.code).toBe("update.failed");
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  expect(openLink).toHaveBeenCalledWith("https://github.com/lgiucleab/Nexum/releases/latest");
});

test("a failed startup check stays silent", async () => {
  check.mockRejectedValue(new Error("offline"));
  await useUpdates.getState().checkNow(false);
  expect(useApp.getState().error).toBeNull();
});

test("a failed manual check shows the error", async () => {
  check.mockRejectedValue(new Error("offline"));
  await useUpdates.getState().checkNow(true);
  expect(useApp.getState().error?.code).toBe("update.failed");
});

test("a manual check with nothing new says up to date", async () => {
  check.mockResolvedValue(null);
  render(<UpdateBanner />);
  await act(() => useUpdates.getState().checkNow(true));
  expect(screen.getByText("NexumAI Studio is up to date")).toBeInTheDocument();
});

test("a manual check shows a dismissed update again", async () => {
  found();
  render(<UpdateBanner />);
  await act(() => useUpdates.getState().checkNow(false));
  fireEvent.click(screen.getByRole("button", { name: "Later" }));
  expect(screen.queryByText("NexumAI Studio 0.2.0 is ready")).toBeNull();
  await act(() => useUpdates.getState().checkNow(true));
  expect(screen.getByText("NexumAI Studio 0.2.0 is ready")).toBeInTheDocument();
});

test("asks before restarting over a running CLI view, terminal or command", async () => {
  const install = found();
  useApp.setState({ running: { "cli:s1": true } });
  render(<UpdateBanner />);
  await act(() => useUpdates.getState().checkNow(false));
  fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
  expect(
    screen.getByText("Restarting stops running sessions and terminals. Restart anyway?"),
  ).toBeInTheDocument();
  expect(install).not.toHaveBeenCalled();
});

test("after a failed install the banner says so and can be dismissed", async () => {
  found("0.2.0", true);
  useApp.setState({ running: { "terminal:t1": true } });
  render(<UpdateBanner />);
  await act(() => useUpdates.getState().checkNow(false));
  fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Restart" })));
  expect(screen.getByText("Couldn't install the update")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Later" }));
  expect(screen.queryByText("Couldn't install the update")).toBeNull();
});

test("at startup an update installs and restarts by itself when nothing runs", async () => {
  const install = found("0.3.0");
  await useUpdates.getState().autoUpdate();
  expect(install).toHaveBeenCalled();
  expect(relaunch).toHaveBeenCalled();
});

test("at startup an update waits for a click while a session runs", async () => {
  const install = found("0.3.0");
  useApp.setState({ running: { "cli:s1": true } });
  render(<UpdateBanner />);
  await act(() => useUpdates.getState().autoUpdate());
  expect(install).not.toHaveBeenCalled();
  expect(screen.getByText("NexumAI Studio 0.3.0 is ready")).toBeInTheDocument();
});

test("an automatic update stops before installing if work started during the download", async () => {
  const install = found("0.3.0");
  check.mockResolvedValue({
    version: "0.3.0",
    install,
    download: vi.fn(async () => useApp.setState({ running: { "terminal:t1": true } })),
  });
  render(<UpdateBanner />);
  await act(() => useUpdates.getState().autoUpdate());
  expect(install).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
  expect(screen.getByText("NexumAI Studio 0.3.0 is ready")).toBeInTheDocument();
});
