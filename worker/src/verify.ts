/**
 * Checks the access token on sync calls. Tokens are JWTs signed by Better
 * Auth's `jwt` plugin; the public keys are read once per isolate (and again
 * when a token names an unknown key), so sync calls never touch D1.
 */
import { createLocalJWKSet, errors, jwtVerify, type JSONWebKeySet } from "jose";
import { HttpError } from "./errors";

/** Where the public signing keys come from (Better Auth's JWKS). */
export type KeySource = () => Promise<JSONWebKeySet>;

let cached: { keys: ReturnType<typeof createLocalJWKSet> } | null = null;

/** What a valid token says about its holder. */
export type Claims = { sub: string; exp: number };

/**
 * Verifies `token` (signature, `iss`, `aud`, expiry, `azp` = the app) and
 * returns its subject; any failure is a 401.
 */
export async function verifyAccess(
  token: string,
  source: KeySource,
  issuer: string,
  audience: string,
  clientId: string,
): Promise<Claims> {
  const check = async (refresh: boolean) => {
    if (!cached || refresh) cached = { keys: createLocalJWKSet(await source()) };
    return jwtVerify(token, cached.keys, {
      issuer,
      audience,
      requiredClaims: ["sub", "exp", "azp"],
    });
  };
  try {
    let result;
    try {
      result = await check(false);
    } catch (e) {
      // A key rotated since the cache was filled: reload once.
      if (!(e instanceof errors.JWKSNoMatchingKey)) throw e;
      result = await check(true);
    }
    const { sub, exp, azp } = result.payload;
    if (azp !== clientId || typeof sub !== "string" || !sub || typeof exp !== "number")
      throw new Error("claims");
    return { sub, exp };
  } catch {
    throw new HttpError(401, "unauthorized");
  }
}
