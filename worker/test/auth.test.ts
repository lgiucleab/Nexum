/**
 * The Worker's routes: Better Auth's authorize endpoint (which redirects
 * only to the app's loopback, never elsewhere), the sign-in chooser and
 * consent pages, and the token check in front of the sync API.
 */
import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeAuth, resourceOf } from "../src/auth";
import { token, v1 } from "./helpers";

const BASE = env.BASE_URL;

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

  it("the login page goes straight to the picked provider, with no page in between", async () => {
    const r = await SELF.fetch(
      authorize("http://127.0.0.1:53690/callback") + "&provider=github&prompt=login",
      { redirect: "manual" },
    );
    const login = await SELF.fetch(new URL(r.headers.get("location")!, BASE), {
      redirect: "manual",
    });
    expect(login.status).toBe(302);
    expect(new URL(login.headers.get("location")!).host).toBe("github.com");
    // Better Auth's state cookie, so the provider's callback is accepted.
    expect(login.headers.get("set-cookie")).toBeTruthy();
  });

  it("an unknown provider still shows the chooser page", async () => {
    const r = await SELF.fetch(`${BASE}/login?sig=x&provider=evil`, { redirect: "manual" });
    expect(r.status).toBe(200);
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

describe("email code sign-in", () => {
  /** Emails "sent" through Resend in this test; `failWith` makes Resend refuse. */
  let sent: { to: string[]; subject: string; from: string; auth: string | null }[] = [];
  let failWith: number | null = null;
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    sent = [];
    failWith = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input, init);
      if (!req.url.startsWith("https://api.resend.com/")) return realFetch(input, init);
      if (failWith)
        return Response.json({ name: "validation_error", message: "nope" }, { status: failWith });
      sent.push({ ...(await req.json()), auth: req.headers.get("authorization") });
      return Response.json({ id: "1" });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("the code goes out through Resend, from NexumAI Studio, with the key", async () => {
    await sendAndRead("resend@example.com");
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["resend@example.com"]);
    expect(sent[0].from).toBe(`NexumAI Studio <${env.EMAIL_FROM}>`);
    expect(sent[0].auth).toBe("Bearer re_test");
    expect(sent[0].subject).toMatch(/^\d{6} is your NexumAI sign-in code$/);
  });

  it("a send Resend refuses is reported as email_failed", async () => {
    failWith = 422;
    const r = await sendCode("refused@example.com");
    expect(r.status).toBe(502);
    expect(((await r.json()) as { message: string }).message).toBe("email_failed");
  });

  const email = "someone@example.com";
  const query = () => new URL(authorize("http://127.0.0.1:53690/callback")).search.slice(1);

  /** Asks for a code and reads it back from D1 (codes are stored as `code:tries`). */
  async function sendAndRead(address = email) {
    const r = await sendCode(address);
    expect(r.status).toBe(200);
    const row = await env.AUTH_DB.prepare("SELECT value FROM verification WHERE identifier = ?")
      .bind(`sign-in-otp-${address}`)
      .first<{ value: string }>();
    return row!.value.split(":")[0];
  }

  const sendCode = (address: string) =>
    SELF.fetch(`${BASE}/email/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: address, lang: "en" }),
    });

  it("asking again within a minute is refused with too_many_tries", async () => {
    await sendAndRead("again@example.com");
    const r = await sendCode("again@example.com");
    expect(r.status).toBe(429);
    expect(((await r.json()) as { message: string }).message).toBe("too_many_tries");
  });

  it("an address that isn't one is refused with bad_email", async () => {
    const r = await sendCode("not-an-email");
    expect(r.status).toBe(400);
    expect(((await r.json()) as { message: string }).message).toBe("bad_email");
  });

  it("OAuth client management is closed: only the app is a client", async () => {
    for (const path of ["create-client", "update-client", "delete-client", "get-clients"]) {
      const r = await SELF.fetch(`${BASE}/api/auth/oauth2/${path}`, {
        method: path === "get-clients" ? "GET" : "POST",
        headers: { "content-type": "application/json" },
        body: path === "get-clients" ? undefined : "{}",
      });
      expect(r.status, path).toBe(404);
    }
  });

  it("rate limits key on Cloudflare's client IP, which callers can't set", () => {
    expect(makeAuth(env).options.advanced?.ipAddress?.ipAddressHeaders).toEqual([
      "cf-connecting-ip",
    ]);
  });

  it("Better Auth's own send route is closed (it hides send failures)", async () => {
    const r = await SELF.fetch(`${BASE}/api/auth/email-otp/send-verification-otp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "x@example.com", type: "sign-in" }),
    });
    expect(r.status).toBe(404);
  });

  const verify = (otp: string, address = email) =>
    SELF.fetch(`${BASE}/email/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: address, otp, authorize: query() }),
    });

  it("a right code returns the app's loopback redirect with a code", async () => {
    const otp = await sendAndRead();
    expect(otp).toMatch(/^\d{6}$/);
    const r = await verify(otp);
    expect(r.status).toBe(200);
    const loc = new URL(((await r.json()) as { location: string }).location);
    expect(loc.origin).toBe("http://127.0.0.1:53690");
    expect(loc.searchParams.get("code")).toBeTruthy();
    expect(loc.searchParams.get("state")).toBe("st");
  });

  it("the returned code gets the app its tokens", async () => {
    const otp = await sendAndRead("tokens@example.com");
    const r = await verify(otp, "tokens@example.com");
    const code = new URL(((await r.json()) as { location: string }).location).searchParams.get(
      "code",
    )!;
    const t = await SELF.fetch(`${BASE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: "http://127.0.0.1:53690/callback",
        client_id: env.NEXUM_CLIENT_ID,
        // RFC 7636's example verifier for the challenge `authorize` sends.
        code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        resource: resourceOf(env),
      }),
    });
    expect(t.status).toBe(200);
    expect(((await t.json()) as { access_token?: string }).access_token).toBeTruthy();
  });

  it("a wrong code is refused with bad_code", async () => {
    await sendAndRead("other@example.com");
    const r = await verify("000000", "other@example.com");
    expect(r.status).toBe(400);
    expect(((await r.json()) as { message: string }).message).toBe("bad_code");
  });

  it("a redirect that is not the app's loopback is refused", async () => {
    const otp = await sendAndRead("third@example.com");
    const r = await SELF.fetch(`${BASE}/email/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "third@example.com",
        otp,
        authorize: new URL(authorize("https://evil.example/cb")).search.slice(1),
      }),
    });
    expect(r.status).toBe(400);
  });
});
