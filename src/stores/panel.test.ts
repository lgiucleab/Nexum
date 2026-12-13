/** Tests for the right panel's width: bounds, reset, and surviving a restart. */
import { beforeEach, expect, test, vi } from "vitest";

beforeEach(() => localStorage.clear());

test("the width stays between 260px and the smaller of 720px and half the window", async () => {
  const { clampWidth, MIN_WIDTH, MAX_WIDTH } = await import("./panel");
  expect([MIN_WIDTH, MAX_WIDTH]).toEqual([260, 720]);
  expect(clampWidth(100, 2000)).toBe(260);
  expect(clampWidth(1000, 2000)).toBe(720);
  expect(clampWidth(1000, 1000)).toBe(500);
  expect(clampWidth(400.4, 2000)).toBe(400);
});

test("a set width survives a reload of the store; reset goes back to 300px", async () => {
  const { usePanel } = await import("./panel");
  usePanel.getState().setWidth(420);
  vi.resetModules();
  const fresh = await import("./panel");
  expect(fresh.usePanel.getState().width).toBe(420);
  fresh.usePanel.getState().reset();
  expect(fresh.usePanel.getState().width).toBe(300);
  vi.resetModules();
  expect((await import("./panel")).usePanel.getState().width).toBe(300);
});

test("a stored width that isn't a number falls back to 300px", async () => {
  localStorage.setItem("nexum.rightPanelWidth", "wide");
  vi.resetModules();
  expect((await import("./panel")).usePanel.getState().width).toBe(300);
});
