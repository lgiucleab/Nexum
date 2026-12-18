/**
 * The Nexum sync Worker. Routes:
 * - `/api/auth/*`: Better Auth (GitHub/Google/email-code sign-in, the OAuth provider
 *   the desktop app signs in through, JWKS).
 * - `GET /login`, `GET /consent`, `GET /privacy`: the pages Better Auth sends the browser to.
 * - `POST /email/send`, `POST /email/verify`: the app's in-app email sign-in (code emailed, then
 *   code in, authorization code out).
 * - `POST /v1/<fn>`: a sync call, forwarded to the caller's `UserSync`.
 * - `POST /v1/account_delete`: erases the caller's data and sign-in rows, leaving a tombstone.
 * - `GET /v1/live`: the caller's "pull now" WebSocket.
 * - `GET /v1/relay/desktop|phone?channel=`, `POST /v1/relay/register|forget?channel=`:
 *   phone control (see `relay.ts`); only `phone` needs no token.
 * Sync routes need a valid access token; the user is its `sub`.
 */
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { issuerOf, makeAuth, resourceOf, type Auth } from "./auth";
import type { Env } from "./env";
import { HttpError } from "./errors";
import { sendCode } from "./email";
import {
  billingBackPage,
  billingCheckoutPage,
  billingDonePage,
  consentPage,
  loginPage,
  pickLang,
  privacyPage,
} from "./pages";
import { cancelFor, checkout, planFor, portal, requirePro, webhook } from "./billing";
import { verifyAccess, type Claims } from "./verify";

export { Relay } from "./relay";
export { UserSync } from "./user";

let auth: Auth | null = null;

/** The Better Auth instance, built once per isolate. */
const authFor = (env: Env) => (auth ??= makeAuth(env));

/** Verifies the request's bearer token. */
async function caller(req: Request, env: Env): Promise<Claims> {
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) throw new HttpError(401, "unauthorized");
  const keys = async () => (await authFor(env).api.getJwks()) as never;
  return verifyAccess(token, keys, issuerOf(env), resourceOf(env), env.NEXUM_CLIENT_ID);
}

/** The caller's Durable Object. */
const stubFor = (env: Env, sub: string) => env.USER.get(env.USER.idFromName(sub));

/**
 * The app already picked GitHub or Google: start that sign-in here and
 * redirect, so the browser never paints the chooser page first. Falls back to
 * the page (which retries from the browser) if Better Auth refuses.
 */
async function startSocial(req: Request, env: Env, provider: string): Promise<Response> {
  const url = new URL(req.url);
  const headers = new Headers({ "content-type": "application/json", origin: env.BASE_URL });
  const cookie = req.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);
  const r = await authFor(env).handler(
    new Request(`${env.BASE_URL}/api/auth/sign-in/social`, {
      method: "POST",
      headers,
      body: JSON.stringify({ provider, oauth_query: url.search.slice(1) }),
    }),
  );
  const target = r.ok ? ((await r.json()) as { url?: string }).url : undefined;
  if (!target) return loginPage(pickLang(req.headers.get("accept-language")));
  const out = new Headers({ location: target, "referrer-policy": "no-referrer" });
  for (const c of r.headers.getSetCookie()) out.append("set-cookie", c);
  return new Response(null, { status: 302, headers: out });
}

/** One code request per address per minute (Better Auth's own limit is bypassed here). */
const RESEND_AFTER_MS = 60_000;

/**
 * Emails a sign-in code. Body: `{email, lang}`. Unlike Better Auth's route,
 * a failed send is reported (502 `email_failed`) and logged with its code.
 */
async function sendEmailCode(req: Request, env: Env): Promise<Response> {
  const refuse = (status: number, message: string) => Response.json({ message }, { status });
  const body = (await req.json().catch(() => ({}))) as { email?: unknown; lang?: unknown };
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return refuse(400, "bad_email");
  // shortcut: limits one address, not one sender spraying many; add a Rate Limiting binding if abused.
  const last = await env.AUTH_DB.prepare(
    'SELECT "createdAt" FROM verification WHERE identifier = ? ORDER BY "createdAt" DESC LIMIT 1',
  )
    .bind(`sign-in-otp-${email}`)
    .first<{ createdAt: string | number }>();
  const lastAt = last ? new Date(last.createdAt).getTime() : 0;
  if (Date.now() - lastAt < RESEND_AFTER_MS) return refuse(429, "too_many_tries");
  const otp = await authFor(env).api.createVerificationOTP({ body: { email, type: "sign-in" } });
  try {
    await sendCode(env, email, otp, typeof body.lang === "string" ? body.lang : "en");
  } catch (e) {
    console.error("sign-in email failed", (e as { code?: string }).code, (e as Error).message);
    return refuse(502, "email_failed");
  }
  return Response.json({ ok: true });
}

