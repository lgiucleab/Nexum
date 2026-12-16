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
  /** The address sign-in codes come from (a domain verified in Resend). */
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
  /** Resend API key, for the sign-in code emails. */
  RESEND_API_KEY: string;
  /** Lemon Squeezy store and the Pro prices (public ids; empty until set up). */
  LEMONSQUEEZY_STORE_ID: string;
  LEMONSQUEEZY_VARIANT_MONTHLY: string;
  LEMONSQUEEZY_VARIANT_YEARLY: string;
  /** Lemon Squeezy API key (secret). */
  LEMONSQUEEZY_API_KEY: string;
  /** Signing secret of the Lemon Squeezy webhook (secret). */
  LEMONSQUEEZY_WEBHOOK_SECRET: string;
}
