/**
 * Nexum Pro through Stripe Managed Payments (Stripe is the merchant of record
 * and handles tax): Pro is sync between computers. The app asks for a
 * Checkout Session tied to the account (`subscription_data.metadata.user_id`);
 * Stripe's signed webhooks keep one `subscription` row per user in D1; sync
 * routes check that row. Card details never reach this server.
 */
import type { Env } from "./env";
import { HttpError } from "./errors";

/** Stripe's API, and the API version the field shapes below follow. */
const API = "https://api.stripe.com/v1";
const STRIPE_VERSION = "2026-11-18.endive";
/** Free trial for a first subscription; someone who had one before pays from day one. */
const TRIAL_DAYS = 14;
/** Tags this app's sessions in Stripe's Dashboard (Stripe asks for an 8-letter random suffix). */
const INTEGRATION_ID = "nexum-desktop-pro-qkzwtbmr";
/** How old a webhook signature may be, in seconds (Stripe's own default). */
const TOLERANCE = 300;

/** The two prices. */
export type PlanName = "monthly" | "yearly";

/** One user's subscription, as stored. */
type Row = {
  stripeId: string;
  customerId: string | null;
  status: string;
  priceId: string | null;
  renewsAt: string | null;
  endsAt: string | null;
  trialEndsAt: string | null;
};

/** What the app is told about the caller's plan. */
export type Plan = {
  pro: boolean;
  /** Stripe's status (`trialing`, `active`, `past_due`, `canceled`…), or null with no subscription. */
  status: string | null;
  plan: PlanName | null;
  renewsAt: string | null;
  /** Set when the subscription is cancelled: Pro stays until then. */
  endsAt: string | null;
  trialEndsAt: string | null;
};

/**
 * Whether `row` gives Pro at `now`: on trial, paid, or still being retried
 * after a failed payment, and not past a cancellation date (a guard in case
 * Stripe's final `deleted` event is late).
 */
export function isPro(row: Row | null, now = Date.now()): boolean {
  if (!row || !["trialing", "active", "past_due"].includes(row.status)) return false;
  return !row.endsAt || Date.parse(row.endsAt) > now;
}

/** The caller's stored subscription. */
async function rowFor(env: Env, sub: string): Promise<Row | null> {
  return env.AUTH_DB.prepare(
    'SELECT "stripeId", "customerId", "status", "priceId", "renewsAt", "endsAt", "trialEndsAt" FROM "subscription" WHERE "userId" = ?',
  )
    .bind(sub)
    .first<Row>();
}

/** The caller's plan, for the app. */
export async function planFor(env: Env, sub: string): Promise<Plan> {
  const row = await rowFor(env, sub);
  const plan: PlanName | null =
    row?.priceId === env.STRIPE_PRICE_YEARLY
      ? "yearly"
      : row?.priceId === env.STRIPE_PRICE_MONTHLY
        ? "monthly"
        : null;
  return {
    pro: isPro(row),
    status: row?.status ?? null,
    plan,
    renewsAt: row?.renewsAt ?? null,
    endsAt: row?.endsAt ?? null,
    trialEndsAt: row?.trialEndsAt ?? null,
  };
}

/**
 * Refuses sync for a caller without Pro (402 `pro_required`; the app pauses
 * sync). A deleted account (its user row gone, its token not yet expired) gets
 * the tombstone's 401 instead, so the app signs out rather than asking to pay.
 */
export async function requirePro(env: Env, sub: string): Promise<void> {
  if (isPro(await rowFor(env, sub))) return;
  const user = await env.AUTH_DB.prepare('SELECT 1 FROM "user" WHERE id = ?').bind(sub).first();
  throw user ? new HttpError(402, "pro_required") : new HttpError(401, "account deleted");
}

/** A Stripe API call (form-encoded) with the secret key; refuses when billing isn't set up. */
async function stripe(
  env: Env,
  method: string,
  path: string,
  form?: Record<string, string>,
): Promise<Response> {
  if (!env.STRIPE_SECRET_KEY) throw new HttpError(503, "billing_not_set_up");
  return fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "content-type": "application/x-www-form-urlencoded",
      "stripe-version": STRIPE_VERSION,
    },
    body: form ? new URLSearchParams(form) : undefined,
  });
}

/** Nexum's colours for Stripe's embedded checkout (it draws the form itself). */
const BRANDING = {
  "branding_settings[background_color]": "#1a1a1a",
  "branding_settings[button_color]": "#f2f2f2",
  "branding_settings[border_style]": "rounded",
  "branding_settings[display_name]": "NexumAI Studio",
};

/**
 * An embedded Stripe Checkout for `plan`, tied to the caller. Returns the URL
 * of this server's checkout page with the session's client secret in the
 * fragment; the app opens it in its own small window.
 */
