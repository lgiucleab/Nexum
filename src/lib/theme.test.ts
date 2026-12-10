/** Tests for the theme setting. */
import { beforeEach, expect, test, vi } from "vitest";
import { applyTheme, currentTheme, onThemeChange, setTheme, themePref } from "./theme";

/** Makes the system report a light (or dark) appearance. */
function systemLight(light: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: light,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
}

beforeEach(() => {
  localStorage.clear();
  systemLight(true);
});

test("a new install is dark, whatever the system says", () => {
  applyTheme();
  expect(themePref()).toBe("dark");
  expect(currentTheme()).toBe("dark");
  expect(document.documentElement.dataset.theme).toBe("dark");
});

test("choosing light is remembered and applied, and listeners hear it", () => {
  const heard = vi.fn();
  const stop = onThemeChange(heard);
  setTheme("light");
  expect(localStorage.getItem("nexum.theme")).toBe("light");
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(heard).toHaveBeenCalledWith("light");
  stop();
});

test("match system follows the system appearance", () => {
  setTheme("system");
  expect(currentTheme()).toBe("light");
  systemLight(false);
  setTheme("system");
  expect(currentTheme()).toBe("dark");
});
