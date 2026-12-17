/**
 * The message box's model button and its menu: the CLI's models (digits 1–9
 * pick one), then "Effort ›" opening the effort slider and "More models ›"
 * opening the account switch pane, where picking an account hands this chat off.
 */
import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { EffortSlider } from "../../components/ui/effort-slider";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import { AccountListBox } from "../accounts/AccountListBox";
import { cn } from "../../lib/cn";
import type { EffortStops } from "./effort";
import { displayModel } from "./modelName";
import type { SwitchTarget } from "./switchTargets";

/** Props for the model menu. */
export type ModelMenuProps = {
  /** The button's content: the model name and effort level. */
  label: ReactNode;
  /** Greys the button (a hand-off is being written). */
  disabled?: boolean;
  /** The models offered; null = the CLI's default. */
  models: (string | null)[];
  model: string | null;
  onModel: (m: string | null) => void;
  /** The effort slider's stops; null hides the Effort row. */
  stops: EffortStops | null;
  /** The provider's colour for the slider's top-level glow. */
  accent?: string;
  /** The effort stop shown. */
  effort: string;
  /** While dragging: the stop under the pointer. */
  onEffortInput: (id: string) => void;
  /** A stop is committed. */
  onEffortCommit: (id: string) => void;
  targets: SwitchTarget[];
  /** Picks an account; absent = no account can be picked now (mid-reply). */
  onSwitch?: (accountId: string) => void;
};

/** One menu row's look. */
const row =
  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13.5px] outline-none hover:bg-default focus-visible:bg-default aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-transparent";

/** The model button and its menu. */
export function ModelMenu(p: ModelMenuProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [pane, setPane] = useState<"effort" | "switch" | null>(null);
  // The chip sits at the composer's right edge: panes open to its left, or above on narrow windows.
  const narrow = window.innerWidth < 640;
  const paneAt = narrow ? "bottom-full right-0 mb-1.5" : "right-full bottom-0 mr-1.5";

  /** Opens or closes the menu; a closed menu forgets its open pane. */
  const show = (on: boolean) => {
    setOpen(on);
    if (!on) setPane(null);
  };
  /** Picks a model and closes the menu. */
  const pick = (m: string | null) => {
    p.onModel(m);
    show(false);
  };

  return (
    <Popover open={open} onOpenChange={show}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={p.disabled}
          className={cn(
            "flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[12.5px] whitespace-nowrap hover:bg-default disabled:opacity-50",
            open && "bg-default",
          )}
        >
          {p.label}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="w-56 p-1"
        onKeyDown={(e) => {
          const i = Number(e.key) - 1;
          if (/^[1-9]$/.test(e.key) && i < p.models.length) {
            e.preventDefault();
            pick(p.models[i]);
          }
        }}
      >
        <div role="menu" aria-label={t("chat.options.model")} className="relative">
          {p.models.map((m, i) => (
            <button
              key={m ?? ""}
              type="button"
              role="menuitem"
              aria-keyshortcuts={i < 9 ? String(i + 1) : undefined}
              onMouseEnter={() => setPane(null)}
              onClick={() => pick(m)}
              className={row}
            >
              {displayModel(m)}
              <span aria-hidden="true" className="ml-auto text-[12px] text-faint">
                {m === p.model ? "✓" : i < 9 ? i + 1 : ""}
              </span>
            </button>
          ))}
          <hr className="my-1 border-border" />
          {p.stops && (
            <button
              type="button"
              role="menuitem"
              aria-haspopup="true"
              aria-expanded={pane === "effort"}
              onMouseEnter={() => setPane("effort")}
              onClick={() => setPane("effort")}
              className={cn(row, pane === "effort" && "bg-default")}
            >
              {t("chat.options.effort")}
              <span className="ml-auto text-muted">{t(`effort.levels.${p.effort}`)}</span>
              <ChevronRight aria-hidden="true" className="size-3.5 text-muted" />
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            aria-haspopup="true"
            aria-expanded={pane === "switch"}
            onMouseEnter={() => setPane("switch")}
            onClick={() => setPane("switch")}
            className={cn(row, pane === "switch" && "bg-default")}
          >
            {t("chat.moreModels")}
            <ChevronRight aria-hidden="true" className="ml-auto size-3.5 text-muted" />
          </button>
          {pane === "effort" && p.stops && (
            <div className={cn("absolute", paneAt)}>
              <EffortSlider
                accent={p.accent}
                levels={p.stops.ids.map((id) => ({ id, label: t(`effort.levels.${id}`) }))}
                recommended={p.stops.recommended}
                value={p.effort}
                onValueInput={p.onEffortInput}
                onValueChange={p.onEffortCommit}
              />
            </div>
          )}
          {pane === "switch" && (
            <SwitchPane
              className={paneAt}
              targets={p.targets}
              onSwitch={
                p.onSwitch &&
                ((id) => {
                  p.onSwitch?.(id);
                  show(false);
                })
              }
            />
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** "Switch account or provider": one group per provider, then the hint. */
function SwitchPane(p: {
  className: string;
  targets: SwitchTarget[];
  onSwitch?: (accountId: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "absolute flex w-[260px] flex-col gap-px rounded-xl border border-input bg-overlay p-1.5 text-[13.5px] text-overlay-foreground shadow-md",
        p.className,
      )}
    >
      <div className="px-2 py-1 text-muted">{t("chat.switchTitle")}</div>
      <AccountListBox targets={p.targets} onSelect={p.onSwitch} />
      <p className="px-2 pt-1.5 pb-1 text-[12px] text-faint">{t("chat.switchHint")}</p>
    </div>
  );
}
