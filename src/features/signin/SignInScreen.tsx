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
import { siGithub } from "simple-icons";
import googleLogo from "../../assets/logos/google.svg";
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

/** GitHub's mark (Simple Icons), in the text colour. */
function GitHubMark() {
  return (
    <svg aria-hidden width="17" height="17" viewBox="0 0 24 24" fill="currentColor">
      <path d={siGithub.path} />
    </svg>
  );
}

/** Google's four-colour mark (Lobe Icons). */
function GoogleMark() {
  return <img aria-hidden alt={""} src={googleLogo} width={17} height={17} />;
}
