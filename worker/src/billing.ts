/**
 * Nexum Pro through Lemon Squeezy: Pro is sync between computers. The app asks
 * for a hosted checkout (opened in the browser, tied to the account through
 * `custom_data.user_id`); Lemon Squeezy's signed webhooks keep one
 * `subscription` row per user in D1; sync routes check that row. The trial
 * (14 days) is set on the Lemon Squeezy product, not here. Card details never
 * reach this server.
 */
import type { Env } from "./env";
import { HttpError } from "./errors";

/** Lemon Squeezy's API. */
const API = "https://api.lemonsqueezy.com/v1";

/** The two prices. */
export type PlanName = "monthly" | "yearly";

/** One user's subscription, as stored. */
type Row = {
  lsId: string;
  status: string;
  variantId: string | null;
  renewsAt: string | null;
  endsAt: string | null;
  trialEndsAt: string | null;
};

/** What the app is told about the caller's plan. */
export type Plan = {
  pro: boolean;
  /** Lemon Squeezy's status (`on_trial`, `active`, `cancelled`…), or null with no subscription. */
  status: string | null;
  plan: PlanName | null;
  renewsAt: string | null;
  endsAt: string | null;
  trialEndsAt: string | null;
};

/**
 * Whether `row` gives Pro at `now`: on trial, paid, or still being retried
 * after a failed payment; a cancelled one until its paid period ends.
 */
export function isPro(row: Row | null, now = Date.now()): boolean {
  if (!row) return false;
  if (["on_trial", "active", "past_due"].includes(row.status)) return true;
  return row.status === "cancelled" && !!row.endsAt && Date.parse(row.endsAt) > now;
}

/** The caller's stored subscription. */
async function rowFor(env: Env, sub: string): Promise<Row | null> {
  return env.AUTH_DB.prepare(
    'SELECT "lsId", "status", "variantId", "renewsAt", "endsAt", "trialEndsAt" FROM "subscription" WHERE "userId" = ?',
  )
    .bind(sub)
    .first<Row>();
}

