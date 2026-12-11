/**
 * The Worker's routes: Better Auth's authorize endpoint (which redirects
 * only to the app's loopback, never elsewhere), the sign-in chooser and
 * consent pages, and the token check in front of the sync API.
 */
import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { issuerOf, makeAuth, resourceOf } from "../src/auth";

const BASE = env.BASE_URL;

/** A token from Better Auth's own signing keys, with claims overridden by `claims`. */
async function token(claims: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: "user-1",
    iss: issuerOf(env),
    aud: resourceOf(env),
    azp: env.NEXUM_CLIENT_ID,
    iat: now,
    exp: now + 600,
    ...claims,
  };
  const r = await makeAuth(env).api.signJWT({ body: { payload } });
  return r.token;
}

/** POSTs `/v1/<fn>` with `args` and bearer `tok`. */
const v1 = (fn: string, args: unknown, tok?: string) =>
  SELF.fetch(`${BASE}/v1/${fn}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    body: JSON.stringify(args),
  });

/** An authorize URL for the app with `redirect`. */
function authorize(redirect: string) {
  const u = new URL(`${BASE}/api/auth/oauth2/authorize`);
  u.search = new URLSearchParams({
    response_type: "code",
    client_id: env.NEXUM_CLIENT_ID,
    redirect_uri: redirect,
    scope: env.DESKTOP_SCOPE,
    state: "st",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    resource: resourceOf(env),
  }).toString();
  return u.toString();
}

describe("sync API token check", () => {
  it("no token is 401", async () => {
    const r = await v1("state", {});
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ message: "unauthorized" });
  });

  it("a garbage token is 401", async () => {
    expect((await v1("state", {}, "not.a.jwt")).status).toBe(401);
  });

  it("a valid token reaches the user's own object", async () => {
    const a = await token({ sub: "user-a" });
    const b = await token({ sub: "user-b" });
    expect(
      (await v1("trust_put", { expected_version: 0, list: { entries: [], version: 2 } }, a)).status,
    ).toBe(200);
    expect(await (await v1("trust_get", {}, a)).json()).toEqual({ entries: [], version: 2 });
    expect(await (await v1("trust_get", {}, b)).json()).toBeNull();
  });

  it("an expired token is 401", async () => {
    const old = await token({ exp: Math.floor(Date.now() / 1000) - 10 });
    expect((await v1("state", {}, old)).status).toBe(401);
  });

  it("a token for another audience is 401", async () => {
    expect((await v1("state", {}, await token({ aud: "https://elsewhere.example" }))).status).toBe(
      401,
    );
  });

  it("a token from another issuer is 401", async () => {
    expect((await v1("state", {}, await token({ iss: "https://evil.example" }))).status).toBe(401);
  });

  it("an unknown function is 404", async () => {
    expect((await v1("drop_tables", {}, await token())).status).toBe(404);
  });

  it("the ping socket needs a token and then upgrades", async () => {
    const headers = { Upgrade: "websocket" };
    expect((await SELF.fetch(`${BASE}/v1/live`, { headers })).status).toBe(401);
    const r = await SELF.fetch(`${BASE}/v1/live`, {
      headers: { ...headers, authorization: `Bearer ${await token()}` },
    });
    expect(r.status).toBe(101);
    r.webSocket?.accept();
    r.webSocket?.close();
  });
});

describe("sign-in", () => {
  it("authorize for the app's loopback goes to the chooser page", async () => {
    const r = await SELF.fetch(authorize("http://127.0.0.1:53690/callback"), {
      redirect: "manual",
    });
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get("location")!, BASE);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("sig")).toBeTruthy();
  });

  it("authorize keeps the provider hint for the login page", async () => {
    const r = await SELF.fetch(
      authorize("http://127.0.0.1:53690/callback") + "&provider=github&prompt=login",
      {
        redirect: "manual",
      },
    );
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get("location")!, BASE);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("provider")).toBe("github");
  });

  it("the app's client row allows every scope the desktop app asks for", async () => {
    const row = await env.AUTH_DB.prepare('SELECT "scopes" FROM "oauthClient" WHERE "clientId" = ?')
      .bind(env.NEXUM_CLIENT_ID)
      .first<{ scopes: string }>();
    const allowed: string[] = JSON.parse(row!.scopes);
    expect(env.DESKTOP_SCOPE.split(" ").filter((s) => !allowed.includes(s))).toEqual([]);
  });

  it("authorize never redirects to a non-loopback redirect_uri", async () => {
    const r = await SELF.fetch(authorize("http://evil.example/callback"), { redirect: "manual" });
    const loc = r.headers.get("location") ?? "";
    expect(loc).not.toContain("evil.example");
    expect(loc).not.toContain("/login");
  });

  it("the chooser page speaks Spanish when asked", async () => {
    const r = await SELF.fetch(`${BASE}/login?sig=x`, {
      headers: { "Accept-Language": "es-ES,es;q=0.9" },
    });
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("Continuar con GitHub");
    expect(html).toContain("Continuar con Google");
    expect(html).toContain('lang="es"');
  });

  it("the chooser page defaults to English", async () => {
    const html = await (await SELF.fetch(`${BASE}/login?sig=x`)).text();
    expect(html).toContain("Continue with GitHub");
    expect(html).toContain('lang="en"');
  });

  it("the consent page refuses a query without a valid signature", async () => {
    const r = await SELF.fetch(`${BASE}/consent?client_id=nexum-desktop&sig=forged`);
    expect(r.status).toBe(400);
  });

  it("unknown paths are 404", async () => {
    expect((await SELF.fetch(`${BASE}/admin`)).status).toBe(404);
  });
});
