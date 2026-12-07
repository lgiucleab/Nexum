/**
 * Dev-only: mints a 10-minute `/v1` access token for a made-up user against
 * the LOCAL Worker state (`.wrangler/state`, the same D1 that `wrangler dev`
 * uses), so the Rust live contract test can run without a browser sign-in.
 * Prints the token to stdout only. Refuses unless BASE_URL is loopback.
 *
 * Usage: `bun scripts/dev-token.ts <user-id>` while `wrangler dev` has
 * applied the local migrations (`wrangler d1 migrations apply nexum-auth --local`).
 */
import { getPlatformProxy } from "wrangler";
import { issuerOf, makeAuth, resourceOf } from "../src/auth";
import type { Env } from "../src/env";

const sub = process.argv[2];
if (!sub) throw new Error("usage: bun scripts/dev-token.ts <user-id>");

// wrangler logs "Using secrets…" on stdout; the token must be the only line there.
process.env.WRANGLER_LOG = "error";
const { env, dispose } = await getPlatformProxy<Env>({ configPath: "./wrangler.toml" });
try {
  // Never mint against anything but a local server.
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(env.BASE_URL)) {
    throw new Error("dev-token only works with a loopback BASE_URL");
  }
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub,
    iss: issuerOf(env),
    aud: resourceOf(env),
    azp: env.NEXUM_CLIENT_ID,
    iat: now,
    exp: now + 600,
  };
  const { token } = await makeAuth(env).api.signJWT({ body: { payload } });
  process.stdout.write(token + "\n");
} finally {
  await dispose();
}
