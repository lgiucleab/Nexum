/** Helpers shared by the Worker's route tests: a signed access token and a `/v1` caller. */
import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { issuerOf, makeAuth, resourceOf } from "../src/auth";

const BASE = env.BASE_URL;

/** A token from Better Auth's own signing keys, with claims overridden by `claims`. */
export async function token(claims: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: "user-1",
    iss: issuerOf(env),
    aud: resourceOf(env),
    azp: env.NEXUM_CLIENT_ID,
    iat: now,
    exp: now + 600,
    ...claims,
  };
  const r = await makeAuth(env).api.signJWT({ body: { payload } });
  return r.token;
}

/** POSTs `/v1/<fn>` with `args` and bearer `tok`. */
export const v1 = (fn: string, args: unknown, tok?: string) =>
  SELF.fetch(`${BASE}/v1/${fn}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    body: JSON.stringify(args),
  });
