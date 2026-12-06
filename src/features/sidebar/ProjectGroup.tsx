/**
 * One project in the sidebar: a collapsible heading, "New session", and the
 * project's session rows.
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronIcon, PlusIcon } from "../../components/icons";
import type { Project } from "../../lib/api";
import { cn } from "../../lib/cn";

/** Props: the project, whether its draft is selected, and its rows as children. */
type Props = { project: Project; drafting: boolean; onNewSession: () => void; children: ReactNode };

/** The project heading and its rows. */
export function ProjectGroup({ project, drafting, onNewSession, children }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  return (
    <section>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-1 px-3.5 pt-2 pb-1 text-left font-semibold"
        title={project.path}
      >
        <ChevronIcon className={cn("text-faint transition-transform", open && "rotate-90")} />
        <span className="truncate">{project.name}</span>
      </button>
      {open && (
        <>
          <button
            type="button"
            onClick={onNewSession}
            className={cn(
              "mx-2 my-px flex w-[calc(100%-16px)] items-center gap-2 rounded-[7px] border border-transparent px-2 py-1 text-left text-dim hover:text-text",
              drafting && "border-line2 bg-panel2 text-text",
            )}
          >
            <PlusIcon />
            {t("sidebar.newSession")}
          </button>
          {children}
        </>
      )}
    </section>
  );
}