/**
 * Email sign-in from inside the app: checks the emailed code, then runs the
 * app's own authorize request (PKCE) as that user and returns where it
 * redirects: the app's loopback with an authorization code, which the app
 * exchanges as after a browser sign-in. Body: `{email, otp, authorize}`, the
 * last being the authorize query string the app would have opened.
 */
async function verifyEmail(req: Request, env: Env): Promise<Response> {
  const fail = (message: string) => Response.json({ message }, { status: 400 });
  let body: { email?: unknown; otp?: unknown; authorize?: unknown };
  try {
    body = await req.json();
  } catch {
    return fail("bad_request");
  }
  const { email, otp, authorize } = body;
  if (typeof email !== "string" || typeof otp !== "string" || typeof authorize !== "string")
    return fail("bad_request");
  const auth = authFor(env);
  const signedIn = await auth.handler(
    new Request(`${env.BASE_URL}/api/auth/sign-in/email-otp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: env.BASE_URL,
        // The code check is rate limited per caller, not one bucket for all.
        "cf-connecting-ip": req.headers.get("cf-connecting-ip") ?? "",
      },
      body: JSON.stringify({ email, otp }),
    }),
  );
  if (!signedIn.ok) {
    const code = ((await signedIn.json().catch(() => ({}))) as { code?: string }).code;
    return fail(
      code === "OTP_EXPIRED"
        ? "code_expired"
        : code === "TOO_MANY_ATTEMPTS"
          ? "too_many_tries"
          : "bad_code",
    );
  }
  // Not signed out afterwards: the authorization code is tied to this
  // session, and the app's token exchange fails once it is gone.
  const cookie = signedIn.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const authorized = await auth.handler(
    new Request(`${env.BASE_URL}/api/auth/oauth2/authorize?${authorize}`, { headers: { cookie } }),
  );
  let location = authorized.headers.get("location") ?? "";
  // The consent step ("Allow Nexum to sync?") is moot here: the person typed
  // the code into Nexum itself. Accept it for them.
  if (location.startsWith("/consent?")) {
    const consented = await auth.handler(
      new Request(`${env.BASE_URL}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie, origin: env.BASE_URL },
        body: JSON.stringify({ accept: true, oauth_query: location.slice("/consent?".length) }),
      }),
    );
    location = consented.ok ? (((await consented.json()) as { url?: string }).url ?? "") : "";
  }
  // Only ever hand back the app's own loopback redirect, never a page or another site.
  const redirect = new URLSearchParams(authorize).get("redirect_uri") ?? "";
  const loopback = URL.canParse(redirect) && new URL(redirect).hostname === "127.0.0.1";
  if (!loopback || !location.startsWith(`${redirect}?`)) return fail("sign_in_failed");
  return Response.json({ location });
}

