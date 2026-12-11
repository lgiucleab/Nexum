/**
 * Manual install steps for one CLI on this OS, shown when no install method
 * works without admin rights (no curl, no Node 20, or a global npm folder
 * that needs admin). Commands come from the backend's compiled-in table.
 */
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import type { ClientCheck } from "../../lib/api";
import { isWindows } from "../../lib/platform";

/** A command with a copy button. */
function Command({ text }: { text: string }) {
  const { t } = useTranslation();
  return (
    <div className="mt-1 flex items-center gap-2">
      <code className="flex-1 rounded-[7px] border border-input bg-code px-2.5 py-1.5 font-mono text-[11.5px] break-all text-foreground">
        {text}
      </code>
      <Button
        type="button"
        variant="ghost"
        onClick={() => void navigator.clipboard.writeText(text)}
      >
        {t("setup.copy")}
      </Button>
    </div>
  );
}

/** The numbered steps for `check`; the last one re-checks through `onCheckAgain`. */
export function InstallSteps({
  check,
  onCheckAgain,
}: {
  check: ClientCheck;
  onCheckAgain: () => void;
}) {
  const { t } = useTranslation();
  const script = check.commands.find((c) => !c.startsWith("npm "));
  const npm = check.commands.find((c) => c.startsWith("npm "));
  const steps: React.ReactNode[] = [];
  if (script) {
    // A vendor script needs no Node; it is the first choice wherever it exists.
    steps.push(
      <>
        {t("setup.step.run")}
        <Command text={script} />
      </>,
    );
  } else if (npm) {
    if (check.node === "missing" || check.node === "old") steps.push(t("setup.step.node"));
    if (check.node === "not-writable") {
      if (isWindows) steps.push(t("setup.step.reinstallNode"));
      else
        steps.push(
          <>
            {t("setup.step.prefix")}
            <Command text="npm config set prefix ~/.npm-global" />
            <span className="mt-1 block">{t("setup.step.path")}</span>
          </>,
        );
    }
    steps.push(
      <>
        {t("setup.step.run")}
        <Command text={npm} />
      </>,
    );
  }
  return (
    <ol className="mt-2 flex list-decimal flex-col gap-2 pl-5 text-[12px]">
      {steps.map((s, i) => (
        <li key={i}>{s}</li>
      ))}
      <li>
        <Button type="button" variant="ghost" onClick={onCheckAgain}>
          {t("setup.checkAgain")}
        </Button>
      </li>
    </ol>
  );
}
