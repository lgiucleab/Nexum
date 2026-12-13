/** Tests for the chat header's "project / title" breadcrumb. */
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import "../../i18n";
import en from "../../i18n/en.json";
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
  expect(text.indexOf("nexum")).toBeLessThan(text.indexOf("/"));
  expect(text.indexOf("/")).toBeLessThan(text.indexOf("Fix sign-in gate"));
  expect(screen.getByText("work")).toBeTruthy();
  expect(header.lastElementChild!.contains(screen.getByTestId("switch"))).toBe(true);
});

test("no project means no separator, and long names truncate", () => {
  const { container } = setup("", "A very long title");
  expect(container.querySelector("header")!.textContent).not.toContain("/");
  expect(screen.getByText("A very long title").className).toContain("truncate");
});

test("the panel toggle comes right after the view switch", () => {
  useApp.setState({ ...initialState, activeProject: "p1" });
  setup("nexum");
  expect(screen.getByTestId("switch").nextElementSibling).toBe(
    screen.getByRole("button", { name: en.changes.togglePanel }),
  );
});
