/** Money and percents in the interface language's number format ("$2.00" / "2,00 US$", "62%" / "62 %"). */

/** `value` in `currency`, with two decimals. */
export const money = (value: number, currency: "USD" | "EUR", lang: string) =>
  new Intl.NumberFormat(lang, { style: "currency", currency }).format(value);

/** A 0–100 percent, rounded. */
export const percent = (pct: number, lang: string) =>
  new Intl.NumberFormat(lang, { style: "percent", maximumFractionDigits: 0 }).format(pct / 100);