/** Routes one request. */
async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (path.startsWith("/api/auth/")) return authFor(env).handler(req);
  if (req.method === "GET" && path === "/login") {
    const provider = url.searchParams.get("provider");
    if (provider === "github" || provider === "google") return startSocial(req, env, provider);
    return loginPage(pickLang(req.headers.get("accept-language")));
  }
  if (req.method === "POST" && path === "/email/send") return sendEmailCode(req, env);
  if (req.method === "POST" && path === "/email/verify") return verifyEmail(req, env);
  if (req.method === "GET" && path === "/privacy")
    return privacyPage(pickLang(req.headers.get("accept-language")));
  if (req.method === "GET" && path === "/consent") {
    // Render only for a query Better Auth signed (it posts it back on Allow).
    const ctx = await authFor(env).$context;
    if (!(await verifyOAuthQueryParams(url.search.slice(1), ctx.secret)))
      return new Response("invalid request", { status: 400 });
    return consentPage(pickLang(req.headers.get("accept-language")));
  }
  if (req.method === "POST" && path === "/billing/webhook") return webhook(req, env);
  if (req.method === "GET" && path === "/billing/done")
    return billingDonePage(pickLang(req.headers.get("accept-language")));
  if (req.method === "GET" && path === "/billing/checkout") {
    const key = env.STRIPE_PUBLISHABLE_KEY ?? "";
    // Only a publishable key may go into a public page, never a secret one pasted by mistake.
    if (!key.startsWith("pk_")) return new Response("billing_not_set_up", { status: 503 });
    return billingCheckoutPage(pickLang(req.headers.get("accept-language")), key);
  }
  if (req.method === "GET" && path === "/billing/back")
    return billingBackPage(pickLang(req.headers.get("accept-language")));
  if (req.method === "POST" && path === "/v1/plan") {
    const { sub } = await caller(req, env);
    return Response.json(await planFor(env, sub));
  }
  if (req.method === "POST" && path === "/v1/checkout") {
    const { sub } = await caller(req, env);
    const body = (await req.json().catch(() => ({}))) as { plan?: unknown };
    return Response.json({ url: await checkout(env, sub, body.plan) });
  }
  if (req.method === "POST" && path === "/v1/billing_portal") {
    const { sub } = await caller(req, env);
    return Response.json({ url: await portal(env, sub) });
  }
  if (req.method === "GET" && path === "/v1/live") {
    const { sub, exp } = await caller(req, env);
    await requirePro(env, sub);
    const headers = new Headers(req.headers);
    headers.set("x-token-exp", String(exp));
    return stubFor(env, sub).fetch(new Request(req, { headers }));
  }
  const relayWho = path.match(/^\/v1\/relay\/(desktop|phone|register|forget)$/)?.[1];
  if (relayWho) {
    const channel = url.searchParams.get("channel") ?? "";
    if (!/^[0-9a-f]{32}$/.test(channel)) throw new HttpError(400, "bad channel");
    const headers = new Headers(req.headers);
    // Only the Worker sets these: a phone can't claim to be the owner.
    headers.delete("x-sub");
    headers.delete("x-token-exp");
    if (relayWho !== "phone") {
      const { sub, exp } = await caller(req, env);
      headers.set("x-sub", sub);
      headers.set("x-token-exp", String(exp));
    }
    const stub = env.RELAY.get(env.RELAY.idFromName(channel));
    return stub.fetch(new Request(`http://relay/${relayWho}`, { method: req.method, headers }));
  }
  if (req.method === "POST" && path === "/v1/account_delete") {
    const { sub } = await caller(req, env);
    // First, so a failed cancel leaves the account (and the user can retry) rather than a paid ghost.
    await cancelFor(env, sub);
    await stubFor(env, sub).erase();
    // Auth rows after the erase: the tombstone already refuses the access token.
    const d = env.AUTH_DB;
    await d.batch([
      ...["oauthAccessToken", "oauthRefreshToken", "oauthConsent", "session", "account"].map((t) =>
        d.prepare(`DELETE FROM "${t}" WHERE "userId" = ?`).bind(sub),
      ),
      d.prepare('DELETE FROM "user" WHERE id = ?').bind(sub),
    ]);
    return new Response(null, { status: 204 });
  }
  const fn = path.match(/^\/v1\/([a-z_]+)$/)?.[1];
  if (req.method === "POST" && fn) {
    const { sub } = await caller(req, env);
    await requirePro(env, sub);
    let args: unknown;
    try {
      args = await req.json();
    } catch {
      throw new HttpError(400, "body must be JSON");
    }
    const id = req.headers.get("x-nexum-device");
    const key = req.headers.get("x-nexum-device-key");
    return stubFor(env, sub).callAs(fn, args, id && key ? { id, key } : null);
  }
  return new Response("not found", { status: 404 });
}

export default {
  /** Entry point: routes, and turns refusals into `{message}` JSON. */
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await route(req, env);
    } catch (e) {
      if (e instanceof HttpError)
        return Response.json({ message: e.message }, { status: e.status });
      throw e;
    }
  },
} satisfies ExportedHandler<Env>;
