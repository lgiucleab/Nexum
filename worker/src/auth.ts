/**
 * Better Auth for the Nexum account: GitHub or Google sign-in, and the OAuth
 * 2.1 provider the desktop app signs in through (public client, PKCE,
 * loopback redirect). Users and sessions live in D1 (`AUTH_DB`). Access
 * tokens for the sync API are JWTs (the `jwt` plugin) bound to the `/v1`
 * resource, so sync calls verify them without touching D1.
 */
import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import type { Env } from "./env";

/** Access-token lifetime: short, the app refreshes it. */
export const ACCESS_TTL_S = 600;
/** Refresh-token lifetime (from last use, as tokens rotate). */
export const REFRESH_TTL_S = 60 * 24 * 3600;

/** The token audience the sync API accepts (the `resource` the app requests). */
export const resourceOf = (env: Env) => `${env.BASE_URL}/v1`;
/** The issuer Better Auth puts in its tokens. */
export const issuerOf = (env: Env) => `${env.BASE_URL}/api/auth`;

/** Builds the Better Auth instance for `env`. */
export function makeAuth(env: Env) {
  return betterAuth({
    baseURL: env.BASE_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.AUTH_DB,
    emailAndPassword: { enabled: false },
    socialProviders: {
      github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET },
      google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
    },
    // The OAuth provider issues the app's tokens; the JWT plugin's own
    // session-token route would hand session JWTs to the browser.
    disabledPaths: ["/token"],
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      oauthProvider({
        loginPage: "/login",
        consentPage: "/consent",
        accessTokenExpiresIn: ACCESS_TTL_S,
        refreshTokenExpiresIn: REFRESH_TTL_S,
        // A refresh answer lost on the way (timeout, app quit) can be fetched
        // again with the old token for a minute, instead of signing the user out.
        refreshTokenReuseInterval: 60,
        resources: [resourceOf(env)],
        // One client (the app), so no per-client resource links.
        enforcePerClientResources: false,
        // Workers build the instance per isolate with a fresh D1 client.
        resourceSeedScope: "process",
        cachedTrustedClients: new Set([env.NEXUM_CLIENT_ID]),
      }),
    ],
  });
}

/** The instance type (for callers that hold one). */
export type Auth = ReturnType<typeof makeAuth>;
