/**
 * The sign-in chooser and consent pages: self-contained (no external URLs),
 * themed for dark and light, with the provider marks inline, in en and es.
 */
import { describe, expect, it } from "vitest";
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
      expect(page).toContain("#8654fb");
    }
  });
});
