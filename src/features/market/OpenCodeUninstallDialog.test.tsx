/** Tests for the OpenCode uninstall steps: the package is forgotten only on confirmation. */
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

const calls: Record<string, unknown[][]> = {};
vi.mock("../../lib/api", () => ({
  marketForget: async (...args: unknown[]) => void (calls.marketForget ??= []).push(args),
  marketOpenOpencodeConfig: async (...args: unknown[]) =>
    void (calls.marketOpenOpencodeConfig ??= []).push(args),
}));

await import("../../i18n");
const { OpenCodeUninstallDialog } = await import("./OpenCodeUninstallDialog");

test("opencode uninstall forgets only after confirmation", async () => {
  const onDone = vi.fn();
  render(<OpenCodeUninstallDialog accountId="o1" pkg="opencode-tool" onClose={onDone} />);
  expect(screen.getByText("opencode-tool")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open config file" }));
  await vi.waitFor(() => expect(calls.marketOpenOpencodeConfig).toEqual([["o1"]]));
  expect(calls.marketForget).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "I removed it" }));
  await vi.waitFor(() => expect(calls.marketForget).toEqual([["o1", "opencode-tool"]]));
  await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
});
