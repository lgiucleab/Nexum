/**
 * Redacts a recorded CLI stream (JSON lines) so it can be committed as a test
 * fixture. Recordings come from the developer's real account and machine, so
 * they can contain home paths, emails, and the user's own plugins, skills and
 * hook output. This script removes all of that.
 *
 * Usage: bun scripts/redact-fixture.ts <in.jsonl> <out.jsonl> <project-dir>
 */
import { readFileSync, writeFileSync } from "node:fs";

/** System events that only describe the user's own setup (hooks, slash commands). */
const DROP_SUBTYPES = new Set(["hook_started", "hook_response", "commands_changed"]);

/** Fields of the Claude `init` event that are kept; everything else is dropped. */
const INIT_KEEP = new Set([
  "type",
  "subtype",
  "cwd",
  "session_id",
  "tools",
  "model",
  "permissionMode",
  "apiKeySource",
  "claude_code_version",
  "uuid",
]);

/** Escapes a string for use inside a RegExp. */
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Redacts one JSON line; returns null when the whole event must be dropped. */
export function redactLine(line: string, projectDir: string): string | null {
  const event = JSON.parse(line) as Record<string, unknown>;
  if (event.type === "system" && DROP_SUBTYPES.has(String(event.subtype))) return null;
  // Credential metadata (e.g. expiry) never belongs in a fixture, even if not secret.
  for (const key of Object.keys(event)) if (key.startsWith("credential")) delete event[key];
  if (event.type === "system" && event.subtype === "init") {
    for (const key of Object.keys(event)) if (!INIT_KEEP.has(key)) delete event[key];
  }
  return (
    JSON.stringify(event)
      // Project path first, because it usually lives under a home or temp folder.
      .replace(new RegExp(escape(projectDir), "g"), "/PROJECT")
      .replace(/\/(Users|home)\/[^/"\\]+/g, "/HOME")
      .replace(/C:\\\\Users\\\\[^\\"]+/gi, "C:\\\\HOME")
      .replace(/\/private\/tmp\/[^"\\ ]+/g, "/TMP")
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "user@example.com")
  );
}

const [input, output, projectDir] = process.argv.slice(2);
if (!input || !output || !projectDir) {
  console.error("usage: bun scripts/redact-fixture.ts <in.jsonl> <out.jsonl> <project-dir>");
  process.exit(1);
}
const lines = readFileSync(input, "utf8").split("\n").filter(Boolean);
const kept = lines.map((l) => redactLine(l, projectDir)).filter((l): l is string => l !== null);
writeFileSync(output, kept.join("\n") + "\n");
console.log(`${input}: kept ${kept.length} of ${lines.length} lines`);
