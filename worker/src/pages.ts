/**
 * The two small pages the browser shows during sign-in, in English or
 * Spanish (from Accept-Language): the GitHub/Google chooser (Better Auth's
 * `loginPage`) and the consent step (`consentPage`). Plain HTML with one
 * inline script each; the script posts the signed query Better Auth put in
 * the URL back to it, which resumes the authorize flow.
 */

/** Supported page languages. */
export type Lang = "en" | "es";

const TEXT = {
  en: {
    title: "Sign in to Nexum",
    github: "Continue with GitHub",
    google: "Continue with Google",
    consentTitle: "Allow Nexum to sync?",
    consentBody: "Nexum on this computer wants to sync with your account.",
    allow: "Allow",
    cancel: "Cancel",
    failed: "Something went wrong. Close this tab and try again from Nexum.",
  },
  es: {
    title: "Inicia sesión en Nexum",
    github: "Continuar con GitHub",
    google: "Continuar con Google",
    consentTitle: "¿Permitir que Nexum sincronice?",
    consentBody: "Nexum en este ordenador quiere sincronizar con tu cuenta.",
    allow: "Permitir",
    cancel: "Cancelar",
    failed: "Algo salió mal. Cierra esta pestaña y vuelve a intentarlo desde Nexum.",
  },
} as const;

/** The first of en/es in `accept` (an Accept-Language header), else en. */
export function pickLang(accept: string | null): Lang {
  for (const part of (accept ?? "").split(",")) {
    const tag = part.split(";")[0].trim().toLowerCase();
    if (tag.startsWith("es")) return "es";
    if (tag.startsWith("en")) return "en";
  }
  return "en";
}

/** A page with `body` and `script`; the CSP allows only that script, by nonce. */
function page(lang: Lang, title: string, body: string, script: string): Response {
  const nonce = crypto.randomUUID();
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:15px system-ui,sans-serif;background:#111;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0}
main{display:flex;flex-direction:column;gap:12px;width:300px}h1{font-size:18px;margin:0 0 8px}
button{font:inherit;padding:10px;border-radius:8px;border:1px solid #444;background:#222;color:#eee;cursor:pointer}
button.primary{background:#f59e0b;color:#111;border:0}p{margin:0;color:#aaa}#err{color:#f87171}</style></head>
<body><main>${body}<p id="err" hidden>${TEXT[lang].failed}</p></main>
<script nonce="${nonce}">
const q = location.search.slice(1);
async function post(path, data) {
  try {
    const r = await fetch(path, { method: "POST", credentials: "include",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ ...data, oauth_query: q }) });
    const j = await r.json();
    if (j && j.url) { location.href = j.url; return; }
  } catch {}
  document.getElementById("err").hidden = false;
}
${script}
</script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
    },
  });
}

/** The GitHub/Google chooser. */
export function loginPage(lang: Lang): Response {
  const t = TEXT[lang];
  return page(
    lang,
    t.title,
    `<h1>${t.title}</h1><button id="gh">${t.github}</button><button id="gg">${t.google}</button>`,
    `document.getElementById("gh").onclick = () => post("/api/auth/sign-in/social", { provider: "github" });
document.getElementById("gg").onclick = () => post("/api/auth/sign-in/social", { provider: "google" });`,
  );
}

/** The consent step: Allow resumes the flow, Cancel returns access_denied to the app. */
export function consentPage(lang: Lang): Response {
  const t = TEXT[lang];
  return page(
    lang,
    t.consentTitle,
    `<h1>${t.consentTitle}</h1><p>${t.consentBody}</p><button id="ok" class="primary">${t.allow}</button><button id="no">${t.cancel}</button>`,
    `document.getElementById("ok").onclick = () => post("/api/auth/oauth2/consent", { accept: true });
document.getElementById("no").onclick = () => post("/api/auth/oauth2/consent", { accept: false });`,
  );
}
