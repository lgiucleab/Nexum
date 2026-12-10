/** Tests for the phone's frame crypto: it must agree with the desktop (Rust) exactly. */
import { expect, test } from "vitest";
import vector from "../../src-tauri/tests/fixtures/relay/vector.json";
import { Relay, keyFromFragment } from "./relay";

test("opens the desktop's fixture frame", async () => {
  const r = await Relay.fromKey(vector.key);
  expect(r?.channel).toBe(vector.channel);
  // The fixture is a phone→desktop frame: open it as the desktop would.
  expect(await r!.open(vector.frame, "p", vector.now)).toEqual(vector.message);
});

test("sealed frames open once, only in their direction", async () => {
  const r = (await Relay.fromKey(vector.key))!;
  const f = await r.seal({ type: "sessions" }, "p", 1000);
  expect(await r.open(f, "d", 1000)).toBeNull();
  expect(await r.open(f, "p", 1000)).toEqual({ type: "sessions" });
  expect(await r.open(f, "p", 1000)).toBeNull();
  const old = await r.seal({ type: "x" }, "p", 1000);
  expect(await r.open(old, "p", 1000 + 300_001)).toBeNull();
  expect(await r.open("garbage", "p", 1000)).toBeNull();
});

test("a frame never opens twice, even at the window edges", async () => {
  const r = (await Relay.fromKey(vector.key))!;
  const f = await r.seal({ type: "x" }, "p", 1_000_000);
  expect(await r.open(f, "p", 1_000_000 - 300_000)).not.toBeNull();
  expect(await r.open(f, "p", 1_000_000 + 300_000)).toBeNull();
});

test("the fragment key is stored and then read back", async () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  expect(await keyFromFragment("", storage)).toBeNull();
  expect((await keyFromFragment(`#${vector.key}`, storage))?.channel).toBe(vector.channel);
  expect((await keyFromFragment("", storage))?.channel).toBe(vector.channel);
  expect(await keyFromFragment("#short", storage)).toBeTruthy();
});
