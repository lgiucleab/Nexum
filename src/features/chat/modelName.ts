/**
 * The model name shown on the message box: "Opus 5.5" from the id the CLI
 * reports, or the picked alias ("Haiku") until the CLI reports one.
 */
import i18n from "../../i18n";
import { catalogName } from "./models";

/** Upper-cases the first letter. */
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A readable model name from the picked alias and the id the CLI reported, if any. */
export function displayModel(alias: string | null, reportedId?: string | null): string {
  // The reported id is exact, but an alias picked since then wins until the CLI reports it.
  const id = reportedId && (!alias || reportedId.includes(alias)) ? reportedId : alias;
  if (!id) return i18n.t("chat.options.defaultModel");
  const known = catalogName(id);
  if (known) return known;
  // OpenCode names models `provider/model`; the provider adds nothing here.
  const name = id.slice(id.indexOf("/") + 1);
  // `claude-opus-5-5` → "Opus 5.5"; a trailing date (`-20250514`) is not a minor version.
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2})\b)?/.exec(name);
  if (claude) return `${cap(claude[1])} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  return id.includes("/") ? name : cap(name);
}
