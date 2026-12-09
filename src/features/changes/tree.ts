/** Turns the project's file list into the Files tab's tree, and git status codes into letters. */

/** A file (no `children`) or a folder. `path` is relative to the project folder. */
export type Node = { name: string; path: string; children?: Node[] };

/** Builds the tree; in each folder, subfolders come first, then files, by name.
 * `dirs` are folders to show even when empty (git lists files only). */
export function buildTree(paths: string[], dirs: string[] = []): Node[] {
  const root: Node = { name: "", path: "", children: [] };
  for (const [path, folder] of [
    ...paths.map((p) => [p, false] as const),
    ...dirs.map((d) => [d, true] as const),
  ]) {
    let node = root;
    const parts = path.split("/");
    parts.forEach((name, i) => {
      const last = i === parts.length - 1 && !folder;
      let child = node.children!.find((c) => c.name === name && !c.children === last);
      if (!child) {
        child = { name, path: parts.slice(0, i + 1).join("/"), ...(last ? {} : { children: [] }) };
        node.children!.push(child);
      }
      node = child;
    });
  }
  const sort = (list: Node[]) => {
    list.sort((a, b) => Number(!a.children) - Number(!b.children) || a.name.localeCompare(b.name));
    for (const n of list) if (n.children) sort(n.children);
  };
  sort(root.children!);
  return root.children!;
}

/** One letter for a porcelain status code: "??" (untracked) and conflicts show as U. */
export function statusLetter(code: string): string {
  if (code === "??") return "U";
  return code.replace(/ /g, "")[0] ?? "";
}
