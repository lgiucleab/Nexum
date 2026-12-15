/**
 * How a project's chats are laid out in the sidebar: pinned chats first,
 * nested chats under their parent, chats in sections grouped under the
 * section's heading, old idle chats folded into "Settled", and archived chats
 * in their own fold. A search shows every match flat.
 */
import type { Session, SidebarSection } from "../../lib/api";

/** A chat row and how deep it is nested. */
export type Entry = { session: Session; depth: number };

/** A project's rows, ready to render. */
export type Arranged = {
  rows: Entry[];
  settled: Entry[];
  groups: { section: SidebarSection; rows: Entry[] }[];
  archived: Entry[];
};

/** Pinned chats first; otherwise the order given. */
const pinnedFirst = (list: Session[]) =>
  [...list].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));

/**
 * Lays out `list` (the chats to show, already without side chats and team
 * agents). `folds` says whether a top-level chat belongs in "Settled".
 */
export function arrange(
  list: Session[],
  sections: SidebarSection[],
  searching: boolean,
  folds: (s: Session) => boolean,
): Arranged {
  if (searching)
    return {
      rows: list.map((session) => ({ session, depth: 0 })),
      settled: [],
      groups: [],
      archived: [],
    };
  const live = list.filter((s) => !s.archivedAt);
  const ids = new Set(live.map((s) => s.id));
  const kids = new Map<string, Session[]>();
  for (const s of live)
    if (s.nestParentId && ids.has(s.nestParentId))
      kids.set(s.nestParentId, [...(kids.get(s.nestParentId) ?? []), s]);
  // A synced loop (each device nested one half) must not recurse forever or show twice.
  const seen = new Set<string>();
  const tree = (s: Session, depth: number): Entry[] => {
    if (seen.has(s.id)) return [];
    seen.add(s.id);
    return [
      { session: s, depth },
      ...pinnedFirst(kids.get(s.id) ?? []).flatMap((c) => tree(c, depth + 1)),
    ];
  };
  const byId = new Map(live.map((s) => [s.id, s]));
  /** Whether following parents from `s` comes back to it (a loop has no top otherwise). */
  const inLoop = (s: Session) => {
    let p = s.nestParentId;
    for (let n = 0; p && n < live.length; n++, p = byId.get(p)?.nestParentId)
      if (p === s.id) return true;
    return false;
  };
  const roots = pinnedFirst(
    live.filter((s) => !s.nestParentId || !ids.has(s.nestParentId) || inLoop(s)),
  );
  const known = new Set(sections.map((x) => x.id));
  const loose = roots.filter((s) => !s.sectionId || !known.has(s.sectionId));
  // Pinned and unread chats never fold.
  const fold = (s: Session) => !s.pinned && !s.unread && folds(s);
  return {
    rows: loose.filter((s) => !fold(s)).flatMap((s) => tree(s, 0)),
    settled: loose.filter(fold).flatMap((s) => tree(s, 0)),
    groups: sections.map((section) => ({
      section,
      rows: roots.filter((s) => s.sectionId === section.id).flatMap((s) => tree(s, 0)),
    })),
    archived: list.filter((s) => s.archivedAt).map((session) => ({ session, depth: 0 })),
  };
}
