/**
 * The message box's model button and one menu for every AI: the newest models
 * of the AI this chat runs on (digits 1–9 pick one), then each other AI you
 * have an account for with its newest models (picking one hands the chat off
 * to it with that model), "Effort ›", "More models ›" (older models) and
 * "Switch account ›" (the account switch pane).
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
import { MODELS } from "./models";
import { CLIENT_ORDER, type SwitchTarget } from "./switchTargets";
import { ClientBadge } from "../../components/ClientBadge";
import type { ClientKind } from "../../lib/api";

/** Props for the model menu. */
export type ModelMenuProps = {
  /** The button's content: the model name and effort level. */
  label: ReactNode;
  /** Greys the button (a hand-off is being written). */
  disabled?: boolean;
  /** The AI this chat runs on. */
  client: ClientKind;
  /** Its newest models; null = the CLI's default. */
  models: (string | null)[];
  /** Its older models, under "More models". */
  more?: string[];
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
  /** Hands the chat to an account, with a model if one was picked; absent = not now (mid-reply). */
  onSwitch?: (accountId: string, model?: string | null) => void;
};

/** The mark beside the model in use. */
const CHECK = "✓";

/** One menu row's look. */
const row =
  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13.5px] outline-none hover:bg-default focus-visible:bg-default aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-transparent";

/** The model button and its menu. */
export function ModelMenu(p: ModelMenuProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [pane, setPane] = useState<"effort" | "more" | "switch" | null>(null);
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
  /** Hands the chat to `target`'s account with model `m`, if it can take it now. */
  const handTo = (target: SwitchTarget, m: string | null) => {
    if (target.state !== "ok" || !p.onSwitch) return;
    p.onSwitch(target.account.id, m);
    show(false);
  };
  // Each other AI with an account: its first usable account, and its newest (and older) models.
  const others = CLIENT_ORDER.filter((c) => c !== p.client).flatMap((client) => {
    const ts = p.targets.filter((x) => x.account.client === client);
    if (ts.length === 0) return [];
    const target = ts.find((x) => x.state === "ok") ?? ts[0];
    // OpenCode lists its models only once it runs, so its default is offered.
    const main = client === "open_code" ? [null] : MODELS[client].main.map((m) => m.id);
    const more = client === "open_code" ? [] : MODELS[client].more.map((m) => m.id);
    return [{ client, target, main, more }];
  });
  /** One other AI's model row: labelled "AI · model", greyed when it can't take the chat now. */
  const otherRow = (o: (typeof others)[number], m: string | null) => {
    const off = o.target.state !== "ok" || !p.onSwitch;
    return (
      <button
        key={`${o.client}:${m ?? ""}`}
        type="button"
        role="menuitem"
        aria-label={`${t(`clients.${o.client}`)} · ${displayModel(m)}`}
        aria-disabled={off || undefined}
        onMouseEnter={() => setPane(null)}
        onClick={() => handTo(o.target, m)}
        className={row}
      >
        {displayModel(m)}
      </button>
    );
  };
  /** An AI's heading inside the menu, with "Chat coming soon" when it has no chat yet. */
  const heading = (o: (typeof others)[number]) => (
    <div
      role="presentation"
      className="flex items-center gap-1.5 px-2 pt-1.5 pb-0.5 text-[12px] text-muted"
    >
      <ClientBadge client={o.client} size={13} />
      {t(`clients.${o.client}`)}
      {o.target.state === "soon" && (
        <span className="ml-auto text-[11.5px] text-faint">{t("chat.chatSoon")}</span>
      )}
    </div>
  );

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
        className="w-60 p-1"
        onKeyDown={(e) => {
          const i = Number(e.key) - 1;
          if (/^[1-9]$/.test(e.key) && i < p.models.length) {
            e.preventDefault();
            pick(p.models[i]);
          }
        }}
      >
        <div role="menu" aria-label={t("chat.options.model")} className="relative">
          {/* Only the model rows scroll: the side panes open outside the menu box and a
              scrolling ancestor would clip them. */}
          <div className="max-h-[55vh] overflow-y-auto">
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
                  {m === p.model ? CHECK : i < 9 ? i + 1 : ""}
                </span>
              </button>
            ))}
            {others.map((o) => (
              <div key={o.client}>
                <hr className="my-1 border-border" />
                {heading(o)}
                {o.main.map((m) => otherRow(o, m))}
              </div>
            ))}
          </div>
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
          {(p.more?.length || others.some((o) => o.more.length > 0)) && (
            <button
              type="button"
              role="menuitem"
              aria-haspopup="true"
              aria-expanded={pane === "more"}
              onMouseEnter={() => setPane("more")}
              onClick={() => setPane("more")}
              className={cn(row, pane === "more" && "bg-default")}
            >
              {t("chat.moreModels")}
              <ChevronRight aria-hidden="true" className="ml-auto size-3.5 text-muted" />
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
            {t("chat.switchAccount")}
            <ChevronRight aria-hidden="true" className="ml-auto size-3.5 text-muted" />
          </button>
          {pane === "more" && (
            <div
              className={cn(
                "absolute flex max-h-[60vh] w-[240px] flex-col gap-px overflow-y-auto rounded-xl border border-input bg-overlay p-1.5 text-[13.5px] text-overlay-foreground shadow-md",
                paneAt,
              )}
            >
              {p.more?.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="menuitem"
                  onClick={() => pick(m)}
                  className={row}
                >
                  {displayModel(m)}
                  {m === p.model && (
                    <span aria-hidden="true" className="ml-auto text-[12px] text-faint">
                      {CHECK}
                    </span>
                  )}
                </button>
              ))}
              {others
                .filter((o) => o.more.length > 0)
                .map((o) => (
                  <div key={o.client}>
                    {heading(o)}
                    {o.more.map((m) => otherRow(o, m))}
                  </div>
                ))}
            </div>
          )}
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
