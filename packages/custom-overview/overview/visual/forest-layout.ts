import type { Issue } from "@multica/core/types";
import type { MissionForest, MissionTree } from "../mission-model";
import type { ViewBounds } from "./camera";

export const FOREST_ROOT = { width: 232, height: 96 };
export const FOREST_CHILD = { width: 200, height: 78 };
export const FOREST_COL = 264;
export const FOREST_ROW = 90;
export const FOREST_PAD = 24;
export const FOREST_HEADER = 38;
const FOREST_SHELF_WIDTH = 3600;
const TREE_GAP = 28;
const SHELF_GAP = 28;
const STANDALONE_GAP = 14;

export interface ForestPoint {
  issue: Issue;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  color: string;
  treeId: string;
  parentId: string | null;
  childIds: string[];
  isRoot: boolean;
  isStandalone: boolean;
  subtreeSize: number;
  subtreeDepth: number;
  externalBlockers: string[];
}

export interface ForestLink {
  a: ForestPoint;
  b: ForestPoint;
  color: string;
}

export interface ForestGroup {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
  treeId: string | null;
  depth: number;
  count: number;
  standalone: boolean;
  /** Column labels, in scene coordinates. */
  levels: Array<{ depth: number; x: number }>;
}

export interface ForestLayout {
  scene: { width: number; height: number };
  points: Map<string, ForestPoint>;
  pointList: ForestPoint[];
  links: ForestLink[];
  groups: ForestGroup[];
  standaloneGroup: ForestGroup | null;
  trees: Array<{ treeId: string; bounds: ViewBounds; root: ForestPoint }>;
}

function measureTree(tree: MissionTree) {
  let leaves = 0;
  for (const node of tree.nodes) if (!node.childIds.length) leaves += 1;
  const width =
    FOREST_PAD + FOREST_ROOT.width + tree.depth * FOREST_COL + FOREST_CHILD.width / 2 + FOREST_PAD;
  const height = FOREST_HEADER + Math.max(1, leaves) * FOREST_ROW + 14;
  return { width, height };
}

