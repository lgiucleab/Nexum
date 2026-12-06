/**
 * The card grid for a page of items, with the "Showing N of total" line when
 * the backend capped the list.
 */
import { useTranslation } from "react-i18next";
import type { ItemsPage, MarketItem } from "../../lib/api";
import { ItemCard } from "./ItemCard";

/** The grid; `empty` is what to say when there are no items. */
export function ItemGrid({
  page,
  selectedId,
  empty,
  onOpen,
}: {
  page: ItemsPage;
  selectedId: string | null;
  empty: string;
  onOpen: (item: MarketItem) => void;
}) {
  const { t, i18n } = useTranslation();
  const num = new Intl.NumberFormat(i18n.language);
  if (page.items.length === 0) return <p className="px-6 py-6 text-[12.5px] text-faint">{empty}</p>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-6">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] content-start gap-2.5">
        {page.items.map((item) => (
          <ItemCard key={item.id} item={item} selected={item.id === selectedId} onOpen={onOpen} />
        ))}
      </div>
      {page.total > page.items.length && (
        <p className="mt-4 text-center text-[11.5px] text-faint">
          {t("market.showing", {
            shown: num.format(page.items.length),
            total: num.format(page.total),
          })}
        </p>
      )}
    </div>
  );
}
