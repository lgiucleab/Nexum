/** Small formatting helpers shared by the chat components. */

/** A clock time like 11:42 in the interface language. */
export function clock(ms: number, language: string): string {
  return new Intl.DateTimeFormat(language, { hour: "numeric", minute: "2-digit" }).format(ms);
}

/** A send time: the clock time today or tomorrow, the weekday and time further out. */
export function sendTime(ms: number, language: string, now = Date.now()): string {
  if (ms - now < 86_400_000) return clock(ms, language);
  return new Intl.DateTimeFormat(language, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
}

/** What a permission request is about, in full: the command or the path; "" when unknown. */
export function permissionDetail(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const i = input as Record<string, unknown>;
  for (const field of ["command", "file_path", "notebook_path", "path", "pattern", "url"]) {
    if (typeof i[field] === "string") return i[field];
  }
  return "";
}

/** Separator between the parts of a one-line summary. */
export const DOT = " · ";
