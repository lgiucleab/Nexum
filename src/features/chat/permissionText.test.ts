/** Tests for turning a permission request into the approval card's words. */
import { expect, test } from "vitest";
import { describePermission } from "./permissionText";

test("Bash command with description", () => {
  expect(
    describePermission("Claude", "Bash", { command: "bun run test", description: "Run the tests" }),
  ).toEqual({
    kind: "command",
    subject: "bun run test",
    detail: null,
    reason: "Run the tests",
  });
});

test("edit counts lines", () => {
  const d = describePermission("Claude", "Edit", {
    file_path: "src/a.ts",
    old_string: "a\nb",
    new_string: "a\nc\nd",
  });
  expect(d).toMatchObject({ kind: "edit", subject: "src/a.ts", added: 2, removed: 1 });
  // A write counts every line of the new content as added.
  expect(
    describePermission("Codex", "Write", { filePath: "x.md", content: "1\n2\n3" }),
  ).toMatchObject({ kind: "edit", subject: "x.md", added: 3, removed: 0 });
});

test("web url shows host and path", () => {
  expect(
    describePermission("Gemini", "WebFetch", {
      url: "https://better-auth.com/docs/plugins/oauth-provider?x=1",
    }),
  ).toMatchObject({ kind: "web", subject: "better-auth.com/docs/plugins/oauth-provider" });
});

test("unknown tool uses the first string field", () => {
  expect(describePermission("Claude", "Grep", { limit: 3, pattern: "TODO" })).toMatchObject({
    kind: "other",
    subject: "TODO",
  });
});

test("non-object input gives the tool name only", () => {
  expect(describePermission("Claude", "mcp__x__y", null)).toEqual({
    kind: "other",
    subject: "mcp__x__y",
    detail: null,
    reason: null,
  });
});

test("huge command is capped at 200 characters", () => {
  const d = describePermission("Claude", "Bash", { command: "x".repeat(500) });
  expect(d.subject).toHaveLength(200);
  expect(d.subject.endsWith("…")).toBe(true);
  // The full text stays available for the tooltip.
  expect(d.detail).toBe("x".repeat(500));
});

test("missing description gives reason null", () => {
  expect(describePermission("Claude", "Bash", { command: "ls", description: "  " }).reason).toBe(
    null,
  );
});

test("OpenCode's camelCase edit fields count lines too", () => {
  expect(
    describePermission("OpenCode", "edit", {
      filePath: "src/a.ts",
      oldString: "a\nb",
      newString: "a\nc\nd",
    }),
  ).toMatchObject({ kind: "edit", subject: "src/a.ts", added: 2, removed: 1 });
});
