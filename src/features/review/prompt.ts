/** The prompt that sends review comments back to the agent. */
import type { TFunction } from "i18next";

/** A comment on one line of a changed file (`line` in the new text). */
export type ReviewComment = { path: string; line: number; code: string; text: string };

/** One prompt with every comment: where, the line's code, and what to do. */
export function commentsPrompt(comments: ReviewComment[], t: TFunction): string {
  const items = comments.map(
    (c) => `- ${c.path}:${c.line}\n  \`${c.code.trim()}\`\n  ${c.text.trim()}`,
  );
  return `${t("review.promptIntro")}\n\n${items.join("\n\n")}`;
}
