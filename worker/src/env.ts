/**
 * The Worker's bindings, shared by the routes and the Durable Object.
 */
import type { UserSync } from "./user";

/** Bindings from wrangler.toml (and secrets, added with the auth task). */
export interface Env {
  USER: DurableObjectNamespace<UserSync>;
}
