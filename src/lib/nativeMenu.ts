/**
 * Hides the web view's own right-click menu (Reload, Inspect Element, AutoFill),
 * which makes no sense in a desktop app. Text fields and selected text keep it,
 * so Cut, Copy and Paste still work there. Nexum's own right-click menus are
 * Radix menus and open regardless.
 */

/**
 * Whether a right-click on `target` should keep the web view's menu.
 *
 * @param target - the element that was right-clicked.
 * @returns true for text fields, editable areas, or while text is selected.
 */
export function keepsNativeMenu(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) {
    return true;
  }
  return (window.getSelection()?.toString() ?? "") !== "";
}

/** Installs the document-wide listener once, at startup. */
export function blockNativeMenu(): void {
  document.addEventListener("contextmenu", (e) => {
    if (!keepsNativeMenu(e.target)) e.preventDefault();
  });
}
