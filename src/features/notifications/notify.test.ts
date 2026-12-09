/** Tests for notification settings, the focus rule and the limit dedupe. */
import { beforeEach, expect, test } from "vitest";
import { KINDS, limitsReached, loadPrefs, savePrefs, shouldNotify } from "./notify";

beforeEach(() => localStorage.clear());

test("everything starts on, and changes are saved on this device", () => {
  const p = loadPrefs();
  expect(KINDS.every((k) => p[k])).toBe(true);
  expect(p.onlyUnfocused).toBe(true);
  savePrefs({ ...p, terminal: false });
  expect(loadPrefs().terminal).toBe(false);
  expect(loadPrefs().reply).toBe(true);
});

test("a broken saved value falls back to the defaults", () => {
  localStorage.setItem("nexum.notifications", "{not json");
  expect(loadPrefs().permission).toBe(true);
});

test("a kind that is off never notifies; focus only matters with onlyUnfocused", () => {
  const p = loadPrefs();
  expect(shouldNotify("reply", p, false)).toBe(true);
  expect(shouldNotify("reply", p, true)).toBe(false);
  expect(shouldNotify("reply", { ...p, onlyUnfocused: false }, true)).toBe(true);
  expect(shouldNotify("reply", { ...p, reply: false }, false)).toBe(false);
});

test("a limit is reported once per window, again after it resets", () => {
  const seen = new Set<string>();
  const at100 = {
    five_hour_pct: 100,
    five_hour_resets_at: "r1",
    seven_day_pct: 40,
    seven_day_resets_at: "w1",
  };
  expect(limitsReached("a1", at100, seen)).toEqual([{ window: "fiveHour", resetsAt: "r1" }]);
  expect(limitsReached("a1", at100, seen)).toEqual([]);
  expect(limitsReached("a2", at100, seen)).toHaveLength(1);
  expect(limitsReached("a1", { ...at100, five_hour_resets_at: "r2" }, seen)).toHaveLength(1);
  expect(limitsReached("a1", { ...at100, five_hour_pct: 99, seven_day_pct: 100 }, seen)).toEqual([
    { window: "sevenDay", resetsAt: "w1" },
  ]);
});

test("a limit with no reset time reports again after it drops below 100%", () => {
  const seen = new Set<string>();
  const u = (pct: number) => ({
    five_hour_pct: pct,
    five_hour_resets_at: null,
    seven_day_pct: null,
    seven_day_resets_at: null,
  });
  expect(limitsReached("a1", u(100), seen)).toHaveLength(1);
  expect(limitsReached("a1", u(100), seen)).toHaveLength(0);
  expect(limitsReached("a1", u(20), seen)).toHaveLength(0);
  expect(limitsReached("a1", u(100), seen)).toHaveLength(1);
});
