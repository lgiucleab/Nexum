/**
 * The marketplace's provider tabs: one per CLI, each marked with its
 * provider logo.
 */
import { useTranslation } from "react-i18next";
import { ClientBadge } from "../../components/ClientBadge";
import type { ClientKind } from "../../lib/api";
import { cn } from "../../lib/cn";

/** The providers, in tab order. */
export const PROVIDERS: ClientKind[] = ["claude", "codex", "gemini", "open_code"];

/** The tab row; `onChange` gets the clicked provider. */
export function ProviderTabs({
  value,
  onChange,
}: {
  value: ClientKind;
  onChange: (client: ClientKind) => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="tablist" aria-label={t("market.providers")} className="flex gap-1">
      {PROVIDERS.map((c) => (
        <button
          key={c}
          type="button"
          role="tab"
          aria-selected={c === value}
          onClick={() => onChange(c)}
          className={cn(
            "flex items-center gap-2 border-b-2 px-3 pt-1.5 pb-2 font-medium",
            c === value
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          <ClientBadge client={c} size={18} />
          {t(`clients.${c}`)}
        </button>
      ))}
    </div>
  );
}
