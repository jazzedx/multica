import type { Issue } from "@multica/core/types";
import type { MissionForest, MissionTree } from "../mission-model";
import type { ViewBounds } from "./camera";

export const FOREST_ROOT = { width: 232, height: 96 };
export const FOREST_CHILD = { width: 200, height: 78 };
export const FOREST_STANDALONE = { width: 232, height: 48 };
export const FOREST_COL = 264;
export const FOREST_ROW = 84;
export const FOREST_STANDALONE_ROW = 58;
export const FOREST_PAD = 24;
export const FOREST_AXIS = 60;
const ROW_PAD = 16;
const SECTION_GAP = 28;
const STANDALONE_HEADER = 44;
const MIN_SCENE_WIDTH = 2800;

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
  /** Total levels in a tree row (1 is the parent level). */
  levels: number;
  count: number;
  standalone: boolean;
  header: boolean;
  index: number;
}

export interface ForestLayout {
  scene: { width: number; height: number };
  points: Map<string, ForestPoint>;
  pointList: ForestPoint[];
  links: ForestLink[];
  groups: ForestGroup[];
  /** Column labels on the shared level axis, in scene coordinates. */
  axis: Array<{ level: number; x: number }>;
  /** Bounds of the broken-down trees; the default camera fits this area. */
  decomposedBounds: ViewBounds;
  standaloneBounds: ViewBounds | null;
  trees: Array<{ treeId: string; bounds: ViewBounds; root: ForestPoint }>;
}

function leafCount(tree: MissionTree) {
  let leaves = 0;
  for (const node of tree.nodes) if (!node.childIds.length) leaves += 1;
  return Math.max(1, leaves);
}

function placeTree(
  tree: MissionTree,
  rowTop: number,
  rootCenterX: number,
  colStep: number,
  rowWidth: number,
  index: number,
  colorOf: (issue: Issue) => string,
  points: Map<string, ForestPoint>,
  links: ForestLink[],
  groups: ForestGroup[],
) {
  const leaves = leafCount(tree);
  const height = ROW_PAD * 2 + leaves * FOREST_ROW;
  const yLocal = new Map<string, number>();
  let cursor = 0;
  for (const node of tree.nodes) {
    if (node.childIds.length) continue;
    yLocal.set(node.issue.id, cursor + FOREST_ROW / 2);
    cursor += FOREST_ROW;
  }
  for (let i = tree.nodes.length - 1; i >= 0; i--) {
    const node = tree.nodes[i]!;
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
  for (const node of tree.nodes) {
    const isRoot = node.depth === 0;
    const size = isRoot ? FOREST_ROOT : FOREST_CHILD;
    points.set(node.issue.id, {
      issue: node.issue,
      x: rootCenterX + node.depth * colStep,
      y: rowTop + ROW_PAD + (yLocal.get(node.issue.id) ?? FOREST_ROW / 2),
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
    });
  }
  for (const node of tree.nodes) {
    if (!node.parentId) continue;
    const a = points.get(node.parentId);
    const b = points.get(node.issue.id);
    if (a && b) links.push({ a, b, color: b.color });
  }
  groups.push({
    key: `tree:${tree.root.issue.id}`,
    x: 0,
    y: rowTop,
    width: rowWidth,
    height,
    treeId: tree.root.issue.id,
    levels: tree.depth + 1,
    count: tree.nodes.length,
    standalone: false,
    header: false,
    index,
  });
  return { height, root: points.get(tree.root.issue.id)! };
}

/**
 * Stacks every parent task top to bottom on one shared level axis: each tree
 * branches left to right by depth (level 1, 2, 3, ...), and tasks that were
 * never broken down follow in their own vertical section.
 */
export function forestLayout(forest: MissionForest, colorOf: (issue: Issue) => string): ForestLayout {
  const points = new Map<string, ForestPoint>();
  const links: ForestLink[] = [];
  const groups: ForestGroup[] = [];
  const trees: ForestLayout["trees"] = [];
  const maxDepth = forest.trees.reduce((peak, tree) => Math.max(peak, tree.depth), 0);
  const rootCenterX = FOREST_PAD + FOREST_ROOT.width / 2;
  // Spread the level columns across the full canvas width: the axis labels
  // tile the whole width and every tree stretches to line up with them.
  const minSpan =
    FOREST_ROOT.width / 2 +
    maxDepth * FOREST_COL +
    Math.max(FOREST_ROOT.width, FOREST_CHILD.width) / 2;
  const rowWidth = Math.max(MIN_SCENE_WIDTH, FOREST_PAD * 2 + minSpan);
  const lastCenterX = rowWidth - FOREST_PAD - Math.max(FOREST_ROOT.width, FOREST_CHILD.width) / 2;
  const colStep = maxDepth > 0 ? (lastCenterX - rootCenterX) / maxDepth : 0;
  const axis = Array.from({ length: maxDepth + 1 }, (_, depth) => ({
    level: depth + 1,
    x: rootCenterX + depth * colStep,
  }));

  let cursorY = FOREST_AXIS;
  const decomposedTop = FOREST_AXIS;
  forest.trees.forEach((tree, index) => {
    const rowTop = cursorY;
    const placed = placeTree(
      tree,
      rowTop,
      rootCenterX,
      colStep,
      rowWidth,
      index,
      colorOf,
      points,
      links,
      groups,
    );
    trees.push({
      treeId: tree.root.issue.id,
      bounds: { left: 0, top: rowTop, right: rowWidth, bottom: rowTop + placed.height },
      root: placed.root,
    });
    cursorY += placed.height;
  });
  const decomposedBottom = cursorY;

  let standaloneBounds: ViewBounds | null = null;
  if (forest.standalone.length) {
    cursorY += SECTION_GAP;
    const headerTop = cursorY;
    groups.push({
      key: "standalone-header",
      x: 0,
      y: headerTop,
      width: rowWidth,
      height: STANDALONE_HEADER,
      treeId: null,
      levels: 1,
      count: forest.standalone.length,
      standalone: true,
      header: true,
      index: 0,
    });
    cursorY += STANDALONE_HEADER;
    forest.standalone.forEach((node, index) => {
      const rowTop = cursorY + index * FOREST_STANDALONE_ROW;
      groups.push({
        key: `standalone:${node.issue.id}`,
        x: 0,
        y: rowTop,
        width: rowWidth,
        height: FOREST_STANDALONE_ROW,
        treeId: null,
        levels: 1,
        count: 1,
        standalone: true,
        header: false,
        index,
      });
      points.set(node.issue.id, {
        issue: node.issue,
        x: rootCenterX,
        y: rowTop + FOREST_STANDALONE_ROW / 2,
        width: FOREST_STANDALONE.width,
        height: FOREST_STANDALONE.height,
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
    cursorY += forest.standalone.length * FOREST_STANDALONE_ROW;
    standaloneBounds = {
      left: 0,
      top: headerTop,
      right: rowWidth,
      bottom: cursorY,
    };
  }

  const defaultBottom =
    decomposedBottom > decomposedTop
      ? decomposedBottom
      : Math.min(cursorY, decomposedTop + FOREST_STANDALONE_ROW * 12);
  return {
    scene: {
      width: rowWidth + FOREST_PAD,
      height: Math.max(cursorY, 360) + FOREST_PAD,
    },
    points,
    pointList: [...points.values()],
    links,
    groups,
    axis,
    decomposedBounds: { left: 0, top: decomposedTop, right: rowWidth, bottom: defaultBottom },
    standaloneBounds,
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

/** The hovered or selected task's ancestor path plus its whole subtree. */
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
