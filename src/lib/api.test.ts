/** Tests for the typed backend API wrapper. */
import { beforeEach, expect, test, vi } from "vitest";
import en from "../i18n/en.json";
import es from "../i18n/es.json";

const invoke = vi.fn();
/** What the mocked `invoke` does; a plain function so rejections stay ordinary promises. */
let reply: () => Promise<unknown> = async () => undefined;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => {
    invoke(...args);
    return reply();
  },
  Channel: class {},
}));

const api = await import("./api");

beforeEach(() => {
  invoke.mockReset();
  reply = async () => undefined;
});

test("accountsAdd sends camelCase args", async () => {
  await api.accountsAdd("claude", "Work", "#d97757", true);
  expect(invoke).toHaveBeenCalledWith("accounts_add", {
    client: "claude",
    name: "Work",
    color: "#d97757",
    useDefaultLogin: true,
  });
});

test("api errors keep their code", async () => {
  reply = async () => {
    throw { code: "cli.missing", message: "Claude CLI not found" };
  };
  const err = await api.accountsList().catch((e: unknown) => e);
  expect(err).toEqual({ code: "cli.missing", message: "Claude CLI not found" });
});

test("a non-API rejection becomes an ApiError", async () => {
  reply = async () => {
    throw "boom";
  };
  const err = await api.projectsList().catch((e: unknown) => e);
  expect(err).toEqual({ code: "unknown", message: "boom" });
});

test("every backend error code has en and es text", () => {
  /** Reads `errors.<code>` from a translation file. */
  const lookup = (file: object, code: string) =>
    code
      .split(".")
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown>)?.[part],
        (file as { errors: object }).errors,
      );
  for (const code of [...api.ERROR_CODES, "unknown"]) {
    expect(lookup(en, code), `en ${code}`).toBeTypeOf("string");
    expect(lookup(es, code), `es ${code}`).toBeTypeOf("string");
  }
});

test("usageLatest and sessionsSetOptions send camelCase args", async () => {
  await api.usageLatest("a1");
  expect(invoke).toHaveBeenCalledWith("usage_latest", { accountId: "a1" });
  await api.sessionsSetOptions("s1", "opus", "high", "plan");
  expect(invoke).toHaveBeenCalledWith("sessions_set_options", {
    id: "s1",
    model: "opus",
    effort: "high",
    permissionMode: "plan",
  });
});
