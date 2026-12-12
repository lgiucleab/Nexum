/** Tests for the project heading's diff counts. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

let editors: { id: string; name: string }[] = [];
let editorsGate: Promise<void> = Promise.resolve();
const openInEditor = vi.fn<(id: string, editor: string) => Promise<void>>();
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<object>()),
  listEditors: async () => {
    await editorsGate;
    return editors;
  },
  openInEditor: (id: string, editor: string) => openInEditor(id, editor),
}));
vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { ProjectGroup } = await import("./ProjectGroup");
const { forgetEditors } = await import("./OpenInEditor");

const project = { id: "p1", name: "nexum", path: "/p", createdAt: 1 };
const group = () => (
  <ProjectGroup project={project} drafting={false} onNewSession={() => {}}>
    {null}
  </ProjectGroup>
);

beforeEach(() => {
  useApp.setState(initialState);
  forgetEditors();
  localStorage.clear();
  editors = [];
  editorsGate = Promise.resolve();
  openInEditor.mockReset();
  openInEditor.mockResolvedValue(undefined);
});

test("project heading shows diff counts or clean", () => {
  useApp.setState({ counts: { p1: { added: 42, removed: 7, untracked: 1 } } });
  const { unmount } = render(group());
  expect(screen.getByText("+42")).toHaveClass("text-green");
  expect(screen.getByText("−7")).toHaveClass("text-red");
  unmount();
  useApp.setState({ counts: { p1: { added: 0, removed: 0, untracked: 0 } } });
  const second = render(group());
  expect(screen.getByText("clean")).toBeInTheDocument();
  second.unmount();
  useApp.setState({ counts: { p1: null } });
  render(group());
  expect(screen.queryByText("clean")).toBeNull();
  expect(screen.queryByText(/^\+/)).toBeNull();
});

test("project_without_path_shows_choose_folder", () => {
  const chooseFolder = vi.fn(async () => {});
  useApp.setState({ chooseFolder });
  render(
    <ProjectGroup project={{ ...project, path: null }} drafting={false} onNewSession={() => {}}>
      {null}
    </ProjectGroup>,
  );
  expect(screen.getByText(/Not on this device/)).toBeInTheDocument();
  // No folder here, so no new session yet.
  expect(screen.queryByRole("button", { name: /New session/ })).toBeNull();
  screen.getByRole("button", { name: "Choose folder…" }).click();
  expect(chooseFolder).toHaveBeenCalledWith("p1");
});

/** Right-clicks the project heading. */
const rightClick = () => fireEvent.contextMenu(screen.getByText("nexum"));

test("right-click shows Open in Cursor", async () => {
  editors = [
    { id: "cursor", name: "Cursor" },
    { id: "zed", name: "Zed" },
  ];
  render(group());
  // Let the editor list load before the menu opens.
  await screen.findByTitle("/p");
  await act(async () => {});
  rightClick();
  fireEvent.click(await screen.findByText("Open in Cursor"));
  expect(openInEditor).toHaveBeenCalledWith("p1", "cursor");
});

test("no editor shows a disabled item", async () => {
  render(group());
  await act(async () => {});
  rightClick();
  const item = await screen.findByText("No code editor found");
  expect(item).toHaveAttribute("data-disabled");
});

test("open failure reaches the error bar", async () => {
  editors = [{ id: "cursor", name: "Cursor" }];
  const error = { code: "editor.failed", message: "x" };
  openInEditor.mockRejectedValue(error);
  render(group());
  await act(async () => {});
  rightClick();
  fireEvent.click(await screen.findByText("Open in Cursor"));
  await waitFor(() => expect(useApp.getState().error).toEqual(error));
});

test("the menu never says no editor before the list has loaded", async () => {
  editors = [{ id: "cursor", name: "Cursor" }];
  let release = () => {};
  editorsGate = new Promise<void>((r) => (release = r));
  render(group());
  rightClick();
  await screen.findByRole("menu");
  expect(screen.queryByText("No code editor found")).toBeNull();
  release();
  expect(await screen.findByText("Open in Cursor")).toBeInTheDocument();
});
