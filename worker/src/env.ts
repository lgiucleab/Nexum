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
  /** Stripe price ids of Nexum Pro (public; empty until set up). */
  STRIPE_PRICE_MONTHLY: string;
  STRIPE_PRICE_YEARLY: string;
  /** Stripe publishable key, for Stripe.js on the checkout page (set as a secret). */
  STRIPE_PUBLISHABLE_KEY: string;
  /** Stripe secret API key (secret). */
  STRIPE_SECRET_KEY: string;
  /** Signing secret of the Stripe webhook endpoint (secret). */
  STRIPE_WEBHOOK_SECRET: string;
}
