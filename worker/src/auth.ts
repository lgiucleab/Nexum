/**
 * Better Auth for the Nexum account: GitHub, Google or emailed-code sign-in, and the OAuth
 * 2.1 provider the desktop app signs in through (public client, PKCE,
 * loopback redirect). Users and sessions live in D1 (`AUTH_DB`). Access
 * tokens for the sync API are JWTs (the `jwt` plugin) bound to the `/v1`
 * resource, so sync calls verify them without touching D1.
 */
import { betterAuth } from "better-auth";
import { emailOTP, jwt } from "better-auth/plugins";
import { sendCode } from "./email";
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
    // `/email-otp/send-verification-otp` answers "sent" even when the email
    // fails; `/email/send` in index.ts sends instead and reports failures.
    // The OAuth client routes would let any signed-in account register its
    // own client (and redirect URI) behind this server's consent page; the
    // app is the only client and is seeded by migration.
    disabledPaths: [
      "/token",
      "/email-otp/send-verification-otp",
      "/oauth2/create-client",
      "/oauth2/update-client",
      "/oauth2/delete-client",
      "/oauth2/get-clients",
      "/oauth2/get-client",
      "/oauth2/client/rotate-secret",
    ],
    // Rate limits per caller: Cloudflare sets this header, while
    // x-forwarded-for (the default) carries whatever the caller sent.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      // 6-digit codes, 10 minutes, 3 tries; the first sign-in creates the account.
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 3,
        // Unused (its route is disabled), but the plugin requires it.
        sendVerificationOTP: ({ email, otp }) => sendCode(env, email, otp, "en"),
      }),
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
