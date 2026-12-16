/** Applies the D1 migrations before each test file and gives the test users Pro. */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);

// Every test user has Pro, so sync routes run; billing.test.ts uses users without it.
// Their Stripe API calls (cancelling on account deletion) get an empty success.
for (const user of [
  "user-1",
  "user-a",
  "user-b",
  "keep-1",
  "del-1",
  "del-2",
  "del-3",
  "del-4",
  "del-5",
])
  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO "subscription" ("userId", "stripeId", "status", "updatedAt") VALUES (?, ?, 'active', 0)`,
  )
    .bind(user, `sub_${user}`)
    .run();

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) =>
  new Request(input, init).url.startsWith("https://api.stripe.com/")
    ? Promise.resolve(Response.json({}))
    : realFetch(input, init);
