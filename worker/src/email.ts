/**
 * The sign-in code email, in English or Spanish, sent through Resend's API
 * (the key is the `RESEND_API_KEY` secret).
 */
import type { Env } from "./env";
import { pickLang } from "./pages";

const TEXT = {
  en: {
    subject: (code: string) => `${code} is your NexumAI sign-in code`,
    body: "Enter this code in NexumAI Studio to sign in. It works for 10 minutes.",
    ignore: "If you didn't ask for it, you can ignore this email.",
  },
  es: {
    subject: (code: string) => `${code} es tu código para entrar en NexumAI Studio`,
    body: "Escribe este código en NexumAI Studio para entrar. Sirve durante 10 minutos.",
    ignore: "Si no lo has pedido, puedes ignorar este correo.",
  },
};

/** Emails `code` to `to`, in `lang` (`en` or `es`; anything else is English). */
export async function sendCode(env: Env, to: string, code: string, lang: string) {
  const t = TEXT[pickLang(lang)];
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from: `NexumAI Studio <${env.EMAIL_FROM}>`,
      to: [to],
      subject: t.subject(code),
      text: `${t.body}\n\n${code}\n\n${t.ignore}`,
      html: `<p>${t.body}</p><p style="font:600 28px/1 monospace;letter-spacing:6px">${code}</p><p style="color:#777">${t.ignore}</p>`,
    }),
  });
  if (!r.ok) {
    // Resend's errors are `{name, message}`; the caller logs them.
    const e = (await r.json().catch(() => ({}))) as { name?: string; message?: string };
    throw Object.assign(new Error(e.message ?? `resend ${r.status}`), {
      code: e.name ?? String(r.status),
    });
  }
}
