/**
 * Hides the web view's own right-click menu (Reload, Inspect Element, AutoFill,
 * Cut/Copy/Paste) everywhere in the app: the owner wants no browser menu at all.
 * Nexum's own right-click menus are Radix menus and open regardless.
 */

/** Installs the document-wide listener once, at startup. */
export function blockNativeMenu(): void {
  document.addEventListener("contextmenu", (e) => e.preventDefault());
}
