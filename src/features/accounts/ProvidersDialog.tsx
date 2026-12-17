/**
 * An OpenCode account's AI providers (OpenRouter, Groq, Mistral…), each with
 * its own logo. Sign in runs `opencode auth login --provider <id>` in the
 * built-in terminal, so the provider's key goes straight into OpenCode.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import type { Account } from "../../lib/api";
import { KNOWN_PROVIDERS, providerLogo } from "../market/known";
import { TerminalQueueDialog } from "../market/TerminalQueueDialog";

/** Props: the OpenCode account, and closing the dialog. */
type Props = { account: Account; onClose: () => void };

/** The provider list. */
export function ProvidersDialog({ account, onClose }: Props) {
  const { t } = useTranslation();
  const [signingIn, setSigningIn] = useState<string | null>(null);
  return (
    <>
      <Dialog open={!signingIn} onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-w-[460px]">
          <DialogTitle>{t("accounts.providers.title", { name: account.name })}</DialogTitle>
          <DialogDescription>{t("accounts.providers.hint")}</DialogDescription>
          <ul className="-mx-1 flex max-h-[60vh] flex-col overflow-y-auto">
            {KNOWN_PROVIDERS.map((p) => {
              const logo = providerLogo(p.id);
              return (
                <li key={p.id} className="flex items-center gap-3 rounded-lg px-1 py-1.5">
                  <span
                    aria-hidden
                    className="grid size-[30px] flex-none place-items-center rounded-lg bg-default"
                  >
                    {logo && (
                      // The mono logo as a mask, so it takes the theme's text colour.
                      <span
                        className="size-[17px] bg-foreground"
                        style={{
                          mask: `url("${logo}") center / contain no-repeat`,
                          WebkitMask: `url("${logo}") center / contain no-repeat`,
                        }}
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{p.name}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    aria-label={t("accounts.providers.signInOne", { name: p.name })}
                    onClick={() => setSigningIn(p.id)}
                  >
                    {t("accounts.providers.signIn")}
                  </Button>
                </li>
              );
            })}
          </ul>
        </DialogContent>
      </Dialog>
      {signingIn && (
        <TerminalQueueDialog
          accounts={[account]}
          action={{ kind: "providerLogin", id: signingIn }}
          hint={t("accounts.providers.terminalHint")}
          onDone={() => setSigningIn(null)}
        />
      )}
    </>
  );
}
