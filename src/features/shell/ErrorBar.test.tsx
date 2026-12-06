/** Tests for the error strip. */
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../terminals/registry", () => ({
  terminals: { subscribe: () => () => {}, isRunning: () => false },
}));
const { useApp, initialState } = await import("../../stores/app");
const { ErrorBar } = await import("./ErrorBar");

beforeEach(() => useApp.setState(initialState));

test("a git failure shows git's own message", () => {
  useApp.setState({ error: { code: "git.failed", message: "fatal: invalid reference: HEAD" } });
  render(<ErrorBar />);
  expect(screen.getByText(/fatal: invalid reference: HEAD/)).toBeInTheDocument();
  expect(screen.queryByText(/Changes panel/)).toBeNull();
});