export async function checkout(env: Env, sub: string, plan: unknown): Promise<string> {
  const price =
    plan === "yearly"
      ? env.STRIPE_PRICE_YEARLY
      : plan === "monthly"
        ? env.STRIPE_PRICE_MONTHLY
        : null;
  if (price === null) throw new HttpError(400, "plan must be monthly or yearly");
  if (!price) throw new HttpError(503, "billing_not_set_up");
  const row = await rowFor(env, sub);
  // A second subscription would bill twice: changing plan goes through the portal.
  if (isPro(row)) throw new HttpError(409, "already_pro");
  const form: Record<string, string> = {
    mode: "subscription",
    "managed_payments[enabled]": "true",
    "line_items[0][price]": price,
    "line_items[0][quantity]": "1",
    client_reference_id: sub,
    "subscription_data[metadata][user_id]": sub,
    ui_mode: "embedded_page",
    return_url: `${env.BASE_URL}/billing/done`,
    integration_identifier: INTEGRATION_ID,
    ...BRANDING,
  };
  // Any earlier subscription (even an ended one) means the trial was used.
  if (!row) form["subscription_data[trial_period_days]"] = String(TRIAL_DAYS);
  if (row?.customerId) form.customer = row.customerId;
  else {
    const user = await env.AUTH_DB.prepare('SELECT "email" FROM "user" WHERE id = ?')
      .bind(sub)
      .first<{ email: string }>();
    if (user) form.customer_email = user.email;
  }
  if (!env.STRIPE_PUBLISHABLE_KEY) throw new HttpError(503, "billing_not_set_up");
  const r = await stripe(env, "POST", "/checkout/sessions", form);
  const secret = r.ok ? ((await r.json()) as { client_secret?: string }).client_secret : undefined;
  const url = secret && `${env.BASE_URL}/billing/checkout#${secret}`;
  if (!url) {
    console.error("checkout failed", r.status);
    throw new HttpError(502, "checkout_failed");
  }
  return url;
}

/** A fresh Stripe customer-portal link (change plan or card, cancel, invoices). */
export async function portal(env: Env, sub: string): Promise<string> {
  const row = await rowFor(env, sub);
  if (!row?.customerId) throw new HttpError(404, "no subscription");
  const r = await stripe(env, "POST", "/billing_portal/sessions", {
    customer: row.customerId,
    return_url: `${env.BASE_URL}/billing/back`,
  });
  const url = r.ok ? ((await r.json()) as { url?: string }).url : undefined;
  if (!url) throw new HttpError(502, "portal_failed");
  return url;
}

/**
 * Cancels the caller's subscription at Stripe right away and forgets it, when
 * the account is deleted, so nobody keeps paying for an account that is gone.
 */
export async function cancelFor(env: Env, sub: string): Promise<void> {
  const row = await rowFor(env, sub);
  if (row && !["canceled", "incomplete_expired"].includes(row.status)) {
    const r = await stripe(env, "DELETE", `/subscriptions/${encodeURIComponent(row.stripeId)}`);
    // Refused if Stripe didn't cancel: the user must not be billed for a deleted account.
    if (!r.ok) throw new HttpError(502, "cancel_failed");
  }
  await env.AUTH_DB.prepare('DELETE FROM "subscription" WHERE "userId" = ?').bind(sub).run();
}

/** Hex HMAC-SHA256 of `text` under `secret`. */
async function hmacHex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Checks a `Stripe-Signature` header (`t=…,v1=…`): one `v1` must be the HMAC
 * of `t.body`, and `t` must be recent so an old event can't be replayed.
 */
