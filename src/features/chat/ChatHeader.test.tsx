/** Tests for the chat header's "project / title" breadcrumb. */
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import "../../i18n";
import { initialState, useApp } from "../../stores/app";
import { TooltipProvider } from "../../components/ui/tooltip";
import type { Account } from "../../lib/api";
import { ChatHeader } from "./ChatHeader";

const account = { id: "a", name: "work", client: "claude", color: "#fff" } as unknown as Account;

/** Renders the header with a marker standing in for the view switch. */
const setup = (projectName: string, title = "Fix sign-in gate") =>
  render(
    <TooltipProvider>
      <ChatHeader
        client="claude"
        projectName={projectName}
        title={title}
        account={account}
        branch={null}
        viewSwitch={<div data-testid="switch" />}
      />
    </TooltipProvider>,
  );

test("header shows project / title with the switch on the right", () => {
  const { container } = setup("nexum");
  const header = container.querySelector("header")!;
  const text = header.textContent!;
  const crumbs = [...header.querySelectorAll("ol > li")].map((li) => li.textContent);
  expect(crumbs).toEqual(["nexum", "Fix sign-in gate"]);
  expect(text.indexOf("nexum")).toBeLessThan(text.indexOf("Fix sign-in gate"));
  expect(screen.getByText("work")).toBeTruthy();
  expect(header.lastElementChild!.contains(screen.getByTestId("switch"))).toBe(true);
});

test("no project means a single crumb, and long names truncate", () => {
  const { container } = setup("", "A very long title");
  expect(container.querySelectorAll("header ol > li")).toHaveLength(1);
  expect(screen.getByText("A very long title").className).toContain("truncate");
});

test("the header keeps its right end clear for the fixed panel button only while the panel is hidden", () => {
  useApp.setState({ ...initialState, activeProject: "p1", rightPanel: false });
  const { unmount } = setup("nexum");
  expect(screen.getByRole("banner")).toHaveClass("pr-[calc(var(--wc)+3rem)]");
  unmount();
  useApp.setState({ rightPanel: true });
  setup("nexum");
  expect(screen.getByRole("banner")).not.toHaveClass("pr-[calc(var(--wc)+3rem)]");
});
