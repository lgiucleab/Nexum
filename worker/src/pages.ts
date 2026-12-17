/**
 * The three small pages the Worker serves, in English or Spanish (from
 * Accept-Language): the two the browser shows during sign-in, the
 * GitHub/Google chooser (Better Auth's `loginPage`) and the consent step
 * (`consentPage`), plus the privacy policy (`privacyPage`). Plain HTML in
 * NexumAI Studio's palette (dark or light, following the system) with everything
 * inline, so nothing loads from another site. The two sign-in pages have one
 * inline script each; it posts the signed query Better Auth put in the URL
 * back to it, which resumes the authorize flow.
 */

import { PRIVACY_HTML } from "./privacy";

/** Supported page languages. */
export type Lang = "en" | "es";

const TEXT = {
  en: {
    title: "Sign in to NexumAI Studio",
    privacy: "Privacy Policy",
    github: "Continue with GitHub",
    google: "Continue with Google",
    openingGithub: "Opening GitHub…",
    openingGoogle: "Opening Google…",
    consentTitle: "Allow NexumAI Studio to sync?",
    consentBody: "NexumAI Studio on this computer wants to sync with your account.",
    allow: "Allow",
    cancel: "Cancel",
    failed: "Something went wrong. Close this tab and try again from NexumAI Studio.",
    proTitle: "Welcome to Studio Pro",
    proBody: "You can close this tab. NexumAI Studio turns on sync within a few seconds.",
    backTitle: "Back to NexumAI Studio",
    checkoutTitle: "Studio Pro checkout",
    backBody: "You can close this tab. NexumAI Studio shows your plan as it is now.",
  },
  es: {
    title: "Inicia sesión en NexumAI Studio",
    privacy: "Política de privacidad",
    github: "Continuar con GitHub",
    google: "Continuar con Google",
    openingGithub: "Abriendo GitHub…",
    openingGoogle: "Abriendo Google…",
    consentTitle: "¿Permitir que NexumAI Studio sincronice?",
    consentBody: "NexumAI Studio en este ordenador quiere sincronizar con tu cuenta.",
    allow: "Permitir",
    cancel: "Cancelar",
    failed: "Algo salió mal. Cierra esta pestaña y vuelve a intentarlo desde NexumAI Studio.",
    proTitle: "Bienvenido a Studio Pro",
    proBody:
      "Ya puedes cerrar esta pestaña. NexumAI Studio activa la sincronización en unos segundos.",
    backTitle: "Vuelve a NexumAI Studio",
    checkoutTitle: "Pago de Studio Pro",
    backBody: "Ya puedes cerrar esta pestaña. NexumAI Studio muestra tu plan tal como está ahora.",
  },
} as const;

// Provider marks from Simple Icons (CC0, https://simpleicons.org), the same as
// src/assets/logos; `currentColor` lets them follow the theme's text color.
const GITHUB_MARK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>`;
const GOOGLE_MARK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z"/></svg>`;

/**
 * The pages' styles: the app's tokens (dark by default, light when the system
 * asks), the system UI font, and a centered card that fades in.
 */
/** NexumAI Studio's linked-N logo (the app icon's drawing, see src/components/NexumMark.tsx). */
const LOGO = `<svg class="mark" aria-hidden="true" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#1f1e1d"/><rect x=".5" y=".5" width="63" height="63" rx="13.5" fill="none" stroke="#fff" stroke-opacity=".1"/><g transform="translate(32 32) scale(0.82) translate(-32 -32)"><g stroke="#f2f1ec" stroke-width="3.5" stroke-linecap="round"><line x1="32" y1="32" x2="17" y2="17"/><line x1="32" y1="32" x2="47" y2="17"/><line x1="32" y1="32" x2="47" y2="47"/><line x1="32" y1="32" x2="17" y2="47"/></g><circle cx="32" cy="32" r="8.5" fill="#f2f1ec"/><g fill="#2dd8d3"><circle cx="16" cy="16" r="5.5"/><circle cx="48" cy="16" r="5.5"/><circle cx="48" cy="48" r="5.5"/><circle cx="16" cy="48" r="5.5"/></g></g></svg>`;

