/**
 * The chat right-click menu in the sidebar: open its PR, open it in the CLI
 * view or an editor, pin, mark unread, rename, fork, move to a section, nest
 * under another chat, continue on another account, keep the computer awake,
 * archive and delete. While the menu is open a letter runs its item (G, P, U,
 * R, F, A, ⌫), as the hints on the right say.
 */
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArchiveIcon,
  CheckIcon,
  CoffeeIcon,
  CornerDownRightIcon,
  ExternalLinkIcon,
  FolderInputIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  MailIcon,
  PencilIcon,
  PinIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "../../components/ui/context-menu";
import { Dialog, DialogContent, DialogTitle } from "../../components/ui/dialog";
import type { Session, SidebarSection } from "../../lib/api";
import { useApp } from "../../stores/app";
import { switchTargets } from "../chat/switchTargets";
import { NameDialog } from "./NameDialog";
import { OpenInEditorItem } from "./OpenInEditor";

const NO_SECTIONS: SidebarSection[] = [];

/** The hint shown for each item's key (the same on every OS and language). */
const KEY_LABEL = { g: "G", p: "P", u: "U", r: "R", f: "F", a: "A", Backspace: "⌫" };
const NO_SESSIONS: Session[] = [];

/** The ids of `id` and every chat nested under it, so nesting never makes a loop. */
export function nestTree(list: Session[], id: string): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const s of list)
      if (s.nestParentId && out.has(s.nestParentId) && !out.has(s.id)) {
        out.add(s.id);
        grew = true;
      }
  }
  return out;
}

