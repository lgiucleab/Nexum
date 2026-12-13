/** Tests for the right panel: "Open diff" lands on the Changes tab. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";

vi.mock("./AgentTab", () => ({ AgentTab: () => null }));
vi.mock("./ChangesTab", () => ({ ChangesTab: () => null }));
vi.mock("./FilesTab", () => ({ FilesTab: () => null }));
const { useApp, initialState } = await import("../../stores/app");
const { RightPanel } = await import("./RightPanel");

test("showChanges selects the Changes tab even when the panel is open on another", () => {
  useApp.setState({ ...initialState, activeProject: "p1", rightPanel: true });
  render(<RightPanel />);
  fireEvent.click(screen.getByRole("tab", { name: en.changes.files }));
  expect(screen.getByRole("tab", { name: en.changes.files })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  act(() => useApp.getState().showChanges());
  expect(screen.getByRole("tab", { name: en.changes.changes })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("showChanges opens a closed panel", () => {
  useApp.setState({ ...initialState, activeProject: "p1", rightPanel: false });
  render(<RightPanel />);
  expect(screen.queryByRole("tablist")).toBeNull();
  act(() => useApp.getState().showChanges());
  expect(screen.getByRole("tab", { name: en.changes.changes })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});