function placeTree(
  tree: MissionTree,
  originX: number,
  originY: number,
  colorOf: (issue: Issue) => string,
  points: Map<string, ForestPoint>,
  links: ForestLink[],
  groups: ForestGroup[],
) {
  const { width, height } = measureTree(tree);
  const yLocal = new Map<string, number>();
  let cursor = 0;
  for (const node of tree.nodes) {
    if (node.childIds.length) continue;
    yLocal.set(node.issue.id, cursor + FOREST_ROW / 2);
    cursor += FOREST_ROW;
  }
  for (let index = tree.nodes.length - 1; index >= 0; index--) {
    const node = tree.nodes[index]!;
    if (!node.childIds.length) continue;
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (const id of node.childIds) {
      const y = yLocal.get(id);
      if (y === undefined) continue;
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
    if (Number.isFinite(lo)) yLocal.set(node.issue.id, (lo + hi) / 2);
  }
  const rootCenterX = originX + FOREST_PAD + FOREST_ROOT.width / 2;
  const levels = Array.from({ length: tree.depth + 1 }, (_, depth) => ({
    depth,
    x: rootCenterX + depth * FOREST_COL,
  }));
  for (const node of tree.nodes) {
    const isRoot = node.depth === 0;
    const size = isRoot ? FOREST_ROOT : FOREST_CHILD;
    const point: ForestPoint = {
      issue: node.issue,
      x: rootCenterX + node.depth * FOREST_COL,
      y: originY + FOREST_HEADER + (yLocal.get(node.issue.id) ?? FOREST_ROW / 2),
      width: size.width,
      height: size.height,
      depth: node.depth,
      color: colorOf(node.issue),
      treeId: tree.root.issue.id,
      parentId: node.parentId,
      childIds: node.childIds,
      isRoot,
      isStandalone: false,
      subtreeSize: node.subtreeSize,
      subtreeDepth: node.subtreeDepth,
      externalBlockers: node.externalBlockers,
    };
    points.set(node.issue.id, point);
  }
  for (const node of tree.nodes) {
    if (!node.parentId) continue;
    const a = points.get(node.parentId);
    const b = points.get(node.issue.id);
    if (a && b) links.push({ a, b, color: b.color });
  }
  groups.push({
    key: `tree:${tree.root.issue.id}`,
    x: originX,
    y: originY,
    width,
    height,
    treeId: tree.root.issue.id,
    depth: tree.depth,
    count: tree.nodes.length,
    standalone: false,
    levels,
  });
  return { width, height };
}

/**
 * Packs every parent task tree into shelves, keeping each tree's columns
 * aligned by depth. Standalone tasks follow in a compact grid so the board
 * still accounts for them without mixing them into a breakdown.
 */
export function forestLayout(forest: MissionForest, colorOf: (issue: Issue) => string): ForestLayout {
  const points = new Map<string, ForestPoint>();
  const links: ForestLink[] = [];
  const groups: ForestGroup[] = [];
  const trees: ForestLayout["trees"] = [];
  let cursorX = 0;
  let shelfY = 0;
  let shelfHeight = 0;
  let maxWidth = 0;
  let maxBottom = 0;

  // Pack taller trees first so short trees do not leave holes under them in a
  // shelf; ties keep the model's open-first order.
  const ordered = forest.trees
    .map((tree, index) => ({ tree, index, size: measureTree(tree) }))
    .sort(
      (left, right) =>
        right.size.height - left.size.height ||
        right.size.width - left.size.width ||
        left.index - right.index,
    );
  for (const { tree, size } of ordered) {
    const { width } = size;
    if (cursorX > 0 && cursorX + width > FOREST_SHELF_WIDTH) {
      shelfY += shelfHeight + SHELF_GAP;
      cursorX = 0;
      shelfHeight = 0;
    }
    const placed = placeTree(tree, cursorX, shelfY, colorOf, points, links, groups);
    const root = points.get(tree.root.issue.id)!;
    trees.push({
      treeId: tree.root.issue.id,
      bounds: { left: cursorX, top: shelfY, right: cursorX + placed.width, bottom: shelfY + placed.height },
      root,
    });
    cursorX += placed.width + TREE_GAP;
    shelfHeight = Math.max(shelfHeight, placed.height);
    maxWidth = Math.max(maxWidth, cursorX - TREE_GAP);
    maxBottom = Math.max(maxBottom, shelfY + placed.height);
  }

  let standaloneGroup: ForestGroup | null = null;
  if (forest.standalone.length) {
    const startY = forest.trees.length ? shelfY + shelfHeight + SHELF_GAP : 0;
    const cols = Math.max(
      1,
      Math.floor(
        (FOREST_SHELF_WIDTH - FOREST_PAD * 2 + STANDALONE_GAP) / (FOREST_CHILD.width + STANDALONE_GAP),
      ),
    );
    const rows = Math.ceil(forest.standalone.length / cols);
    const usedCols = Math.min(forest.standalone.length, cols);
    const width = FOREST_PAD * 2 + usedCols * (FOREST_CHILD.width + STANDALONE_GAP) - STANDALONE_GAP;
    const height =
      FOREST_HEADER + rows * (FOREST_CHILD.height + STANDALONE_GAP) - STANDALONE_GAP + FOREST_PAD;
    forest.standalone.forEach((node, index) => {
      const col = index % cols;
      const row = Math.floor(index / cols);
      points.set(node.issue.id, {
        issue: node.issue,
        x: FOREST_PAD + col * (FOREST_CHILD.width + STANDALONE_GAP) + FOREST_CHILD.width / 2,
        y: startY + FOREST_HEADER + row * (FOREST_CHILD.height + STANDALONE_GAP) + FOREST_CHILD.height / 2,
        width: FOREST_CHILD.width,
        height: FOREST_CHILD.height,
        depth: 0,
        color: colorOf(node.issue),
        treeId: node.treeId,
        parentId: null,
        childIds: [],
        isRoot: false,
        isStandalone: true,
        subtreeSize: 1,
        subtreeDepth: 0,
        externalBlockers: node.externalBlockers,
      });
    });
    standaloneGroup = {
      key: "standalone",
      x: 0,
      y: startY,
      width,
      height,
      treeId: null,
      depth: 0,
      count: forest.standalone.length,
      standalone: true,
      levels: [],
    };
    groups.push(standaloneGroup);
    maxWidth = Math.max(maxWidth, width);
    maxBottom = Math.max(maxBottom, startY + height);
  }

  return {
    scene: {
      width: Math.max(maxWidth, 720) + 24,
      height: Math.max(maxBottom, 400) + 24,
    },
    points,
    pointList: [...points.values()],
    links,
    groups,
    standaloneGroup,
    trees,
  };
}

export function inFrame(layout: ForestLayout, bounds: ViewBounds, margin = FOREST_COL) {
  const points = layout.pointList.filter(
    (point) =>
      point.x + point.width / 2 >= bounds.left - margin &&
      point.x - point.width / 2 <= bounds.right + margin &&
      point.y + point.height / 2 >= bounds.top - FOREST_ROW &&
      point.y - point.height / 2 <= bounds.bottom + FOREST_ROW,
  );
  const ids = new Set(points.map((point) => point.issue.id));
  const links = layout.links.filter(
    (link) => ids.has(link.b.issue.id) || ids.has(link.a.issue.id),
  );
  const groups = layout.groups.filter(
    (group) =>
      group.x <= bounds.right + margin &&
      group.x + group.width >= bounds.left - margin &&
      group.y <= bounds.bottom + FOREST_ROW &&
      group.y + group.height >= bounds.top - FOREST_ROW,
  );
  return { points, links, groups };
}

/** The selected task's ancestor path plus its whole subtree. */
export function traceForest(layout: ForestLayout, id: string) {
  const reached = new Set<string>();
  const start = layout.points.get(id);
  if (!start) return reached;
  let ancestor: ForestPoint | undefined = start;
  while (ancestor) {
    reached.add(ancestor.issue.id);
    ancestor = ancestor.parentId ? layout.points.get(ancestor.parentId) : undefined;
  }
  const queue: ForestPoint[] = [start];
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    for (const childId of current.childIds) {
      if (reached.has(childId)) continue;
      const child = layout.points.get(childId);
      if (!child) continue;
      reached.add(childId);
      queue.push(child);
    }
  }
  return reached;
}

export function branchBounds(layout: ForestLayout, id: string): ViewBounds | null {
  const start = layout.points.get(id);
  if (!start) return null;
  let left = start.x - start.width / 2;
  let right = start.x + start.width / 2;
  let top = start.y - start.height / 2;
  let bottom = start.y + start.height / 2;
  const queue: ForestPoint[] = [start];
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    left = Math.min(left, current.x - current.width / 2);
    right = Math.max(right, current.x + current.width / 2);
    top = Math.min(top, current.y - current.height / 2);
    bottom = Math.max(bottom, current.y + current.height / 2);
    for (const childId of current.childIds) {
      const child = layout.points.get(childId);
      if (child) queue.push(child);
    }
  }
  return { left: left - 28, top: top - 28, right: right + 28, bottom: bottom + 28 };
}

export function forestConnector(a: ForestPoint, b: ForestPoint) {
  const startX = a.x + a.width / 2;
  const endX = Math.max(startX + 12, b.x - b.width / 2);
  const mid = (startX + endX) / 2;
  return `M${startX},${a.y} C${mid},${a.y} ${mid},${b.y} ${endX},${b.y}`;
}

