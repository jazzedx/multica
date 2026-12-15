import type { DocSyncRemoteNode } from "@multica/core/types";

/** One drawn row of the remote page tree: the page and how deep it sits. */
export interface RemoteTreeRow {
  node: DocSyncRemoteNode;
  depth: number;
}

/** A remote reply as the picker draws it. The reply is the only authority on
 *  the hierarchy: a page whose parent did not come back (a root page, or a page
 *  whose parent was filtered out) must still be listed, or selecting a subtree
 *  would silently drop those pages. */
export function buildRemoteTree(nodes: DocSyncRemoteNode[]): {
  childMap: Map<string, DocSyncRemoteNode[]>;
  roots: DocSyncRemoteNode[];
} {
  const ids = new Set(nodes.map((node) => node.id));
  const childMap = new Map<string, DocSyncRemoteNode[]>();
  const roots: DocSyncRemoteNode[] = [];
  for (const node of nodes) {
    if (node.parentId && node.parentId !== node.id && ids.has(node.parentId)) {
      const siblings = childMap.get(node.parentId) ?? [];
      siblings.push(node);
      childMap.set(node.parentId, siblings);
    } else {
      roots.push(node);
    }
  }
  return { childMap, roots };
}

/** The rows to draw: depth-first, descending only into expanded pages. */
export function visibleRemoteRows(
  roots: DocSyncRemoteNode[],
  childMap: Map<string, DocSyncRemoteNode[]>,
  expanded: ReadonlySet<string>,
): RemoteTreeRow[] {
  const rows: RemoteTreeRow[] = [];
  const seen = new Set<string>();
  const walk = (list: DocSyncRemoteNode[], depth: number) => {
    for (const node of list) {
      // A remote tree with a cycle must not hang the dialog.
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      rows.push({ node, depth });
      if (expanded.has(node.id)) walk(childMap.get(node.id) ?? [], depth + 1);
    }
  };
  walk(roots, 0);
  return rows;
}

/** Every page at or below the given one — what a checkbox on a parent page
 *  selects or clears. */
export function remoteSubtreeIds(
  node: DocSyncRemoteNode,
  childMap: Map<string, DocSyncRemoteNode[]>,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const walk = (current: DocSyncRemoteNode) => {
    if (seen.has(current.id)) return;
    seen.add(current.id);
    ids.push(current.id);
    for (const child of childMap.get(current.id) ?? []) walk(child);
  };
  walk(node);
  return ids;
}

/** The pages already open when a tree arrives: the first two levels, so the
 *  picker shows the remote structure instead of a single collapsed row without
 *  drawing a thousand-page space at once. */
export function initiallyExpandedRows(
  roots: DocSyncRemoteNode[],
  childMap: Map<string, DocSyncRemoteNode[]>,
  levels = 2,
): string[] {
  const ids: string[] = [];
  const walk = (list: DocSyncRemoteNode[], depth: number) => {
    if (depth >= levels) return;
    for (const node of list) {
      const children = childMap.get(node.id) ?? [];
      if (!children.length) continue;
      ids.push(node.id);
      walk(children, depth + 1);
    }
  };
  walk(roots, 0);
  return ids;
}
