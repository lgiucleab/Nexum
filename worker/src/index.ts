/**
 * The Nexum sync Worker. Routes:
 * - `/api/auth/*`: Better Auth (GitHub/Google sign-in, the OAuth provider
 *   the desktop app signs in through, JWKS).
 * - `GET /login`, `GET /consent`, `GET /privacy`: the pages Better Auth sends the browser to.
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
import { consentPage, loginPage, pickLang, privacyPage } from "./pages";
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

/** Routes one request. */
async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (path.startsWith("/api/auth/")) return authFor(env).handler(req);
  if (req.method === "GET" && path === "/login")
    return loginPage(pickLang(req.headers.get("accept-language")));
  if (req.method === "GET" && path === "/privacy")
    return privacyPage(pickLang(req.headers.get("accept-language")));
  if (req.method === "GET" && path === "/consent") {
    // Render only for a query Better Auth signed (it posts it back on Allow).
    const ctx = await authFor(env).$context;
    if (!(await verifyOAuthQueryParams(url.search.slice(1), ctx.secret)))
      return new Response("invalid request", { status: 400 });
    return consentPage(pickLang(req.headers.get("accept-language")));
  }
  if (req.method === "GET" && path === "/v1/live") {
    const { sub, exp } = await caller(req, env);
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
    try {
      await stubFor(env, sub).erase();
    } catch (e) {
      // An RPC error loses its class, so a tombstoned object is told by message.
      if (e instanceof Error && e.message === "account deleted")
        throw new HttpError(401, "account deleted");
      throw e;
    }
    // Auth rows after the erase: the tombstone already refuses the access token.
    // shortcut: if this batch fails the rows stay (a retry is refused by the tombstone); sweep orphans if it ever happens.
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
    let args: unknown;
    try {
      args = await req.json();
    } catch {
      throw new HttpError(400, "body must be JSON");
    }
    return stubFor(env, sub).call(fn, args);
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
