/**
 * The required first-launch sign-in: a full window (no rail, sidebar or
 * panes) with the Nexum logo, the headline and a card holding "Continue with
 * GitHub" and "Continue with Google". Pressing one opens the browser straight
 * to that provider; the card then waits for the browser, with Cancel. Below
 * them, email sign-in stays in the app: an address, then the emailed code. App
 * shows this instead of the shell while a configured build is signed out.
 */
import { Button, ButtonGroup } from "@heroui/react";
import { Trans, useTranslation } from "react-i18next";
import * as api from "../../lib/api";
import { useSync } from "../../stores/sync";
import { EmailSignIn } from "./EmailSignIn";
import { NexumMark } from "../../components/NexumMark";

/** The sign-in buttons' shared look: full-width, as in the mockup. */
const optionClass =
  "mb-2.5 flex h-[42px] w-full items-center justify-center gap-2.5 rounded-[10px] border border-border bg-default text-[15px] font-medium text-foreground outline-none hover:bg-input focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** The full-window sign-in screen. */
export function SignInScreen() {
  const { t, i18n } = useTranslation();
  const signingIn = useSync((s) => s.signingIn);
  const notice = useSync((s) => s.signInNotice);
  const syncUrl = useSync((s) => s.status?.syncUrl);
  const signIn = useSync((s) => s.signIn);
  const cancelSignIn = useSync((s) => s.cancelSignIn);
  const noticeKey =
    notice && i18n.exists(`errors.${notice}`) ? `errors.${notice}` : "errors.unknown";

  return (
    <div className="relative flex h-full flex-col items-center justify-center bg-background px-4 pb-10 text-foreground">
      {/* The macOS overlay title bar has no strip of its own here: this keeps the window draggable. */}
      <div data-tauri-drag-region className="absolute inset-x-0 top-0 h-10" />
      <div className="mb-[26px]">
        <NexumMark size={44} />
      </div>
      <h1 className="mb-3.5 text-center text-[40px] leading-[1.05] font-semibold tracking-[-0.02em] sm:text-[60px]">
        {t("signin.headline")}
      </h1>
      <p className="mb-[34px] text-center text-[19px] text-foreground/80">{t("signin.tagline")}</p>
      <div className="w-[440px] max-w-[calc(100%-32px)] rounded-[20px] border border-border bg-surface px-7 pt-[26px] pb-5">
        {signingIn ? (
          <div className="flex flex-col items-center gap-3 pt-[18px] pb-2 text-center text-muted">
            <span
              role="status"
              aria-label={t("signin.waiting")}
              className="h-[22px] w-[22px] animate-spin rounded-full border-2 border-input border-t-attention"
            />
            <b className="text-[15px] font-medium text-foreground">{t("signin.waitTitle")}</b>
            <span>{t("signin.waitBody", { provider: t(`signin.providers.${signingIn}`) })}</span>
            <button
              type="button"
              onClick={() => void cancelSignIn()}
              className="rounded underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              {t("signin.cancel")}
            </button>
          </div>
        ) : (
          <>
            {notice && (
              <p role="alert" className="mb-3 text-center text-[13.5px] text-red-text">
                {t(noticeKey)}
              </p>
            )}
            {/* The two providers are one HeroUI button group. */}
            <ButtonGroup orientation="vertical" variant="secondary" fullWidth className="mb-2.5">
              <Button className="h-[42px] text-[15px]" onPress={() => void signIn("github")}>
                <GitHubMark />
                {t("signin.github")}
              </Button>
              <Button className="h-[42px] text-[15px]" onPress={() => void signIn("google")}>
                <GoogleMark />
                {t("signin.google")}
              </Button>
            </ButtonGroup>
            <EmailSignIn buttonClass={optionClass} />
            <p className="mt-2.5 text-center text-[12.5px] text-faint">
              <Trans
                i18nKey="signin.legal"
                components={{
                  privacy: (
                    <button
                      type="button"
                      // Without a server URL the link has nowhere to go; the gate never shows then.
                      disabled={!syncUrl}
                      onClick={() => void api.openLink(`${syncUrl}/privacy`)}
                      className="rounded text-muted underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    />
                  ),
                }}
              />
            </p>
          </>
        )}
      </div>
      <p className="absolute inset-x-4 bottom-[18px] text-center text-[12.5px] text-faint">
        {t("signin.footer")}
      </p>
    </div>
  );
}

/** GitHub's mark, in the text colour. */
function GitHubMark() {
  return (
    <svg aria-hidden width="17" height="17" viewBox="0 0 16 16" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.93-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.72 1.22 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.66 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

/** Google's four-colour mark. */
function GoogleMark() {
  return (
    <svg aria-hidden width="17" height="17" viewBox="0 0 48 48">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}
