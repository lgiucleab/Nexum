/** Tests for the connector catalogue and OpenCode's AI providers: each has its own logo and runs the CLI's own command. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

const calls: unknown[][] = [];
vi.mock("../../lib/api", () => ({
  marketTerminal: async (...args: unknown[]) => void calls.push(args),
}));
vi.mock("../../components/Terminal", async () => {
  const { useEffect } = await import("react");
  return {
    Terminal: ({ open }: { open: (c: number, r: number, ch: unknown) => Promise<string> }) => {
      useEffect(() => void open(80, 24, {}), [open]);
      return null;
    },
  };
});

await import("../../i18n");
const { ConnectorCatalog } = await import("./ConnectorCatalog");
const { ProvidersDialog } = await import("../accounts/ProvidersDialog");
const { KNOWN_CONNECTORS, KNOWN_PROVIDERS, providerLogo } = await import("./known");
const { knownService } = await import("./ServiceLogo");

/** An account of `client`. */
const account = (client: "claude" | "open_code") => ({
  id: "a1",
  client,
  name: "Work",
  color: "#fff",
  configDir: null,
  icon: null,
  createdAt: 1,
});

beforeEach(() => void (calls.length = 0));

test("every catalogue connector and provider has its own logo", () => {
  for (const c of KNOWN_CONNECTORS) expect(knownService(c.id), c.id).toBeDefined();
  for (const p of KNOWN_PROVIDERS) expect(providerLogo(p.id), p.id).toBeDefined();
});

test("Add runs the catalogue connector by id; an added one shows Added", async () => {
  const installed = [{ name: "github", kinds: { plugin: false, skill: false, connector: true } }];
  render(
    <ConnectorCatalog
      account={account("claude")}
      installed={installed as never}
      onDone={() => {}}
    />,
  );
  expect(screen.queryByRole("button", { name: "Add GitHub" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add Linear" }));
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].slice(0, 2)).toEqual(["a1", { kind: "addKnownConnector", id: "linear" }]);
});

test("an OpenCode provider's Sign in runs OpenCode's login for that provider", async () => {
  render(<ProvidersDialog account={account("open_code")} onClose={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Sign in to OpenRouter" }));
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].slice(0, 2)).toEqual(["a1", { kind: "providerLogin", id: "openrouter" }]);
});
