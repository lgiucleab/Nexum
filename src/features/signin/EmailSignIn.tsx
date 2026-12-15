/**
 * Email sign-in on the sign-in screen, all inside the app: the address, then
 * the 6-digit code the server emailed. Six digits sign in at once.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import * as api from "../../lib/api";
import { useSync } from "../../stores/sync";

/** Loose address check: the server does the real one. */
const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

const field =
  "h-[42px] w-full rounded-[10px] border border-border bg-background px-3.5 text-[15px] text-foreground outline-none placeholder:text-faint focus-visible:ring-[3px] focus-visible:ring-ring/50";
const link =
  "rounded underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** The "or" divider, the email field and then the code field. `buttonClass`: the screen's button look. */
export function EmailSignIn({ buttonClass }: { buttonClass: string }) {
  const { t, i18n } = useTranslation();
  const emailSignIn = useSync((s) => s.emailSignIn);
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** The translated message for an API error. */
  const errorText = (e: unknown) => {
    const c = (e as { code?: string }).code;
    return t(c && i18n.exists(`errors.${c}`) ? `errors.${c}` : "errors.unknown");
  };

  /** Emails a code to the typed address and shows the code field. */
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.syncEmailSend(email.trim(), i18n.language.startsWith("es") ? "es" : "en");
      setSentTo(email.trim());
      setCode("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  /** Keeps the typed code's digits; the sixth signs in. */
  const type = async (value: string) => {
    const digits = value.replace(/\D/g, "").slice(0, 6);
    setCode(digits);
    if (digits.length < 6 || !sentTo) return;
    setBusy(true);
    setError(null);
    try {
      await emailSignIn(sentTo, digits);
    } catch (e) {
      setError(errorText(e));
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1">
      <div aria-hidden className="mb-3 flex items-center gap-3 text-[13px] text-faint">
        <span className="h-px flex-1 bg-border" />
        {t("signin.or")}
        <span className="h-px flex-1 bg-border" />
      </div>
      {error && (
        <p role="alert" className="mb-2.5 text-center text-[13.5px] text-red-text">
          {error}
        </p>
      )}
      {sentTo === null ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (looksLikeEmail(email) && !busy) void send();
          }}
        >
          <input
            type="text"
            inputMode="email"
            autoComplete="email"
            aria-label={t("signin.email")}
            placeholder={t("signin.emailPlaceholder")}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={`${field} mb-2.5`}
          />
          <button
            type="submit"
            disabled={!looksLikeEmail(email) || busy}
            className={`${buttonClass} disabled:opacity-50 disabled:hover:bg-muted`}
          >
            {t("signin.withEmail")}
          </button>
        </form>
      ) : (
        <div className="flex flex-col items-center gap-2.5">
          <p className="text-center text-[14px] text-muted-foreground">
            {t("signin.codeSent", { email: sentTo })}
          </p>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            aria-label={t("signin.code")}
            placeholder={t("signin.codePlaceholder")}
            disabled={busy}
            value={code}
            onChange={(e) => void type(e.target.value)}
            className={`${field} text-center font-mono text-[20px] tracking-[0.4em]`}
          />
          <div className="flex gap-4 text-[13.5px] text-muted-foreground">
            <button type="button" disabled={busy} onClick={() => void send()} className={link}>
              {t("signin.resend")}
            </button>
            <button
              type="button"
              onClick={() => {
                setSentTo(null);
                setError(null);
              }}
              className={link}
            >
              {t("signin.otherEmail")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
