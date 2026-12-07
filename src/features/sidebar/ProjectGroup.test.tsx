/** Tests for the project heading's diff counts. */
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { ProjectGroup } = await import("./ProjectGroup");

const project = { id: "p1", name: "nexum", path: "/p", createdAt: 1 };
const group = () => (
  <ProjectGroup project={project} drafting={false} onNewSession={() => {}}>
    {null}
  </ProjectGroup>
);

beforeEach(() => useApp.setState(initialState));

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
