/**
 * The Browser panel's address rules: which addresses may be framed (local
 * dev servers only, never the app itself), finding them in terminal output,
 * and the per-project list of found addresses.
 */

// Color and cursor codes, which dev servers put even inside the URL.
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
// A port is required (dev servers print one) and only http: the CSP frames nothing else.
const LOCAL = /http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+(?:\/[^\s,'")]*)?/g;
/** The hosts a frame may show (`URL.hostname` keeps the IPv6 brackets). */
const HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** A local address typed without its scheme ("localhost:5173"). */
const BARE = /^(?:localhost|127\.0\.0\.1|\[::1\]):\d/;

/** A found address and the saved command that printed it (null for a shell). */
export type Address = { url: string; source: string | null };

/** How many chips a project keeps. */
const MAX = 5;

/** Every http address with a port on localhost, 127.0.0.1 or [::1] in `text`, in order. */
export function localUrls(text: string): string[] {
  return text.replace(ANSI, "").match(LOCAL) ?? [];
}

/**
 * `input` as the address the frame may load, or null when it must not be
 * framed: anything but http on a local host with an explicit port, and the
 * app's own origin (a frame on it could reach the app's IPC bridge).
 */
export function frameable(input: string, appOrigin = window.location.origin): string | null {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(BARE.test(text) ? `http://${text}` : text);
  } catch {
    return null;
  }
  // `port` is empty when none was given (or it was the default, 80).
  if (url.protocol !== "http:" || !HOSTS.has(url.hostname) || !url.port) return null;
  if (url.origin === appOrigin) return null;
  return url.href;
}

/** `list` with `a` first: a repeat moves to the front, and only the newest five stay. */
export function addAddress(list: Address[], a: Address): Address[] {
  return [a, ...list.filter((x) => x.url !== a.url)].slice(0, MAX);
}
