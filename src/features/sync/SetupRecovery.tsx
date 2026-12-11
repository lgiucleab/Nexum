/**
 * The one-time recovery key screen after first setup. Sync starts only once
 * the user types the key's last group back, which shows they saved it.
 */
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSync } from "../../stores/sync";
import { footer, heading } from "./ui";

/** Shows `recoveryKey` from the store and confirms the last group. */
export function SetupRecovery() {
  const { t } = useTranslation();
  const key = useSync((s) => s.recoveryKey) ?? "";
  const confirmSetup = useSync((s) => s.confirmSetup);
  const busy = useSync((s) => s.busy);
  const [typed, setTyped] = useState("");
  const [wrong, setWrong] = useState(false);
  const [copied, setCopied] = useState(false);
  const groups = key.split("-");
  const last = groups.pop() ?? "";

  /** Confirms; a wrong group shows the error and keeps the key on screen. */
  const confirm = async () => setWrong(!(await confirmSetup(typed.trim())));

  return (
    <div className="flex flex-col gap-3.5">
      <h3 className={heading}>{t("sync.recoveryTitle")}</h3>
      <p className="text-muted-foreground">{t("sync.recoveryBody")}</p>
      <div className="rounded-[10px] border border-dashed border-input bg-background px-4 py-3.5 text-center font-mono text-[15px] leading-[1.9] tracking-wide break-words select-all">
        {groups.length > 0 && `${groups.join("-")}-`}
        <span className="text-primary">{last}</span>
      </div>
      <div className="flex items-center gap-2.5">
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            void navigator.clipboard?.writeText(key);
            setCopied(true);
          }}
        >
          {t(copied ? "sync.copied" : "sync.copy")}
        </Button>
        <span className="text-[12px] text-faint">{t("sync.recoveryHint")}</span>
      </div>
      <label className="flex flex-col gap-1.5">
        <span>{t("sync.typeLast")}</span>
        <Input
          className="w-32 font-mono uppercase"
          value={typed}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setTyped(e.target.value);
            setWrong(false);
          }}
        />
      </label>
      {wrong && (
        <p role="alert" className="text-[12px] text-red">
          {t("sync.lastGroupWrong")}
        </p>
      )}
      <div className={footer}>
        <Button
          type="button"
          variant="default"
          disabled={busy || typed.trim().length === 0}
          onClick={() => void confirm()}
        >
          {t("sync.confirm")}
        </Button>
      </div>
    </div>
  );
}
