/** Applies the D1 migrations before each test file and gives the test users Pro. */
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);

// Every test user has Pro, so sync routes run; billing.test.ts uses users without it.
// Cancelled but paid far ahead: Pro, and deleting the account calls no Lemon Squeezy API.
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
    `INSERT OR IGNORE INTO "subscription" ("userId", "lsId", "status", "endsAt", "updatedAt") VALUES (?, ?, 'cancelled', '2999-01-01T00:00:00Z', 0)`,
  )
    .bind(user, `ls-${user}`)
    .run();