/** The caller's plan, for the app. */
export async function planFor(env: Env, sub: string): Promise<Plan> {
  const row = await rowFor(env, sub);
  const plan: PlanName | null =
    row?.variantId === env.LEMONSQUEEZY_VARIANT_YEARLY
      ? "yearly"
      : row?.variantId === env.LEMONSQUEEZY_VARIANT_MONTHLY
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

/** A Lemon Squeezy API call with the store's key; refuses when billing isn't set up. */
async function ls(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  if (!env.LEMONSQUEEZY_API_KEY) throw new HttpError(503, "billing_not_set_up");
  return fetch(`${API}${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.api+json",
      "content-type": "application/vnd.api+json",
      authorization: `Bearer ${env.LEMONSQUEEZY_API_KEY}`,
    },
  });
}

/** A hosted checkout for `plan`, tied to the caller; returns its URL. */
export async function checkout(env: Env, sub: string, plan: unknown): Promise<string> {
  const variant =
    plan === "yearly"
      ? env.LEMONSQUEEZY_VARIANT_YEARLY
      : plan === "monthly"
        ? env.LEMONSQUEEZY_VARIANT_MONTHLY
        : null;
  if (variant === null) throw new HttpError(400, "plan must be monthly or yearly");
  if (!variant || !env.LEMONSQUEEZY_STORE_ID) throw new HttpError(503, "billing_not_set_up");
  const user = await env.AUTH_DB.prepare('SELECT "email" FROM "user" WHERE id = ?')
    .bind(sub)
    .first<{ email: string }>();
  const r = await ls(env, "/checkouts", {
    method: "POST",
    body: JSON.stringify({
      data: {
        type: "checkouts",
        attributes: {
          checkout_data: { ...(user ? { email: user.email } : {}), custom: { user_id: sub } },
          product_options: { redirect_url: `${env.BASE_URL}/billing/done` },
        },
        relationships: {
          store: { data: { type: "stores", id: env.LEMONSQUEEZY_STORE_ID } },
          variant: { data: { type: "variants", id: variant } },
        },
      },
    }),
  });
  const url = r.ok
    ? ((await r.json()) as { data?: { attributes?: { url?: string } } }).data?.attributes?.url
    : undefined;
  if (!url) {
    console.error("checkout failed", r.status);
    throw new HttpError(502, "checkout_failed");
  }
  return url;
}

/** A fresh customer-portal link (Lemon Squeezy's links expire after a day). */
export async function portal(env: Env, sub: string): Promise<string> {
  const row = await rowFor(env, sub);
  if (!row) throw new HttpError(404, "no subscription");
  const r = await ls(env, `/subscriptions/${encodeURIComponent(row.lsId)}`);
  const url = r.ok
    ? (
        (await r.json()) as {
          data?: { attributes?: { urls?: { customer_portal?: string } } };
        }
      ).data?.attributes?.urls?.customer_portal
    : undefined;
  if (!url) throw new HttpError(502, "portal_failed");
  return url;
}

/**
 * Cancels the caller's subscription at Lemon Squeezy and forgets it, when the
 * account is deleted, so nobody keeps paying for an account that is gone.
 */
export async function cancelFor(env: Env, sub: string): Promise<void> {
  const row = await rowFor(env, sub);
  if (row && isPro(row) && row.status !== "cancelled") {
    const r = await ls(env, `/subscriptions/${encodeURIComponent(row.lsId)}`, {
      method: "DELETE",
    });
    // Refused if Lemon Squeezy didn't cancel: the user must not be billed for a deleted account.
    if (!r.ok) throw new HttpError(502, "cancel_failed");
  }
  await env.AUTH_DB.prepare('DELETE FROM "subscription" WHERE "userId" = ?').bind(sub).run();
}

/** Hex HMAC-SHA256 of `body` under `secret`. */
async function hmacHex(secret: string, body: ArrayBuffer): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The webhook body fields this server reads. */
type Hook = {
  meta?: { event_name?: string; custom_data?: { user_id?: unknown } };
  data?: {
    type?: string;
    id?: string;
    attributes?: {
      status?: string;
      variant_id?: number | string;
      renews_at?: string | null;
      ends_at?: string | null;
      trial_ends_at?: string | null;
      updated_at?: string;
    };
  };
};

/**
 * Lemon Squeezy's webhook: checks the `X-Signature` HMAC over the raw body,
 * then stores subscription events for the user named in `custom_data` (set
 * by `checkout`). An older event than the stored one is ignored (they can
 * arrive out of order). Anything else is acknowledged and dropped.
 */
export async function webhook(req: Request, env: Env): Promise<Response> {
  if (!env.LEMONSQUEEZY_WEBHOOK_SECRET) return new Response("not set up", { status: 503 });
  const raw = await req.arrayBuffer();
  const given = new TextEncoder().encode(req.headers.get("x-signature") ?? "");
  const want = new TextEncoder().encode(await hmacHex(env.LEMONSQUEEZY_WEBHOOK_SECRET, raw));
  if (given.byteLength !== want.byteLength || !crypto.subtle.timingSafeEqual(given, want))
    return new Response("bad signature", { status: 401 });
  let hook: Hook;
  try {
    hook = JSON.parse(new TextDecoder().decode(raw)) as Hook;
  } catch {
    return new Response("bad body", { status: 400 });
  }
  const userId = hook.meta?.custom_data?.user_id;
  const d = hook.data;
  const a = d?.attributes;
  // Invoice events (`subscription_payment_*`) carry `subscription-invoices`: the
  // matching `subscription_updated` has the status, so they are skipped.
  if (typeof userId !== "string" || d?.type !== "subscriptions" || !d.id || !a?.status)
    return new Response(null, { status: 204 });
  const updated = Date.parse(a.updated_at ?? "") || Date.now();
  await env.AUTH_DB.prepare(
    `INSERT INTO "subscription" ("userId", "lsId", "status", "variantId", "renewsAt", "endsAt", "trialEndsAt", "updatedAt")
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT ("userId") DO UPDATE SET
       "lsId" = excluded."lsId", "status" = excluded."status", "variantId" = excluded."variantId",
       "renewsAt" = excluded."renewsAt", "endsAt" = excluded."endsAt",
       "trialEndsAt" = excluded."trialEndsAt", "updatedAt" = excluded."updatedAt"
     WHERE excluded."updatedAt" >= "subscription"."updatedAt"`,
  )
    .bind(
      userId,
      d.id,
      a.status,
      a.variant_id === undefined ? null : String(a.variant_id),
      a.renews_at ?? null,
      a.ends_at ?? null,
      a.trial_ends_at ?? null,
      updated,
    )
    .run();
  return new Response(null, { status: 204 });
}
