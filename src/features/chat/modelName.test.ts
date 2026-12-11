/** Tests for the model names shown on the message box's model button. */
import { expect, test } from "vitest";
import "../../i18n";
import { displayModel } from "./modelName";

test("a reported Claude id reads as family and version", () => {
  expect(displayModel("claude-opus-5-5")).toBe("Opus 5.5");
  expect(displayModel(null, "claude-sonnet-5-5")).toBe("Sonnet 5.5");
});

test("an alias is capitalised", () => {
  expect(displayModel("haiku")).toBe("Haiku");
});

test("no model and no reported id is the translated default", () => {
  expect(displayModel(null)).toBe("Default");
});

test("a freshly picked alias wins over an older reported id", () => {
  expect(displayModel("sonnet", "claude-opus-5-5")).toBe("Sonnet");
  expect(displayModel("opus", "claude-opus-5-5")).toBe("Opus 5.5");
});

test("a dated id drops the date, and OpenCode drops the provider", () => {
  expect(displayModel(null, "claude-sonnet-4-20250514")).toBe("Sonnet 4");
  expect(displayModel("opencode/big-pickle")).toBe("big-pickle");
});
