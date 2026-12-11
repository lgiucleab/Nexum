/**
 * The layout dropdown for the active project: one button with the current
 * layout's icon and name that opens 1 pane, 2 panes, 3 panes and the 2 × 2
 * grid. It sits in the macOS title strip, or in the bar above the grid on
 * Windows and Linux.
 */
import {
  CheckIcon,
  ChevronDownIcon,
  Columns2Icon,
  Columns3Icon,
  Grid2x2Icon,
  SquareIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { activeLayout, useApp } from "../../stores/app";
import { PANE_COUNT, type LayoutKind } from "../../stores/layout";

const KINDS: LayoutKind[] = ["single", "two", "three", "grid"];
const ICONS = { single: SquareIcon, two: Columns2Icon, three: Columns3Icon, grid: Grid2x2Icon };

/** The layout's name: "2 panes", or "2 × 2 grid". */
function useName() {
  const { t } = useTranslation();
  return (k: LayoutKind) =>
    k === "grid" ? t("layout.grid") : t("layout.panes", { count: PANE_COUNT[k] });
}

/** The dropdown; nothing when no project is open. */
export function LayoutSwitch() {
  const { t } = useTranslation();
  const name = useName();
  const hasProject = useApp((s) => s.activeProject !== null);
  const kind = useApp((s) => activeLayout(s).kind);
  const setLayoutKind = useApp((s) => s.setLayoutKind);
  if (!hasProject) return null;
  const Current = ICONS[kind];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" title={t("panes.layoutLabel")}>
          <Current aria-hidden size={14} />
          {name(kind)}
          <ChevronDownIcon aria-hidden size={12} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {KINDS.map((k) => {
          const Icon = ICONS[k];
          return (
            <DropdownMenuItem key={k} onSelect={() => setLayoutKind(k)}>
              <Icon aria-hidden size={14} />
              {name(k)}
              {kind === k && <CheckIcon aria-hidden size={14} className="ml-auto" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
