/**
 * The Browser panel's address rules: which addresses it may load (any http
 * or https page, never the app itself), finding local dev-server addresses in
 * terminal output, and the per-project list of found addresses.
 */

// Color and cursor codes, which dev servers put even inside the URL.
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
// A port is required and only http: what dev servers print.
const LOCAL = /http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+(?:\/[^\s,'")]*)?/g;
/** A local address typed without its scheme ("localhost:5173"): dev servers speak http. */
const BARE_LOCAL = /^(?:localhost|127\.0\.0\.1|\[::1\]):\d/;
/** Starts with a scheme ("https:", "javascript:"), not a host and port ("example.com:8443"). */
const SCHEME = /^[a-z][a-z\d+.-]*:(?!\d)/i;

/** A found address and the saved command that printed it (null for a shell). */
export type Address = { url: string; source: string | null };

/** How many chips a project keeps. */
const MAX = 5;

/** Every http address with a port on localhost, 127.0.0.1 or [::1] in `text`, in order. */
export function localUrls(text: string): string[] {
  return text.replace(ANSI, "").match(LOCAL) ?? [];
}

/**
 * `input` as the address the Browser may load, or null when it must not
 * (words that are not an address become a Google search):
 * http and https only (a missing scheme is https, or http for a local
 * `host:port`), never a host Tauri serves its own protocols on
 * (`*.localhost`) nor the app's own origin, where a page could call Nexum's
 * commands. The backend checks again (`browser::allowed`).
 */
export function browsable(input: string, appOrigin = window.location.origin): string | null {
  const text = input.trim();
  if (!text) return null;
  // Words, not an address: no scheme, and a space or no dot (and not a local host:port).
  if (!SCHEME.test(text) && !BARE_LOCAL.test(text) && (/\s/.test(text) || !text.includes(".")))
    return `https://www.google.com/search?${new URLSearchParams({ q: text })}`;
  const full = SCHEME.test(text) ? text : `${BARE_LOCAL.test(text) ? "http" : "https"}://${text}`;
  let url: URL;
  try {
    url = new URL(full);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.hostname.endsWith(".localhost") || url.origin === appOrigin) return null;
  return url.href;
}

/** `list` with `a` first: a repeat moves to the front, and only the newest five stay. */
export function addAddress(list: Address[], a: Address): Address[] {
  return [a, ...list.filter((x) => x.url !== a.url)].slice(0, MAX);
}
