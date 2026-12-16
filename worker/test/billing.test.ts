/**
 * Nexum Pro through Lemon Squeezy: who counts as Pro, the signed webhook,
 * sync refused without Pro, the checkout request, and cancelling on account
 * deletion. Lemon Squeezy's API is stubbed; nothing leaves the test.
 */
import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isPro } from "../src/billing";
import { token, v1 } from "./helpers";

const BASE = env.BASE_URL;
const realFetch = globalThis.fetch;

/** Adds a user row (the users in setup.ts have none). */
async function addUser(id: string) {
  const now = Date.now();
  await env.AUTH_DB.prepare(
    'INSERT OR IGNORE INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (?1, ?1, ?2, 1, ?3, ?3)',
  )
    .bind(id, `${id}@example.com`, now)
    .run();
}

/** Hex HMAC-SHA256 of `body` with the test webhook secret. */
async function sign(body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode("whsec_test"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Sends a subscription webhook for `user`; `signature` overrides the real one. */
async function hook(user: string, attrs: Record<string, unknown>, signature?: string) {
  const body = JSON.stringify({
    meta: { event_name: "subscription_updated", custom_data: { user_id: user } },
    data: { type: "subscriptions", id: `sub-${user}`, attributes: attrs },
  });
  return SELF.fetch(`${BASE}/billing/webhook`, {
    method: "POST",
    headers: { "x-signature": signature ?? (await sign(body)) },
    body,
  });
}

/** The plan `/v1/plan` reports for `user`. */
async function plan(user: string) {
  const r = await SELF.fetch(`${BASE}/v1/plan`, {
    headers: { authorization: `Bearer ${await token({ sub: user })}` },
  });
  return (await r.json()) as { pro: boolean; status: string | null; plan: string | null };
}

describe("isPro", () => {
  const row = (status: string, endsAt: string | null = null) => ({
    lsId: "1",
    status,
    variantId: null,
    renewsAt: null,
    endsAt,
    trialEndsAt: null,
  });
  it("trial, paid and retrying count; paused, expired and unpaid don't", () => {
    for (const s of ["on_trial", "active", "past_due"]) expect(isPro(row(s))).toBe(true);
    for (const s of ["paused", "expired", "unpaid"]) expect(isPro(row(s))).toBe(false);
    expect(isPro(null)).toBe(false);
  });
  it("cancelled stays Pro until the paid period ends", () => {
    expect(isPro(row("cancelled", "2030-01-01T00:00:00Z"), Date.parse("2029-12-31"))).toBe(true);
    expect(isPro(row("cancelled", "2030-01-01T00:00:00Z"), Date.parse("2030-01-02"))).toBe(false);
  });
});

describe("webhook and plan", () => {
  it("a signed event makes the user Pro, with the plan from the variant", async () => {
    await addUser("bill-1");
    expect((await plan("bill-1")).pro).toBe(false);
    const r = await hook("bill-1", {
      status: "on_trial",
      variant_id: 11,
      updated_at: "2026-12-16T10:00:00Z",
    });
    expect(r.status).toBe(204);
    expect(await plan("bill-1")).toMatchObject({ pro: true, status: "on_trial", plan: "monthly" });
  });

  it("a bad signature is refused and stores nothing", async () => {
    await addUser("bill-2");
    const r = await hook("bill-2", { status: "active" }, "00".repeat(32));
    expect(r.status).toBe(401);
    expect((await plan("bill-2")).pro).toBe(false);
  });

  it("an older event doesn't undo a newer one", async () => {
    await addUser("bill-3");
    await hook("bill-3", { status: "expired", updated_at: "2026-12-16T12:00:00Z" });
    await hook("bill-3", { status: "active", updated_at: "2026-12-16T11:00:00Z" });
    expect((await plan("bill-3")).status).toBe("expired");
  });
});

describe("sync needs Pro", () => {
  it("without Pro sync is refused with 402; with it, it runs", async () => {
    await addUser("bill-4");
    const tok = await token({ sub: "bill-4" });
    const before = await v1("trust_get", {}, tok);
    expect(before.status).toBe(402);
    expect(await before.json()).toEqual({ message: "pro_required" });
    await hook("bill-4", { status: "active", updated_at: "2026-12-16T10:00:00Z" });
    expect((await v1("trust_get", {}, tok)).status).toBe(200);
  });
});

describe("Lemon Squeezy calls", () => {
  let calls: { url: string; method: string; body: unknown }[] = [];
  beforeEach(() => {
    calls = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input, init);
      if (!req.url.startsWith("https://api.lemonsqueezy.com/")) return realFetch(input, init);
      const text = await req.text();
      calls.push({ url: req.url, method: req.method, body: text ? JSON.parse(text) : null });
      return Response.json({ data: { attributes: { url: "https://pay.example/checkout/1" } } });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("checkout is for the chosen price and carries the user id", async () => {
    await addUser("bill-5");
    const r = await SELF.fetch(`${BASE}/v1/checkout`, {
      method: "POST",
      headers: { authorization: `Bearer ${await token({ sub: "bill-5" })}` },
      body: JSON.stringify({ plan: "yearly" }),
    });
    expect(await r.json()).toEqual({ url: "https://pay.example/checkout/1" });
    const body = calls[0].body as {
      data: {
        attributes: { checkout_data: { email: string; custom: { user_id: string } } };
        relationships: { variant: { data: { id: string } } };
      };
    };
    expect(body.data.relationships.variant.data.id).toBe("12");
    expect(body.data.attributes.checkout_data).toEqual({
      email: "bill-5@example.com",
      custom: { user_id: "bill-5" },
    });
  });

  it("deleting the account cancels a running subscription first", async () => {
    await addUser("bill-6");
    await hook("bill-6", { status: "active", updated_at: "2026-12-16T10:00:00Z" });
    const r = await v1("account_delete", {}, await token({ sub: "bill-6" }));
    expect(r.status).toBe(204);
    expect(calls).toEqual([
      {
        url: "https://api.lemonsqueezy.com/v1/subscriptions/sub-bill-6",
        method: "DELETE",
        body: null,
      },
    ]);
  });
});
