/**
 * Queue claims on `UserSync`: exactly one device sends a queued prompt.
 */
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

/** The Durable Object of user `name`. */
const user = (name: string) => env.USER.get(env.USER.idFromName(name));

/** Calls `queue_claim` on `name`'s object; returns the parsed body. */
async function claim(name: string, id: string, device: string) {
  const r = await user(name).call("queue_claim", { id, device });
  expect(r.status).toBe(200);
  return (await r.json()) as { won: boolean };
}

const Q = "20000000-0000-0000-0000-000000000001";
const A = "30000000-0000-0000-0000-00000000000a";
const B = "30000000-0000-0000-0000-00000000000b";

describe("queue_claim", () => {
  it("first device wins and keeps winning, others lose", async () => {
    expect(await claim("claims", Q, A)).toEqual({ won: true });
    expect(await claim("claims", Q, A)).toEqual({ won: true });
    expect(await claim("claims", Q, B)).toEqual({ won: false });
  });

  it("claims older than 30 days are pruned", async () => {
    await claim("prune", Q, A);
    await runInDurableObject(user("prune"), async (_o, state) => {
      state.storage.sql.exec("UPDATE queue_claims SET at = at - ?", 31 * 86_400_000);
    });
    // Another item's claim prunes the stale one, so the old id is free again.
    await claim("prune", "20000000-0000-0000-0000-000000000002", A);
    expect(await claim("prune", Q, B)).toEqual({ won: true });
  });

  it("rejects a malformed id", async () => {
    const r = await user("bad").call("queue_claim", { id: "x", device: A });
    expect(r.status).toBe(400);
  });
});
