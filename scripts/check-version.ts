/**
 * Release guard: stops a release when its tag (e.g. `v0.2.0`) doesn't match
 * the version in `src-tauri/tauri.conf.json`, the one number installers and
 * the updater use, or lacks the updater public key. Run as `bun scripts/check-version.ts <tag>`.
 */
import { readFileSync } from "node:fs";

/** Why `tag` doesn't fit `version`, or null when the tag is `v<version>`. */
export function versionMismatch(tag: string, version: string): string | null {
  if (tag === `v${version}`) return null;
  return `Release tag ${tag} doesn't match the app version ${version}: tag v${version}, or bump "version" in src-tauri/tauri.conf.json.`;
}

/**
 * Why a release can't ship without the updater public key, or null when it's
 * set. The key is compiled into the app: a copy built without it can never
 * verify a later update, so its users would have to reinstall by hand.
 */
export function pubkeyMissing(pubkey: string | undefined): string | null {
  if (pubkey?.trim()) return null;
  return "plugins.updater.pubkey in src-tauri/tauri.conf.json is empty: add the update public key first (see docs/RELEASING.md).";
}

if (import.meta.main) {
  const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")) as {
    version: string;
    plugins?: { updater?: { pubkey?: string } };
  };
  const problem =
    versionMismatch(process.argv[2] ?? "", config.version) ??
    pubkeyMissing(config.plugins?.updater?.pubkey);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
}
