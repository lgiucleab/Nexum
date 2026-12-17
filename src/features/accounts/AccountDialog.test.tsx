/** Tests for the add-account dialog: the provider picker. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import "../../i18n";
import type { Account, ClientKind } from "../../lib/api";
import { useApp } from "../../stores/app";
import { AccountDialog } from "./AccountDialog";

const added: unknown[][] = [];

beforeEach(() => {
  added.length = 0;
  useApp.setState({
    accounts: [],
    addAccount: async (client: ClientKind, name: string, color: string, useDefault: boolean) => {
      added.push([client, name, color, useDefault]);
      return {
        id: "n1",
        client,
        name,
        color,
        configDir: null,
        icon: null,
        createdAt: 1,
      } as Account;
    },
  });
});

test("offers all four providers and sends the chosen one", async () => {
  const onAdded = vi.fn();
  render(<AccountDialog open editing={null} onOpenChange={() => {}} onAdded={onAdded} />);
  for (const name of ["Claude", "Codex", "Gemini", "OpenCode"])
    expect(screen.getByRole("radio", { name })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Work" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await vi.waitFor(() => expect(onAdded).toHaveBeenCalled());
  expect(added[0][0]).toBe("codex");
});

test("the client prop presets the provider", async () => {
  render(
    <AccountDialog
      open
      editing={null}
      client="gemini"
      onOpenChange={() => {}}
      onAdded={() => {}}
    />,
  );
  expect(screen.getByRole("radio", { name: "Gemini" })).toHaveAttribute("aria-checked", "true");
});

test("editing saves the picked icon, and Aa clears it", async () => {
  const saved: unknown[][] = [];
  useApp.setState({
    updateAccount: async (...args: unknown[]) => {
      saved.push(args);
    },
  });
  const editing: Account = {
    id: "a1",
    client: "claude",
    name: "Work",
    color: "#d97757",
    configDir: null,
    icon: "★",
    createdAt: 1,
  };
  const { unmount } = render(
    <AccountDialog open editing={editing} onOpenChange={() => {}} onAdded={() => {}} />,
  );
  expect(screen.getByRole("radio", { name: "★" })).toHaveAttribute("aria-checked", "true");
  fireEvent.click(screen.getByRole("radio", { name: "◆" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual(["a1", "Work", "#d97757", "◆"]);
  unmount();
  render(<AccountDialog open editing={editing} onOpenChange={() => {}} onAdded={() => {}} />);
  fireEvent.click(screen.getByRole("radio", { name: "Initial" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(saved).toHaveLength(2));
  expect(saved[1][3]).toBeNull();
});

test("each provider shows its logo, and OpenCode is explained as bring-your-own API key", () => {
  render(<AccountDialog open editing={null} onOpenChange={() => {}} onAdded={() => {}} />);
  for (const name of ["Claude", "Codex", "Gemini", "OpenCode"])
    expect(screen.getByRole("radio", { name }).querySelector("img, svg")).not.toBeNull();
  expect(screen.queryByText(/your own API key/i)).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "OpenCode" }));
  expect(screen.getByText(/your own API key/i)).toBeInTheDocument();
});