export async function verifySignature(
  secret: string,
  header: string,
  body: string,
  now = Date.now(),
): Promise<boolean> {
  const parts = header.split(",").map((p) => p.split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  if (!t || !/^\d+$/.test(t) || Math.abs(now / 1000 - Number(t)) > TOLERANCE) return false;
  const want = new TextEncoder().encode(await hmacHex(secret, `${t}.${body}`));
  return parts
    .filter(([k]) => k === "v1")
    .some(([, v]) => {
      const given = new TextEncoder().encode(v ?? "");
      return given.byteLength === want.byteLength && crypto.subtle.timingSafeEqual(given, want);
    });
}

/** Events that end Pro at once: a full refund, a dispute, a likely-fraud warning. */
const RISK_EVENTS = [
  "charge.refunded",
  "charge.dispute.created",
  "radar.early_fraud_warning.created",
];

/**
 * Cancels, right away, the subscription paid by the charge in a risk event.
 * The charge's customer is the user's (one customer per user here). A partial
 * refund (a goodwill credit) keeps Pro. A failed cancel answers 500, so Stripe
 * sends the event again.
 */
async function revoke(env: Env, ev: RiskEvent): Promise<Response> {
  const o = ev.data?.object;
  let charge: { customer?: unknown; refunded?: boolean } | undefined = o;
  if (ev.type === "charge.refunded") {
    if (!o?.refunded) return new Response(null, { status: 204 });
  } else {
    // A dispute or fraud warning names the charge by id: fetch it for its customer.
    if (typeof o?.charge !== "string") return new Response(null, { status: 204 });
    const r = await stripe(env, "GET", `/charges/${encodeURIComponent(o.charge)}`);
    if (!r.ok) return new Response("charge lookup failed", { status: 500 });
    charge = (await r.json()) as typeof charge;
  }
  const customer = charge?.customer;
  if (typeof customer !== "string") return new Response(null, { status: 204 });
  const row = await env.AUTH_DB.prepare(
    'SELECT "userId", "stripeId", "status" FROM "subscription" WHERE "customerId" = ?',
  )
    .bind(customer)
    .first<{ userId: string; stripeId: string; status: string }>();
  if (!row || ["canceled", "incomplete_expired"].includes(row.status))
    return new Response(null, { status: 204 });
  const r = await stripe(env, "DELETE", `/subscriptions/${encodeURIComponent(row.stripeId)}`);
  if (!r.ok) return new Response("cancel failed", { status: 500 });
  // Pro ends now, without waiting for Stripe's `customer.subscription.deleted`.
  await env.AUTH_DB.prepare('UPDATE "subscription" SET "status" = \'canceled\' WHERE "userId" = ?')
    .bind(row.userId)
    .run();
  return new Response(null, { status: 204 });
}

/** The fields read from a risk event's object (a Charge, Dispute or EarlyFraudWarning). */
type RiskEvent = {
  type?: string;
  data?: { object?: { charge?: unknown; customer?: unknown; refunded?: boolean } };
};

/** The event fields this server reads. */
type Event = {
  type?: string;
  created?: number;
  data?: {
    object?: {
      object?: string;
      id?: string;
      customer?: string;
      status?: string;
      metadata?: { user_id?: unknown };
      cancel_at?: number | null;
      trial_end?: number | null;
      current_period_end?: number;
      items?: { data?: { price?: { id?: string }; current_period_end?: number }[] };
    };
  };
};

/** A Stripe timestamp (seconds) as ISO text. */
const iso = (s: number | null | undefined) => (s ? new Date(s * 1000).toISOString() : null);

/**
 * Stripe's webhook: checks the signature, ends Pro on a refund, dispute or
 * fraud warning (`revoke`), then stores `customer.subscription.*`
 * events for the user in the subscription's metadata (set by `checkout`). An
 * older event than the stored one is ignored (they can arrive out of order).
 * Anything else is acknowledged and dropped.
 */
export async function webhook(req: Request, env: Env): Promise<Response> {
  if (!env.STRIPE_WEBHOOK_SECRET) return new Response("not set up", { status: 503 });
  const raw = await req.text();
  const signature = req.headers.get("stripe-signature") ?? "";
  if (!(await verifySignature(env.STRIPE_WEBHOOK_SECRET, signature, raw)))
    return new Response("bad signature", { status: 401 });
  let ev: Event;
  try {
    ev = JSON.parse(raw) as Event;
  } catch {
    return new Response("bad body", { status: 400 });
  }
  if (RISK_EVENTS.includes(ev.type ?? "")) return revoke(env, ev);
  const s = ev.data?.object;
  const userId = s?.metadata?.user_id;
  if (
    !ev.type?.startsWith("customer.subscription.") ||
    s?.object !== "subscription" ||
    typeof userId !== "string" ||
    !s.id ||
    !s.status
  )
    return new Response(null, { status: 204 });
  const item = s.items?.data?.[0];
  // Cancelled at the period's end: Stripe keeps it `active` with a `cancel_at` date.
  const endsAt = iso(s.cancel_at);
  const renewsAt = endsAt ? null : iso(item?.current_period_end ?? s.current_period_end);
  await env.AUTH_DB.prepare(
    `INSERT INTO "subscription" ("userId", "stripeId", "customerId", "status", "priceId", "renewsAt", "endsAt", "trialEndsAt", "updatedAt")
     -- Only for an account that still exists: deleting one cancels its
     -- subscription, and Stripe's late event must not bring the row back.
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 WHERE EXISTS (SELECT 1 FROM "user" WHERE id = ?1)
     ON CONFLICT ("userId") DO UPDATE SET
       "stripeId" = excluded."stripeId", "customerId" = excluded."customerId",
       "status" = excluded."status", "priceId" = excluded."priceId",
       "renewsAt" = excluded."renewsAt", "endsAt" = excluded."endsAt",
       "trialEndsAt" = excluded."trialEndsAt", "updatedAt" = excluded."updatedAt"
     WHERE excluded."updatedAt" >= "subscription"."updatedAt"`,
  )
    .bind(
      userId,
      s.id,
      s.customer ?? null,
      s.status,
      item?.price?.id ?? null,
      renewsAt,
      endsAt,
      s.status === "trialing" ? iso(s.trial_end) : null,
      (ev.created ?? 0) * 1000 || Date.now(),
    )
    .run();
  return new Response(null, { status: 204 });
}
