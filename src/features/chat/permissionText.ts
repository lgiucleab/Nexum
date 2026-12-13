/**
 * Turns a permission request (tool name and raw input from the CLI) into what
 * the approval card says: what kind of action it is, the exact command, path
 * or address to show in inline code, and the agent's own reason, if it sent one.
 */

/** What the approval card shows for one request. */
export type PermissionText = {
  kind: "command" | "edit" | "web" | "other";
  /** The command, path, host and path, or telling field (capped); the tool name when there is none. */
  subject: string;
  /** The full text when `subject` was capped or shortened (for a tooltip), else null. */
  detail: string | null;
  /** The agent's own description of why, or null: a reason is never invented. */
  reason: string | null;
  /** Lines an edit adds and removes, when its input says. */
  added?: number;
  removed?: number;
};

const MAX = 200;

/** `text` capped at 200 characters, the last one "…". */
function cap(text: string): string {
  return text.length > MAX ? text.slice(0, MAX - 1) + "…" : text;
}

/** The subject (capped) and, when it differs, the full text. */
function shown(full: string): Pick<PermissionText, "subject" | "detail"> {
  const subject = cap(full);
  return { subject, detail: subject === full ? null : full };
}

/** Lines added and removed between `before` and `after`: the lines left once
 * the common first and last lines are dropped.
 * shortcut: one changed block only; an edit with several far-apart changes overcounts, use a real diff if that shows. */
function lineCounts(before: string, after: string): { added: number; removed: number } {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  return { added: b.length - start - end, removed: a.length - start - end };
}

/** What the card for `tool` with `input` should say. `client` is the agent's
 * display name, kept in the signature for agent-specific inputs. */
export function describePermission(_client: string, tool: string, input: unknown): PermissionText {
  if (typeof input !== "object" || input === null)
    return { kind: "other", subject: tool, detail: null, reason: null };
  const i = input as Record<string, unknown>;
  const str = (k: string) => (typeof i[k] === "string" ? (i[k] as string) : null);
  const description = str("description")?.trim();
  const reason = description ? description : null;

  const command = str("command");
  if (command !== null) return { kind: "command", ...shown(command), reason };

  const path = str("file_path") ?? str("path") ?? str("filePath");
  // Claude and Codex send snake_case, OpenCode camelCase.
  const before = str("old_string") ?? str("oldString");
  const after = str("new_string") ?? str("newString");
  const content = str("content");
  if (path !== null && (/edit|write|patch/i.test(tool) || after !== null || content !== null)) {
    const counts =
      before !== null && after !== null
        ? lineCounts(before, after)
        : content !== null
          ? { added: content.split("\n").length, removed: 0 }
          : {};
    return { kind: "edit", ...shown(path), reason, ...counts };
  }

  const url = str("url");
  if (url !== null) {
    let place = url;
    try {
      const u = new URL(url);
      place = u.host + (u.pathname === "/" ? "" : u.pathname);
    } catch {
      // Not a full URL: show it as sent.
    }
    const { subject } = shown(place);
    return { kind: "web", subject, detail: subject === url ? null : url, reason };
  }

  const first = Object.entries(i).find(
    (e): e is [string, string] => e[0] !== "description" && typeof e[1] === "string" && e[1] !== "",
  )?.[1];
  return first === undefined
    ? { kind: "other", subject: tool, detail: null, reason }
    : { kind: "other", ...shown(first), reason };
}
