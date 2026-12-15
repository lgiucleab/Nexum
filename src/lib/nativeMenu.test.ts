/** Tests for hiding the web view's right-click menu everywhere. */
import { describe, expect, it } from "vitest";
import { blockNativeMenu } from "./nativeMenu";

/** Right-clicks `el` and reports whether the native menu was blocked. */
function rightClick(el: Element): boolean {
  const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e.defaultPrevented;
}

describe("blockNativeMenu", () => {
  blockNativeMenu();

  it("blocks the menu on plain parts of the app and in text fields", () => {
    for (const tag of ["div", "input", "textarea"]) {
      const el = document.body.appendChild(document.createElement(tag));
      expect(rightClick(el)).toBe(true);
    }
  });
});
