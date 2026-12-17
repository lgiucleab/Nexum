/**
 * Settings → Profile → Delete account: a row with a destructive button and a
 * HeroUI alert dialog that says what goes and what stays, and asks for the word `delete`
 * (a field error shows while something else is typed).
 * On success the sync store signs this computer out and the gate shows the
 * sign-in screen; on failure the dialog shows the error and nothing changes.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Alert,
  AlertDialog,
  Button as HeroButton,
  FieldError,
  Input,
  TextField,
} from "@heroui/react";
import type { ApiError } from "../../../lib/api";
import { useSync } from "../../../stores/sync";

/** The word the user types to enable the delete button (the same in every language). */
const WORD = "delete";

/** The Delete account row and its confirmation dialog. */
export function DeleteAccount() {
  const { t } = useTranslation();
  const deleteAccount = useSync((s) => s.deleteAccount);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Opens or closes the dialog, clearing what was typed and any old error. */
  const toggle = (next: boolean) => {
    setOpen(next);
    setTyped("");
    setError(null);
  };

  /** Deletes the account; the dialog goes away with the signed-in UI on success. */
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteAccount();
    } catch (e) {
      const code = (e as Partial<ApiError>).code;
      setError(t(`errors.${code ?? "unknown"}`, { defaultValue: t("errors.unknown") }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center justify-between gap-6 py-3.5">
      <div className="min-w-0">
        <div className="text-[14px]">{t("settings.deleteAccount.button")}</div>
        <p className="mt-0.5 text-[13.5px] text-muted">{t("settings.deleteAccount.body")}</p>
      </div>
      <Button type="button" size="sm" variant="destructive" onClick={() => toggle(true)}>
        {t("settings.deleteAccount.button")}
      </Button>
      <AlertDialog.Backdrop isOpen={open} onOpenChange={(o) => !busy && toggle(o)}>
        <AlertDialog.Container>
          <AlertDialog.Dialog className="w-[480px] max-w-[90vw]">
            <AlertDialog.Header>
              <AlertDialog.Icon status="danger" />
              <AlertDialog.Heading>{t("settings.deleteAccount.title")}</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body className="space-y-3 text-[13.5px]">
              <div className="space-y-1.5 text-muted">
                <p>{t("settings.deleteAccount.goes")}</p>
                <p>{t("settings.deleteAccount.stays")}</p>
                <p className="font-medium text-foreground">
                  {t("settings.deleteAccount.irreversible")}
                </p>
              </div>
              {/* Invalid once something other than the word is typed: the field says why. */}
              <TextField
                value={typed}
                onChange={setTyped}
                isInvalid={typed.trim() !== "" && !WORD.startsWith(typed.trim().toLowerCase())}
                aria-label={t("settings.deleteAccount.hint")}
              >
                <Input placeholder={t("settings.deleteAccount.hint")} autoComplete="off" />
                <FieldError>{t("settings.deleteAccount.hint")}</FieldError>
              </TextField>
              {error && (
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description role="alert">{error}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <HeroButton variant="tertiary" isDisabled={busy} onPress={() => toggle(false)}>
                {t("settings.deleteAccount.cancel")}
              </HeroButton>
              <HeroButton
                variant="danger"
                isDisabled={busy || typed.trim().toLowerCase() !== WORD}
                onPress={() => void run()}
              >
                {t("settings.deleteAccount.confirm")}
              </HeroButton>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </div>
  );
}
