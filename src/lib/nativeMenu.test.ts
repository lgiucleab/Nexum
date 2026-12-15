/** Tests for hiding the web view's right-click menu outside text fields. */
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

  it("blocks the menu on plain parts of the app", () => {
    const div = document.body.appendChild(document.createElement("div"));
    expect(rightClick(div)).toBe(true);
  });

  it("keeps it in text fields", () => {
    const input = document.body.appendChild(document.createElement("input"));
    const area = document.body.appendChild(document.createElement("textarea"));
    expect(rightClick(input)).toBe(false);
    expect(rightClick(area)).toBe(false);
  });

  it("keeps it while text is selected", () => {
    const p = document.body.appendChild(document.createElement("p"));
    p.textContent = "some reply text";
    window.getSelection()!.selectAllChildren(p);
    expect(rightClick(p)).toBe(false);
    window.getSelection()!.removeAllRanges();
  });
});
