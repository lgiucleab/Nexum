/**
 * The Worker's bindings, shared by the routes and the Durable Object.
 * Secrets come from `wrangler secret put` (never the repo).
 */
import type { Relay } from "./relay";
import type { UserSync } from "./user";

/** Bindings, vars and secrets from wrangler.toml and the secret store. */
export interface Env {
  USER: DurableObjectNamespace<UserSync>;
  RELAY: DurableObjectNamespace<Relay>;
  AUTH_DB: D1Database;
  /** Sends the sign-in codes. */
  EMAIL: SendEmail;
  /** The address sign-in codes come from (a domain onboarded to Email Service). */
  EMAIL_FROM: string;
  /** Public URL of this Worker, without a trailing slash. */
  BASE_URL: string;
  /** The desktop app's OAuth client id (public). */
  NEXUM_CLIENT_ID: string;
  GITHUB_CLIENT_ID: string;
  GOOGLE_CLIENT_ID: string;
  BETTER_AUTH_SECRET: string;
  GITHUB_CLIENT_SECRET: string;
  GOOGLE_CLIENT_SECRET: string;
}
