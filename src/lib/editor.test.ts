/** Tests for the editor device preference. */
import { expect, test } from "vitest";
import { editorPref, setEditorPref } from "./editor";

test("the saved editor comes back", () => {
  setEditorPref("zed");
  expect(editorPref()).toBe("zed");
});
