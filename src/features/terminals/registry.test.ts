/** Tests for the terminal registry: PTYs outlive the panes that show them. */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PtyMessage } from "../../lib/api";

/** PTY calls the registry made, recorded by the mocked API. */
const calls = { killed: [] as string[], resized: [] as string[] };

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    open(el: HTMLElement) {
      el.appendChild(document.createElement("canvas"));
    }
    write() {}
    focus() {}
    loadAddon() {}
    onData() {
      return { dispose() {} };
    }
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (m: PtyMessage) => void = () => {};
  },
}));
vi.mock("../../lib/api", () => ({
  ptyKill: async (id: string) => void calls.killed.push(id),
  ptyResize: async (id: string) => void calls.resized.push(id),
  ptyWrite: async () => {},
}));

const { terminals } = await import("./registry");

/** An opener that counts its calls and keeps the last channel. */
function opener() {
  const o = {
    opened: 0,
    channel: null as null | { onmessage: (m: PtyMessage) => void },
    open: async (_c: number, _r: number, ch: unknown) => {
      o.opened += 1;
      o.channel = ch as typeof o.channel;
      return `pty-${o.opened}`;
    },
  };
  return o;
}

beforeEach(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  calls.killed = [];
  calls.resized = [];
});
afterEach(async () => {
  await terminals.kill("terminal:a");
});

test("detach_and_attach_keep_the_pty", async () => {
  const o = opener();
  await terminals.start("terminal:a", o.open);
  const el1 = document.createElement("div");
  const el2 = document.createElement("div");
  terminals.attach("terminal:a", el1);
  expect(el1.querySelector("canvas")).not.toBeNull();
  terminals.detach("terminal:a");
  expect(el1.querySelector("canvas")).toBeNull();
  terminals.attach("terminal:a", el2);
  expect(el2.querySelector("canvas")).not.toBeNull();
  expect(o.opened).toBe(1);
  expect(calls.killed).toEqual([]);
  expect(terminals.isRunning("terminal:a")).toBe(true);
});

test("start twice opens one PTY", async () => {
  const o = opener();
  await Promise.all([terminals.start("terminal:a", o.open), terminals.start("terminal:a", o.open)]);
  expect(o.opened).toBe(1);
});

test("exit marks the key stopped and notifies", async () => {
  const o = opener();
  const seen: [string, boolean][] = [];
  const off = terminals.subscribe((k, r) => seen.push([k, r]));
  await terminals.start("terminal:a", o.open);
  o.channel!.onmessage({ kind: "exit", code: 0 });
  off();
  expect(terminals.isRunning("terminal:a")).toBe(false);
  expect(seen).toEqual([
    ["terminal:a", true],
    ["terminal:a", false],
  ]);
});

test("kill stops the PTY and forgets the key", async () => {
  const o = opener();
  await terminals.start("terminal:a", o.open);
  await terminals.kill("terminal:a");
  expect(calls.killed).toEqual(["pty-1"]);
  expect(terminals.isRunning("terminal:a")).toBe(false);
  await terminals.start("terminal:a", o.open);
  expect(o.opened).toBe(2);
});

test("a pane attached before the start shows the terminal once it starts", async () => {
  const o = opener();
  const el = document.createElement("div");
  terminals.attach("terminal:a", el);
  await terminals.start("terminal:a", o.open);
  expect(el.querySelector("canvas")).not.toBeNull();
});

test("a pane keeps showing a key that is killed and started again", async () => {
  const o = opener();
  const el = document.createElement("div");
  await terminals.start("terminal:a", o.open);
  terminals.attach("terminal:a", el);
  await terminals.kill("terminal:a");
  await terminals.start("terminal:a", o.open);
  expect(el.querySelectorAll("canvas")).toHaveLength(1);
});

test("watchers get the output as whole lines, even when a chunk splits a line or a character", async () => {
  const o = opener();
  const seen: [string, string][] = [];
  const off = terminals.watch((k, text) => seen.push([k, text]));
  await terminals.start("terminal:a", o.open);
  const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));
  const enc = (s: string) => [...new TextEncoder().encode(s)];
  // "➜" is three UTF-8 bytes; the first chunk ends after one of them.
  const all = enc("➜ http://localhost:5173/\nnext");
  o.channel!.onmessage({ kind: "data", data: b64(all.slice(0, 1)) });
  o.channel!.onmessage({ kind: "data", data: b64(all.slice(1, 14)) });
  expect(seen).toEqual([]);
  o.channel!.onmessage({ kind: "data", data: b64(all.slice(14)) });
  off();
  expect(seen).toEqual([["terminal:a", "➜ http://localhost:5173/\n"]]);
});
