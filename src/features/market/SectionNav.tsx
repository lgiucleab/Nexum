/**
 * The left column of the marketplace: All, Plugins, Skills, Connectors, and
 * Marketplaces for the providers that have marketplace sources.
 */
import { useTranslation } from "react-i18next";
import type { Section } from "../../lib/api";
import { cn } from "../../lib/cn";

const SECTIONS: Section[] = ["all", "plugins", "skills", "connectors"];

/** The section list; `marketplaces` is shown only when `withMarketplaces`. */
export function SectionNav({
  section,
  marketplaces,
  withMarketplaces,
  onSection,
  onMarketplaces,
}: {
  section: Section;
  /** The Marketplaces entry is the one selected. */
  marketplaces: boolean;
  withMarketplaces: boolean;
  onSection: (section: Section) => void;
  onMarketplaces: () => void;
}) {
  const { t } = useTranslation();
  /** One entry of the list. */
  const entry = (key: string, on: boolean, onClick: () => void) => (
    <button
      key={key}
      type="button"
      aria-current={on ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "rounded-md px-2.5 py-1.5 text-left text-[12.5px]",
        on ? "bg-panel2 text-text" : "text-dim hover:text-text",
      )}
    >
      {t(`market.sections.${key}`)}
    </button>
  );
  return (
    <nav
      aria-label={t("market.sectionsLabel")}
      className="flex w-40 flex-none flex-col gap-0.5 border-r border-line px-3 py-3"
    >
      {SECTIONS.map((s) => entry(s, !marketplaces && s === section, () => onSection(s)))}
      {withMarketplaces && (
        <>
          <div className="my-2 h-px bg-line" />
          {entry("marketplaces", marketplaces, onMarketplaces)}
        </>
      )}
    </nav>
  );
}
