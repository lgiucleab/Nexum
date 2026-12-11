/**
 * The marketplace's provider tabs: one per CLI, each marked with its letter
 * badge in the provider's color.
 */
import { useTranslation } from "react-i18next";
import { ClientBadge } from "../../components/ClientBadge";
import type { ClientKind } from "../../lib/api";
import { cn } from "../../lib/cn";

/** The providers, in tab order. */
export const PROVIDERS: ClientKind[] = ["claude", "codex", "gemini", "open_code"];

/** Each provider's badge color (provider colors, not account colors). */
export const PROVIDER_COLOR: Record<ClientKind, string> = {
  claude: "#d97757",
  codex: "#10a37f",
  gemini: "#6b8afd",
  open_code: "#a78bfa",
};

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
          <ClientBadge client={c} color={PROVIDER_COLOR[c]} size={18} />
          {t(`clients.${c}`)}
        </button>
      ))}
    </div>
  );
}