const STYLE = `:root{color-scheme:dark;--bg:#141413;--card:#1c1c1b;--muted:#3a3a38;--border:rgba(255,250,235,.07);--input:rgba(255,250,235,.12);--fg:#f2f1ec;--dim:#a6a49b;--primary:#f2f1ec;--on-primary:#141413;--focus:#2dd8d3;--link:#4eddd8;--red:#e07a6e}
@media (prefers-color-scheme: light){:root{color-scheme:light;--bg:#fbfaf7;--card:#fff;--muted:#e7e5de;--border:#e7e5de;--input:#d9d6cc;--fg:#1a1a19;--dim:#66655f;--primary:#1a1a19;--on-primary:#fbfaf7;--focus:#0b7471;--link:#0a6b68;--red:#c2463a}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{display:flex;flex-direction:column;align-items:center;gap:14px;box-sizing:border-box;width:min(340px,calc(100% - 32px));padding:28px 24px;border:1px solid var(--border);border-radius:12px;background:var(--card);text-align:center;animation:in .4s ease-out}
@keyframes in{from{opacity:0;transform:translateY(4px)}}
@media (prefers-reduced-motion: reduce){main{animation:none}}
.mark{width:40px;height:40px}
h1{margin:0;font-size:18px;font-weight:500}p{margin:0;color:var(--dim)}
.actions{display:flex;flex-direction:column;gap:8px;width:100%}.actions.row{flex-direction:row}.row button{flex:1}
button{display:flex;align-items:center;justify-content:center;gap:8px;font:inherit;padding:8px 12px;border-radius:7px;border:1px solid var(--input);background:var(--muted);color:var(--fg);cursor:pointer}
button:hover{border-color:var(--dim)}button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
button.primary{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
main:has(.doc){width:min(640px,calc(100% - 32px));margin:24px 0;text-align:left;align-items:stretch}
.doc h1{font-size:20px}.doc h2{margin:14px 0 0;font-size:15px;font-weight:500}.doc p,.doc li{color:var(--dim)}.doc ul{margin:0;padding-left:20px}.doc a,a.small{color:var(--link)}
a.small{font-size:12px}
svg{width:15px;height:15px;flex:none;fill:currentColor}#err{color:var(--red)}`;

/** The first of en/es in `accept` (an Accept-Language header), else en. */
export function pickLang(accept: string | null): Lang {
  for (const part of (accept ?? "").split(",")) {
    const tag = part.split(";")[0].trim().toLowerCase();
    if (tag.startsWith("es")) return "es";
    if (tag.startsWith("en")) return "en";
  }
  return "en";
}

/**
 * A page with `body` and `script`; the CSP allows only that script, by nonce,
 * plus the outside sources in `allow` (only the checkout page has any).
 */