/** Wraps a session row (`children`) in its right-click menu. */
export function ChatMenu({ session, children }: { session: Session; children: ReactNode }) {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState<"rename" | "delete" | "section" | null>(null);
  const [removeWorktree, setRemoveWorktree] = useState(false);
  const sections = useApp((s) => s.sections[session.projectId] ?? NO_SECTIONS);
  const siblings = useApp((s) => s.sessions[session.projectId] ?? NO_SESSIONS);
  const accounts = useApp((s) => s.accounts);
  const status = useApp((s) => s.status);
  const usage = useApp((s) => s.usage);
  const app = useApp.getState;
  const update = (patch: Parameters<ReturnType<typeof app>["updateSession"]>[1]) =>
    void app().updateSession(session.id, patch);
  const running = session.status === "running";
  // Chats it may nest under: the project's main chats, minus itself and its own nest.
  const own = nestTree(siblings, session.id);
  const parents = siblings.filter((s) => !own.has(s.id) && !s.parentSessionId && !s.archivedAt);
  const targets = switchTargets(accounts, status, session.accountId, usage).filter(
    (x) => x.state === "ok",
  );

  /** A letter runs its item: the item with that `data-key` is clicked, which also closes the menu. */
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key === "Delete" || e.key === "Backspace" ? "Backspace" : e.key.toLowerCase();
    const item = e.currentTarget.querySelector<HTMLElement>(`[data-key="${key}"]`);
    if (!item || item.dataset.disabled !== undefined) return;
    e.preventDefault();
    item.click();
  };

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent onKeyDown={onKey}>
          {session.worktreePath && (
            <ContextMenuItem data-key="g" onSelect={() => void app().openPr(session.id)}>
              <GitPullRequestIcon aria-hidden />
              {t("chatMenu.openPr")}
              <ContextMenuShortcut>{KEY_LABEL.g}</ContextMenuShortcut>
            </ContextMenuItem>
          )}
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <ExternalLinkIcon aria-hidden />
              {t("chatMenu.openIn")}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuItem
                onSelect={() => void app().open({ kind: "session", id: session.id, view: "chat" })}
              >
                {t("chatMenu.chat")}
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => void app().openCli(session.id)}>
                {t("chatMenu.cliView")}
              </ContextMenuItem>
              <OpenInEditorItem
                target={
                  session.worktreePath
                    ? { sessionId: session.id }
                    : { projectId: session.projectId }
                }
              />
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuSeparator />
          <ContextMenuItem data-key="p" onSelect={() => update({ pinned: !session.pinned })}>
            <PinIcon aria-hidden />
            {session.pinned ? t("chatMenu.unpin") : t("chatMenu.pin")}
            <ContextMenuShortcut>{KEY_LABEL.p}</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem data-key="u" onSelect={() => update({ unread: !session.unread })}>
            <MailIcon aria-hidden />
            {session.unread ? t("chatMenu.markRead") : t("chatMenu.markUnread")}
            <ContextMenuShortcut>{KEY_LABEL.u}</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem data-key="r" onSelect={() => setDialog("rename")}>
            <PencilIcon aria-hidden />
            {t("chatMenu.rename")}
            <ContextMenuShortcut>{KEY_LABEL.r}</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem
            data-key="f"
            disabled={running}
            onSelect={() => void app().forkSession(session.id)}
          >
            <GitBranchIcon aria-hidden />
            {t("chatMenu.fork")}
            <ContextMenuShortcut>{KEY_LABEL.f}</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <FolderInputIcon aria-hidden />
              {t("chatMenu.moveToSection")}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuItem onSelect={() => update({ sectionId: null })}>
                {t("chatMenu.noSection")}
                {!session.sectionId && <CheckIcon aria-hidden className="ml-auto" />}
              </ContextMenuItem>
              {sections.map((x) => (
                <ContextMenuItem key={x.id} onSelect={() => update({ sectionId: x.id })}>
                  <span className="truncate">{x.name}</span>
                  {session.sectionId === x.id && <CheckIcon aria-hidden className="ml-auto" />}
                </ContextMenuItem>
              ))}
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => setDialog("section")}>
                {t("chatMenu.newSection")}
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <CornerDownRightIcon aria-hidden />
              {t("chatMenu.nestUnder")}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuItem onSelect={() => update({ nestParentId: null })}>
                {t("chatMenu.notNested")}
                {!session.nestParentId && <CheckIcon aria-hidden className="ml-auto" />}
              </ContextMenuItem>
              {parents.length === 0 && (
                <ContextMenuItem disabled>{t("chatMenu.noOther")}</ContextMenuItem>
              )}
              {parents.map((x) => (
                <ContextMenuItem key={x.id} onSelect={() => update({ nestParentId: x.id })}>
                  <span className="truncate">{x.title}</span>
                  {session.nestParentId === x.id && <CheckIcon aria-hidden className="ml-auto" />}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuSub>
            <ContextMenuSubTrigger disabled={running || targets.length === 0}>
              <UsersIcon aria-hidden />
              {t("chatMenu.continueOn")}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {targets.map(({ account }) => (
                <ContextMenuItem
                  key={account.id}
                  onSelect={() => void app().handOff(session.id, account.id)}
                >
                  <span
                    aria-hidden
                    className="h-2 w-2 flex-none rounded-full"
                    style={{ background: account.color }}
                  />
                  <span className="truncate">{account.name}</span>
                  <span className="ml-auto pl-3 text-[12.5px] text-faint">
                    {t(`clients.${account.client}`)}
                  </span>
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuItem onSelect={() => update({ keepAwake: !session.keepAwake })}>
            <CoffeeIcon aria-hidden />
            {t("chatMenu.keepAwake")}
            {session.keepAwake && <CheckIcon aria-hidden className="ml-auto" />}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem data-key="a" onSelect={() => update({ archived: !session.archivedAt })}>
            <ArchiveIcon aria-hidden />
            {session.archivedAt ? t("chatMenu.unarchive") : t("chatMenu.archive")}
            <ContextMenuShortcut>{KEY_LABEL.a}</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem
            data-key="Backspace"
            className="text-destructive [&_svg]:text-destructive"
            onSelect={() => {
              setRemoveWorktree(false);
              setDialog("delete");
            }}
          >
            <Trash2Icon aria-hidden />
            {t("chatMenu.delete")}
            <ContextMenuShortcut>{KEY_LABEL.Backspace}</ContextMenuShortcut>
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {dialog === "rename" && (
        <NameDialog
          title={t("chatMenu.renameTitle")}
          initial={session.title}
          onSave={(title) => update({ title })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "section" && (
        <NameDialog
          title={t("sectionMenu.title")}
          onSave={(name) =>
            // Put the chat in the section it was made for.
            void app()
              .createSection(session.projectId, name)
              .then((made) => made && update({ sectionId: made.id }))
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "delete" && (
        <Dialog open onOpenChange={(o) => !o && setDialog(null)}>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>{t("chatMenu.deleteTitle", { title: session.title })}</DialogTitle>
            <p className="text-[14px] text-muted-foreground">{t("chatMenu.deleteBody")}</p>
            {session.worktreePath && (
              <label className="flex items-center gap-2 text-[14px]">
                <input
                  type="checkbox"
                  checked={removeWorktree}
                  onChange={(e) => setRemoveWorktree(e.target.checked)}
                />
                {t("chatMenu.removeWorktree")}
              </label>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setDialog(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="destructive"
                size="sm"
                autoFocus
                onClick={() => {
                  setDialog(null);
                  void app().deleteSession(session.id, removeWorktree);
                }}
              >
                {t("common.delete")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

/** A section's heading in a project's list; right-click renames or deletes it (its chats stay). */
export function SectionHeading({ section }: { section: SidebarSection }) {
  const { t } = useTranslation();
  const [renaming, setRenaming] = useState(false);
  const app = useApp.getState;
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="truncate px-4 pt-2 pb-0.5 text-[12px] text-faint">{section.name}</div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => setRenaming(true)}>
            <PencilIcon aria-hidden />
            {t("sectionMenu.rename")}
          </ContextMenuItem>
          <ContextMenuItem
            className="text-destructive [&_svg]:text-destructive"
            onSelect={() => void app().deleteSection(section.projectId, section.id)}
          >
            <Trash2Icon aria-hidden />
            {t("sectionMenu.delete")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {renaming && (
        <NameDialog
          title={t("sectionMenu.rename")}
          initial={section.name}
          onSave={(name) => void app().renameSection(section.projectId, section.id, name)}
          onClose={() => setRenaming(false)}
        />
      )}
    </>
  );
}
