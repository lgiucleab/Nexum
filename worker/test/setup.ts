/** Applies the D1 migrations (Better Auth tables, the app's client) before each test file. */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
