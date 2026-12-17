/**
 * The sign-in chooser and consent pages: self-contained (no external URLs),
 * themed for dark and light, with the provider marks inline, in en and es.
 */
import { describe, expect, it } from "vitest";
import { env, SELF } from "cloudflare:test";
import { consentPage, loginPage } from "../src/pages";

/** The page's HTML. */
const html = (r: Response) => r.text();

describe("sign-in pages", () => {
  it("login page has no external urls", async () => {
    for (const r of [loginPage("en"), consentPage("en")]) {
      const page = await html(r);
      expect(page).not.toMatch(/https?:\/\//);
      // The only fetches are relative paths on the Worker itself.
      for (const m of page.matchAll(/post\("([^"]+)"/g)) expect(m[1]).toMatch(/^\/api\//);
    }
  });

  it("login page shows both providers in es", async () => {
    const page = await html(loginPage("es"));
    expect(page).toContain("Inicia sesión en Nexum");
    expect(page).toContain("GitHub");
    expect(page).toContain("Google");
    // Each provider button carries its mark as inline SVG.
    expect(page).toMatch(/<button id="gh"[^>]*><svg/);
    expect(page).toMatch(/<button id="gg"[^>]*><svg/);
  });

  it("pages follow the system light or dark theme with the system font", async () => {
    for (const r of [loginPage("en"), consentPage("es")]) {
      const page = await html(r);
      expect(page).toContain("prefers-color-scheme: light");
      expect(page).toContain("system-ui");
      expect(page).toContain("#141413");
      expect(page).toContain("#2dd8d3");
      expect(page).not.toContain("#d97757");
      expect(page).not.toContain("#8654fb");
    }
  });
});

describe("privacy policy", () => {
  it("privacy page is served in English by default", async () => {
    const r = await SELF.fetch(`${env.BASE_URL}/privacy`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    const page = await r.text();
    expect(page).toContain('<html lang="en">');
    expect(page).toContain("Delete account");
  });

  it("privacy page speaks Spanish when asked", async () => {
    const r = await SELF.fetch(`${env.BASE_URL}/privacy`, {
      headers: { "accept-language": "es" },
    });
    const page = await r.text();
    expect(page).toContain('lang="es"');
    expect(page).toContain("Eliminar cuenta");
  });

  it("login page links the privacy policy", async () => {
    const page = await (await SELF.fetch(`${env.BASE_URL}/login?sig=x`)).text();
    expect(page).toContain('href="/privacy"');
  });

  it("login page auto-starts a known provider", async () => {
    const page = await html(loginPage("en"));
    expect(page).toContain('id="opening"');
    expect(page).toContain('role="status"');
    expect(page).toContain("Opening GitHub…");
    expect(page).toContain('get("provider")');
    expect(await html(loginPage("es"))).toContain("Abriendo Google…");
  });

  it("login page ignores an unknown provider", async () => {
    const page = await html(loginPage("en"));
    // The script only accepts the literal allow-list, and #opening starts hidden.
    expect(page).toContain('["github", "google"]');
    expect(page).toMatch(/id="opening"[^>]*hidden|hidden[^>]*id="opening"/);
  });
});
