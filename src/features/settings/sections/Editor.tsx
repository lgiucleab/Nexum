/** Settings → Editor: which installed code editor "Open in…" uses, kept on this device. */
import { useTranslation } from "react-i18next";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { setEditorPref } from "../../../lib/editor";
import { ROWS, SettingRow } from "../rows";
import { useEditor } from "../../sidebar/OpenInEditor";

/** The Editor section. */
export function EditorSection() {
  const { t } = useTranslation();
  const { editors, current, loaded } = useEditor();
  return (
    <div className={ROWS}>
      <SettingRow title={t("settings.sections.editor")} description={t("settings.editor.body")}>
        {current ? (
          <Select value={current.id} onValueChange={setEditorPref}>
            <SelectTrigger size="sm" aria-label={t("settings.sections.editor")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {editors.map((e) => (
                <SelectItem key={e.id} value={e.id}>
                  {e.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : loaded ? (
          <p className="text-[14px] text-faint">{t("settings.editor.none")}</p>
        ) : null}
      </SettingRow>
    </div>
  );
}
