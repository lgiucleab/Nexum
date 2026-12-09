/**
 * Helpers for the composer's `@` file picker and `/` command menu: which token
 * the caret is in, how the list is filtered and ordered, and what a pick inserts.
 */

/** The token being typed: `@` (a file) or `/` (a command), its text after the sign, and where it starts. */
export type Token = { kind: "@" | "/"; query: string; start: number };

/** Most rows the menu shows. */
export const MAX_ROWS = 50;

/** The `@`/`/` token that ends at `caret`, or null when there is none. */
export function activeToken(text: string, caret: number): Token | null {
  const before = text.slice(0, caret);
  // The word the caret is in: everything after the last whitespace.
  const start =
    Math.max(before.lastIndexOf(" "), before.lastIndexOf("\n"), before.lastIndexOf("\t")) + 1;
  const word = before.slice(start);
  if (word.startsWith("@")) return { kind: "@", query: word.slice(1), start };
  // Commands only make sense as the whole message's first word.
  if (word.startsWith("/") && start === 0) return { kind: "/", query: word.slice(1), start };
  return null;
}

/** Whether the letters of `query` appear in `s` in order (case ignored). */
function subsequence(s: string, query: string): boolean {
  let i = 0;
  for (const c of s.toLowerCase()) if (c === query[i]) i++;
  return i === query.length;
}

/** Items matching `query`: matches in the last path part first, then the rest, in list order. */
export function rank(items: string[], query: string): string[] {
  const q = query.toLowerCase();
  const name: string[] = [];
  const rest: string[] = [];
  for (const item of items) {
    if (subsequence(item.slice(item.lastIndexOf("/") + 1), q)) name.push(item);
    else if (subsequence(item, q)) rest.push(item);
    if (name.length >= MAX_ROWS) break;
  }
  return [...name, ...rest].slice(0, MAX_ROWS);
}

/** Replaces the token (up to `caret`) with the pick and a space; returns the new text and caret. */
export function insertPick(text: string, caret: number, token: Token, pick: string) {
  // Claude reads `@"a b.md"` as one path; unquoted, the space would end it.
  const value = token.kind === "@" && /\s/.test(pick) ? `@"${pick}"` : `${token.kind}${pick}`;
  const inserted = `${value} `;
  return {
    text: text.slice(0, token.start) + inserted + text.slice(caret),
    caret: token.start + inserted.length,
  };
}
