/**
 * Collects the local addresses a project's terminals print (saved commands,
 * shells and the right panel's shells, a worktree session's included) into
 * the store, for the Browser panel's chips. Started once, from `App`.
 */
import { useApp, type State } from "../../stores/app";
import { terminals } from "../terminals/registry";
import { addAddress, browsable, localUrls } from "./urls";

/** The project a registry key's terminal belongs to, and the saved command it runs (if one). */
function ownerOf(s: State, key: string): { projectId: string; source: string | null } | null {
  const [kind, ...rest] = key.split(":");
  const id = rest.join(":");
  if (kind === "command") {
    const c = Object.values(s.commands)
      .flat()
      .find((x) => x.id === id);
    return c ? { projectId: c.projectId, source: c.command } : null;
  }
  if (kind === "terminal") {
    const p = Object.entries(s.terminalsByProject).find(([, l]) => l.some((t) => t.id === id));
    return p ? { projectId: p[0], source: null } : null;
  }
  if (kind === "panel") {
    // `panel:p:<project>:<tab>` or `panel:s:<session>:<tab>` (see `targetKey`).
    if (rest[0] === "p") return { projectId: rest[1], source: null };
    const session = Object.values(s.sessions)
      .flat()
      .find((x) => x.id === rest[1]);
    return session ? { projectId: session.projectId, source: null } : null;
  }
  // CLI views print the agent's output, not a dev server's.
  return null;
}

/** Starts collecting addresses; returns the stop. */
export function watchAddresses(): () => void {
  return terminals.watch((key, text) => {
    const urls = localUrls(text)
      .map((u) => browsable(u))
      .filter((u): u is string => u !== null);
    if (urls.length === 0) return;
    const s = useApp.getState();
    const owner = ownerOf(s, key);
    if (!owner) return;
    let list = s.addresses[owner.projectId] ?? [];
    for (const url of urls) list = addAddress(list, { url, source: owner.source });
    useApp.setState({ addresses: { ...s.addresses, [owner.projectId]: list } });
  });
}
