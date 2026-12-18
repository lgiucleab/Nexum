/**
 * `POST /v1/account_delete`: removes the user's synced data and Better Auth
 * rows, and leaves a tombstone so a still-valid access token is refused
 * (401 "account deleted", never 410, which means "wiped" to the app).
 */
import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { token, v1 } from "./helpers";

const BASE = env.BASE_URL;
const NOW = Date.now();
const UUID = "11111111-1111-4111-8111-111111111111";

/** Seeds D1 with a user and one row in each auth table that refers to it. */
async function seedUser(id: string) {
  const d = env.AUTH_DB;
  const c = env.NEXUM_CLIENT_ID;
  await d.batch([
    d
      .prepare(
        'INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (?1, ?1, ?2, 1, ?3, ?3)',
      )
      .bind(id, `${id}@example.test`, NOW),
    d
      .prepare(
        'INSERT INTO "session" (id, "expiresAt", token, "createdAt", "updatedAt", "userId") VALUES (?1, ?2, ?1, ?2, ?2, ?3)',
      )
      .bind(`s-${id}`, NOW + 1e6, id),
    d
      .prepare(
        'INSERT INTO "account" (id, "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?1, ?1, \'github\', ?2, ?3, ?3)',
      )
      .bind(`a-${id}`, id, NOW),
    d
      .prepare(
        'INSERT INTO "oauthRefreshToken" (id, token, "clientId", "userId", "expiresAt", "createdAt", scopes) VALUES (?1, ?1, ?2, ?3, ?4, ?4, \'openid\')',
      )
      .bind(`r-${id}`, c, id, NOW + 1e6),
    d
      .prepare(
        'INSERT INTO "oauthAccessToken" (id, token, "clientId", "userId", "refreshId", "expiresAt", "createdAt", scopes) VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?5, \'openid\')',
      )
      .bind(`t-${id}`, c, id, `r-${id}`, NOW + 1e6),
    d
      .prepare(
        'INSERT INTO "oauthConsent" (id, "clientId", "userId", scopes, "createdAt", "updatedAt") VALUES (?1, ?2, ?3, \'openid\', ?4, ?4)',
      )
      .bind(`c-${id}`, c, id, NOW),
  ]);
}

/** How many rows D1 holds for user `id`, across the user and auth tables. */
async function rows(id: string) {
  let n = 0;
  for (const [t, col] of [
    ["user", "id"],
    ["session", "userId"],
    ["account", "userId"],
    ["oauthRefreshToken", "userId"],
    ["oauthAccessToken", "userId"],
    ["oauthConsent", "userId"],
  ])
    n += (await env.AUTH_DB.prepare(`SELECT count(*) AS n FROM "${t}" WHERE "${col}" = ?`)
      .bind(id)
      .first<{ n: number }>())!.n;
  return n;
}

/** Pushes one record as user token `tok`. */
const push = (tok: string, id = UUID) =>
  v1(
    "push",
    { generation: 0, records: [{ id, epoch: 0, updated_at: 1, deleted: false, sealed: "AAEC" }] },
    tok,
  );

/** Pushes one record straight into `sub`'s object (writes over /v1 need an enrolled device). */
const seed = (sub: string) =>
  env.USER.get(env.USER.idFromName(sub)).call("push", {
    generation: 0,
    records: [{ id: UUID, epoch: 0, updated_at: 1, deleted: false, sealed: "AAEC" }],
  });

describe("account_delete", () => {
  it("removes the caller's data and auth rows", async () => {
    await seedUser("del-1");
    const tok = await token({ sub: "del-1" });
    expect((await seed("del-1")).status).toBe(200);
    expect(await rows("del-1")).toBe(6);
    expect((await v1("account_delete", {}, tok)).status).toBe(204);
    expect(await rows("del-1")).toBe(0);
  });

  it("tombstone refuses push and live", async () => {
    const tok = await token({ sub: "del-2" });
    expect((await seed("del-2")).status).toBe(200);
    expect((await v1("account_delete", {}, tok)).status).toBe(204);
    const r = await push(tok);
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ message: "account deleted" });
    const live = await SELF.fetch(`${BASE}/v1/live`, {
      headers: { Upgrade: "websocket", authorization: `Bearer ${tok}` },
    });
    expect(live.status).toBe(401);
  });

  it("account_delete can be retried", async () => {
    await seedUser("del-5");
    const tok = await token({ sub: "del-5" });
    expect((await v1("account_delete", {}, tok)).status).toBe(204);
    // Rows that survived a failed first batch: the retry must finish the job.
    await seedUser("del-5");
    expect((await v1("account_delete", {}, tok)).status).toBe(204);
    expect(await rows("del-5")).toBe(0);
    expect((await push(tok)).status).toBe(401);
  });

  it("leaves other users alone", async () => {
    await seedUser("keep-1");
    const a = await token({ sub: "keep-1" });
    const b = await token({ sub: "del-3" });
    await seed("keep-1");
    await seed("del-3");
    await v1("account_delete", {}, b);
    const r = await v1("pull", { after: 0, lim: 10 }, a);
    expect(((await r.json()) as { records: unknown[] }).records).toHaveLength(1);
    expect(await rows("keep-1")).toBe(6);
  });

  it("refresh fails after deletion", async () => {
    await seedUser("del-4");
    await v1("account_delete", {}, await token({ sub: "del-4" }));
    const r = await SELF.fetch(`${BASE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: "r-del-4",
        client_id: env.NEXUM_CLIENT_ID,
      }),
    });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  });
});
