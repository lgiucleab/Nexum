/** Tests for ClientBadge: real logos, no letters. */
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { ClientBadge } from "./ClientBadge";

test("renders the claude logo, not a letter", () => {
  const { container } = render(<ClientBadge client="claude" />);
  expect(screen.queryByText("C")).toBeNull();
  expect(container.querySelector("img")?.getAttribute("src")).toContain("claude");
});

test("opencode uses currentColor", () => {
  const { container } = render(<ClientBadge client="open_code" />);
  expect(container.querySelector('svg [fill="currentColor"]')).not.toBeNull();
});
