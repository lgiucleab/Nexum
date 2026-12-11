/** Tests for the layout dropdown. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";

const { useApp, initialState, activeLayout } = await import("../../stores/app");
const { LayoutSwitch } = await import("./LayoutSwitch");
const { project } = await import("./testing");

beforeEach(() => useApp.setState({ ...initialState, projects: [project], activeProject: "p1" }));

test("picks a layout from the dropdown", async () => {
  render(<LayoutSwitch />);
  const button = screen.getByRole("button", { name: /1 pane/ });
  fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: /2 × 2 grid/ }));
  expect(activeLayout(useApp.getState()).kind).toBe("grid");
  expect(screen.getByRole("button", { name: /2 × 2 grid/ })).toBeInTheDocument();
});
