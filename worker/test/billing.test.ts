/**
 * Nexum Pro through Stripe: who counts as Pro, the signed webhook, sync
 * refused without Pro, the checkout request, and cancelling on account
 * deletion. Stripe's API is stubbed; nothing leaves the test.
 */
import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isPro, verifySignature } from "../src/billing";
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

/** A `Stripe-Signature` header for `body`, signed now with the test secret. */
async function sign(body: string, t = Math.floor(Date.now() / 1000)): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode("whsec_test"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)),
  );
  return `t=${t},v1=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Sends a `customer.subscription.updated` event for `user`; `signature` overrides the real one. */
async function hook(
  user: string,
  sub: Record<string, unknown>,
  created = 1_800_000_000,
  signature?: string,
) {
  const body = JSON.stringify({
    type: "customer.subscription.updated",
    created,
    data: {
      object: {
        object: "subscription",
        id: `sub_${user}`,
        customer: `cus_${user}`,
        metadata: { user_id: user },
        ...sub,
      },
    },
  });
  return SELF.fetch(`${BASE}/billing/webhook`, {
    method: "POST",
    headers: { "stripe-signature": signature ?? (await sign(body)) },
    body,
  });
}

/** Sends a signed event of `type` with `object`. */
async function event(type: string, object: Record<string, unknown>) {
  const body = JSON.stringify({ type, created: 1_800_000_500, data: { object } });
  return SELF.fetch(`${BASE}/billing/webhook`, {
    method: "POST",
    headers: { "stripe-signature": await sign(body) },
    body,
  });
}

/** A subscription item on `price`. */
const items = (price: string, end = 1_900_000_000) => ({
  data: [{ price: { id: price }, current_period_end: end }],
});

/** The plan `/v1/plan` reports for `user`. */
async function plan(user: string) {
  const r = await v1("plan", {}, await token({ sub: user }));
  return (await r.json()) as { pro: boolean; status: string | null; plan: string | null };
}

describe("isPro", () => {
  const row = (status: string, endsAt: string | null = null) => ({
    stripeId: "sub_1",
    customerId: null,
    status,
    priceId: null,
    renewsAt: null,
    endsAt,
    trialEndsAt: null,
  });
  it("trial, paid and retrying count; ended, unpaid and paused don't", () => {
    for (const s of ["trialing", "active", "past_due"]) expect(isPro(row(s))).toBe(true);
    for (const s of ["canceled", "unpaid", "paused", "incomplete"])
      expect(isPro(row(s))).toBe(false);
    expect(isPro(null)).toBe(false);
  });
  it("cancelled stays Pro until its end date", () => {
    expect(isPro(row("active", "2030-01-01T00:00:00Z"), Date.parse("2029-12-31"))).toBe(true);
    expect(isPro(row("active", "2030-01-01T00:00:00Z"), Date.parse("2030-01-02"))).toBe(false);
  });
});

describe("verifySignature", () => {
  it("refuses an old timestamp even with the right MAC", async () => {
    const old = Math.floor(Date.now() / 1000) - 3600;
    expect(await verifySignature("whsec_test", await sign("{}", old), "{}")).toBe(false);
    expect(await verifySignature("whsec_test", await sign("{}"), "{}")).toBe(true);
    expect(await verifySignature("whsec_test", await sign("{}"), "{ }")).toBe(false);
  });
});

describe("webhook and plan", () => {
  it("a signed event makes the user Pro, with the plan from the price", async () => {
    await addUser("bill-1");
    expect((await plan("bill-1")).pro).toBe(false);
    const r = await hook("bill-1", {
      status: "trialing",
      trial_end: 1_800_100_000,
      items: items("price_m"),
    });
    expect(r.status).toBe(204);
    expect(await plan("bill-1")).toMatchObject({
      pro: true,
      status: "trialing",
      plan: "monthly",
      trialEndsAt: new Date(1_800_100_000_000).toISOString(),
    });
  });

  it("a bad signature is refused and stores nothing", async () => {
    await addUser("bill-2");
    const r = await hook("bill-2", { status: "active" }, undefined, "t=1,v1=00");
    expect(r.status).toBe(401);
    expect((await plan("bill-2")).pro).toBe(false);
  });

  it("an older event doesn't undo a newer one", async () => {
    await addUser("bill-3");
    await hook("bill-3", { status: "canceled" }, 1_800_000_200);
    await hook("bill-3", { status: "active" }, 1_800_000_100);
    expect((await plan("bill-3")).status).toBe("canceled");
  });

  it("an event for a deleted account (no user row) stores nothing", async () => {
    // Deleting the account cancels the subscription; Stripe's late
    // `deleted` event must not bring the row (and the customer link) back.
    const r = await hook("bill-gone", { status: "canceled" });
    expect(r.status).toBe(204);
    const row = await env.AUTH_DB.prepare('SELECT 1 FROM "subscription" WHERE "userId" = ?1')
      .bind("bill-gone")
      .first();
    expect(row).toBeNull();
  });

  it("cancel at period end shows the end date instead of a renewal", async () => {
    await addUser("bill-7");
    await hook("bill-7", { status: "active", cancel_at: 1_900_000_000, items: items("price_y") });
    expect(await plan("bill-7")).toMatchObject({
      pro: true,
      plan: "yearly",
      renewsAt: null,
      endsAt: new Date(1_900_000_000_000).toISOString(),
    });
  });
});

describe("sync needs Pro", () => {
  it("without Pro sync is refused with 402; with it, it runs", async () => {
    await addUser("bill-4");
    const tok = await token({ sub: "bill-4" });
    const before = await v1("trust_get", {}, tok);
    expect(before.status).toBe(402);
    expect(await before.json()).toEqual({ message: "pro_required" });
    await hook("bill-4", { status: "active" });
    expect((await v1("trust_get", {}, tok)).status).toBe(200);
  });
});

describe("Stripe calls", () => {
  let calls: { url: string; method: string; form: Record<string, string> }[] = [];
  beforeEach(() => {
    calls = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input, init);
      if (!req.url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      calls.push({
        url: req.url,
        method: req.method,
        form: Object.fromEntries(new URLSearchParams(await req.text())),
      });
      // A charge lookup (dispute, fraud warning) answers with the customer it names.
      if (req.url.includes("/v1/charges/"))
        return Response.json({ customer: `cus_${req.url.split("/charges/ch_")[1]}` });
      return Response.json({
        url: "https://billing.stripe.com/p/session/1",
        client_secret: "cs_1_secret_x",
      });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  /** Asks for a checkout as `user`. */
  async function buy(user: string, plan: string) {
    return SELF.fetch(`${BASE}/v1/checkout`, {
      method: "POST",
      headers: { authorization: `Bearer ${await token({ sub: user })}` },
      body: JSON.stringify({ plan }),
    });
  }

  it("a first checkout has the price, the user id, Managed Payments and the trial", async () => {
    await addUser("bill-5");
    const r = await buy("bill-5", "yearly");
    expect(await r.json()).toEqual({ url: `${BASE}/billing/checkout#cs_1_secret_x` });
    expect(calls[0].url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(calls[0].form).toMatchObject({
      mode: "subscription",
      "managed_payments[enabled]": "true",
      "line_items[0][price]": "price_y",
      "subscription_data[metadata][user_id]": "bill-5",
      "subscription_data[trial_period_days]": "14",
      customer_email: "bill-5@example.com",
      ui_mode: "embedded_page",
      return_url: `${BASE}/billing/done`,
      "branding_settings[background_color]": "#1a1a1a",
    });
    // Dynamic payment methods: Stripe picks them from the Dashboard.
    expect(calls[0].form).not.toHaveProperty("payment_method_types[0]");
  });

  it("someone who had a subscription gets no second trial and keeps their customer", async () => {
    await addUser("bill-8");
    await hook("bill-8", { status: "canceled" });
    await buy("bill-8", "monthly");
    expect(calls[0].form["subscription_data[trial_period_days]"]).toBeUndefined();
    expect(calls[0].form.customer).toBe("cus_bill-8");
  });

  it("a Pro user can't start a second subscription", async () => {
    await addUser("bill-9");
    await hook("bill-9", { status: "active" });
    expect((await buy("bill-9", "monthly")).status).toBe(409);
    expect(calls).toEqual([]);
  });

  it("deleting the account cancels a running subscription first", async () => {
    await addUser("bill-6");
    await hook("bill-6", { status: "active" });
    const r = await v1("account_delete", {}, await token({ sub: "bill-6" }));
    expect(r.status).toBe(204);
    expect(calls).toEqual([
      { url: "https://api.stripe.com/v1/subscriptions/sub_bill-6", method: "DELETE", form: {} },
    ]);
  });

  it("a full refund, a dispute or a fraud warning ends Pro at once", async () => {
    for (const [user, send] of [
      [
        "risk-1",
        () =>
          event("charge.refunded", { object: "charge", refunded: true, customer: "cus_risk-1" }),
      ],
      ["risk-2", () => event("charge.dispute.created", { object: "dispute", charge: "ch_risk-2" })],
      ["risk-3", () => event("radar.early_fraud_warning.created", { charge: "ch_risk-3" })],
    ] as const) {
      await addUser(user);
      await hook(user, { status: "active" });
      expect((await send()).status).toBe(204);
      expect(calls.at(-1)).toMatchObject({
        url: `https://api.stripe.com/v1/subscriptions/sub_${user}`,
        method: "DELETE",
      });
      expect((await plan(user)).pro).toBe(false);
    }
  });

  it("a partial refund keeps Pro", async () => {
    await addUser("risk-4");
    await hook("risk-4", { status: "active" });
    await event("charge.refunded", { object: "charge", refunded: false, customer: "cus_risk-4" });
    expect(calls).toEqual([]);
    expect((await plan("risk-4")).pro).toBe(true);
  });
});

describe("checkout page", () => {
  it("loads Stripe.js under a CSP that allows only Stripe besides its own script", async () => {
    const r = await SELF.fetch(`${BASE}/billing/checkout`);
    const csp = r.headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/script-src 'nonce-[^']+' https:\/\/js\.stripe\.com /);
    expect(csp).toContain("frame-ancestors 'none'");
    const html = await r.text();
    expect(html).toContain('src="https://js.stripe.com/v3/"');
    expect(html).toContain('"pk_test_x"');
  });

  it("never puts a secret key into the page", async () => {
    const { default: worker } = await import("../src/index");
    const r = await worker.fetch(new Request(`${BASE}/billing/checkout`), {
      ...env,
      STRIPE_PUBLISHABLE_KEY: "sk_test_oops",
    });
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain("sk_test_oops");
  });
});