function page(
  lang: Lang,
  title: string,
  body: string,
  script: string,
  allow: { script: string; connect: string; frame: string; img: string } | null = null,
): Response {
  const nonce = crypto.randomUUID();
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>${STYLE}</style></head>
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
      "content-security-policy":
        `default-src 'none'; script-src 'nonce-${nonce}'${allow ? ` ${allow.script}` : ""}; ` +
        `style-src 'unsafe-inline'; connect-src 'self'${allow ? ` ${allow.connect}` : ""}; ` +
        (allow ? `frame-src ${allow.frame}; img-src ${allow.img}; ` : "") +
        `form-action 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
    },
  });
}

/**
 * The GitHub/Google chooser. With `?provider=github|google` the Worker redirects before this page renders;
 * if that fails, the script retries it from the browser; the buttons stay as a fallback.
 */
export function loginPage(lang: Lang): Response {
  const t = TEXT[lang];
  return page(
    lang,
    t.title,
    `${LOGO}<h1>${t.title}</h1>
<p id="opening" role="status" aria-live="polite" hidden></p>
<div class="actions"><button id="gh">${GITHUB_MARK}${t.github}</button><button id="gg">${GOOGLE_MARK}${t.google}</button></div>
<a class="small" href="/privacy">${t.privacy}</a>`,
    `document.getElementById("gh").onclick = () => post("/api/auth/sign-in/social", { provider: "github" });
document.getElementById("gg").onclick = () => post("/api/auth/sign-in/social", { provider: "google" });
const opening = { github: ${JSON.stringify(t.openingGithub)}, google: ${JSON.stringify(t.openingGoogle)} };
const provider = new URLSearchParams(location.search).get("provider");
if (["github", "google"].includes(provider)) {
  const o = document.getElementById("opening");
  o.textContent = opening[provider];
  o.hidden = false;
  post("/api/auth/sign-in/social", { provider });
}`,
  );
}

/** The consent step: Allow resumes the flow, Cancel returns access_denied to the app. */
export function consentPage(lang: Lang): Response {
  const t = TEXT[lang];
  return page(
    lang,
    t.consentTitle,
    `<h1>${t.consentTitle}</h1><p>${t.consentBody}</p>
<div class="actions row"><button id="ok" class="primary">${t.allow}</button><button id="no">${t.cancel}</button></div>`,
    `document.getElementById("ok").onclick = () => post("/api/auth/oauth2/consent", { accept: true });
document.getElementById("no").onclick = () => post("/api/auth/oauth2/consent", { accept: false });`,
  );
}

/** The privacy policy, bundled from docs/PRIVACY*.md (see scripts/privacy.ts). */
export function privacyPage(lang: Lang): Response {
  return page(lang, TEXT[lang].privacy, `<div class="doc">${PRIVACY_HTML[lang]}</div>`, "");
}

/** Where the Stripe checkout and portal return after paying (or starting the trial). */
export function billingDonePage(lang: Lang): Response {
  const t = TEXT[lang];
  return page(lang, t.proTitle, `${LOGO}<h1>${t.proTitle}</h1><p>${t.proBody}</p>`, "");
}

/** Where a closed checkout and the subscription page return: no promise of Pro. */
export function billingBackPage(lang: Lang): Response {
  const t = TEXT[lang];
  return page(lang, t.backTitle, `${LOGO}<h1>${t.backTitle}</h1><p>${t.backBody}</p>`, "");
}

/** What Stripe.js and its embedded checkout load (Stripe's published CSP list). */
const STRIPE_CSP = {
  script: "https://js.stripe.com https://*.js.stripe.com",
  connect: "https://api.stripe.com https://*.stripe.com",
  frame:
    "https://js.stripe.com https://*.js.stripe.com https://checkout.stripe.com https://hooks.stripe.com",
  img: "https://*.stripe.com data:",
};

/**
 * Stripe's embedded checkout, shown in NexumAI Studio's own small checkout window. The
 * session's client secret comes in the URL fragment, which never reaches this
 * server or its logs, and is removed from the address once read.
 */
export function billingCheckoutPage(lang: Lang, publishableKey: string): Response {
  const t = TEXT[lang];
  return page(
    lang,
    t.checkoutTitle,
    `<div id="checkout"></div><script src="https://js.stripe.com/v3/"></script>`,
    `const secret = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
try {
  Stripe(${JSON.stringify(publishableKey)}, { locale: ${JSON.stringify(lang)} })
    .initEmbeddedCheckout({ fetchClientSecret: async () => secret })
    .then((c) => c.mount("#checkout"))
    .catch(() => { document.getElementById("err").hidden = false; });
} catch { document.getElementById("err").hidden = false; }`,
    STRIPE_CSP,
  );
}
