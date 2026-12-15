/**
 * The sign-in code email, in English or Spanish, sent through Cloudflare
 * Email Service (the `EMAIL` binding).
 */
import type { Env } from "./env";
import { pickLang } from "./pages";

const TEXT = {
  en: {
    subject: (code: string) => `${code} is your Nexum sign-in code`,
    body: "Enter this code in Nexum to sign in. It works for 10 minutes.",
    ignore: "If you didn't ask for it, you can ignore this email.",
  },
  es: {
    subject: (code: string) => `${code} es tu código para entrar en Nexum`,
    body: "Escribe este código en Nexum para entrar. Sirve durante 10 minutos.",
    ignore: "Si no lo has pedido, puedes ignorar este correo.",
  },
};

/** Emails `code` to `to`, in the language of `acceptLanguage`. */
export async function sendCode(env: Env, to: string, code: string, acceptLanguage: string | null) {
  const t = TEXT[pickLang(acceptLanguage)];
  await env.EMAIL.send({
    from: { email: env.EMAIL_FROM, name: "Nexum" },
    to,
    subject: t.subject(code),
    text: `${t.body}\n\n${code}\n\n${t.ignore}`,
    html: `<p>${t.body}</p><p style="font:600 28px/1 monospace;letter-spacing:6px">${code}</p><p style="color:#777">${t.ignore}</p>`,
  });
}
