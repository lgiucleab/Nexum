/**
 * Release guard: stops a release when its tag (e.g. `v0.2.0`) doesn't match
 * the version in `src-tauri/tauri.conf.json`, the one number installers and
 * the updater use. Run as `bun scripts/check-version.ts <tag>`.
 */
import { readFileSync } from "node:fs";

/** Why `tag` doesn't fit `version`, or null when the tag is `v<version>`. */
export function versionMismatch(tag: string, version: string): string | null {
  if (tag === `v${version}`) return null;
  return `Release tag ${tag} doesn't match the app version ${version}: tag v${version}, or bump "version" in src-tauri/tauri.conf.json.`;
}

if (import.meta.main) {
  const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")) as {
    version: string;
  };
  const problem = versionMismatch(process.argv[2] ?? "", config.version);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
}
