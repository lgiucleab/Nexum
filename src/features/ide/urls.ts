/** Finds the address a dev server prints, for the IDE view's preview. */

// Color and cursor codes, which dev servers put even inside the URL.
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
// A port is required (dev servers print one) and only http: the CSP frames nothing else.
const LOCAL = /http:\/\/(?:localhost|127\.0\.0\.1):\d+(?:\/[^\s,'")]*)?/;

/** The first http address with a port on localhost or 127.0.0.1 in `text`, or null. */
export function localUrl(text: string): string | null {
  return text.replace(ANSI, "").match(LOCAL)?.[0] ?? null;
}
