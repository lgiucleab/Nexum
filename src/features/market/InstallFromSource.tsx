/**
 * A field to install what the gallery does not list: a repository URL for
 * Gemini, an npm package name for OpenCode. It applies the backend's own
 * name rule first (the backend checks again).
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ClientKind } from "../../lib/api";

/** The backend's `validate_id` rule: not empty, no leading "-", no control characters. */
export function validSource(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return s.length > 0 && !s.startsWith("-") && !/[\u0000-\u001f\u007f]/.test(s);
}

/** The field; `onInstall` gets the trimmed, valid source. */
export function InstallFromSource({
  client,
  onInstall,
}: {
  client: ClientKind;
  onInstall: (source: string) => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);
  const gemini = client === "gemini";
  return (
    <form
      className="mx-6 mb-3 flex max-w-[560px] flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        const s = value.trim();
        if (!validSource(s)) return setInvalid(true);
        setInvalid(false);
        onInstall(s);
      }}
    >
      <div className="flex gap-2">
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label={t(gemini ? "market.installFromUrl" : "market.installFromPackage")}
          aria-invalid={invalid}
          placeholder={t(gemini ? "market.urlPlaceholder" : "market.packagePlaceholder")}
          className="min-w-0 flex-1 rounded-lg border border-input bg-transparent px-2.5 py-1.5 font-mono text-[13px] text-foreground outline-none placeholder:text-faint focus:border-faint"
        />
        <button
          type="submit"
          className="rounded-[7px] border border-input bg-default px-3 py-1 text-[13px]"
        >
          {t("market.install")}
        </button>
      </div>
      {invalid && (
        <p role="alert" className="text-[12.5px] text-red">
          {t("market.invalidSource")}
        </p>
      )}
    </form>
  );
}
