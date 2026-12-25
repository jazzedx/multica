import type { Issue } from "@multica/core/types";
import type { Mission } from "../mission-model";
import { ink, issueGroup, statusTone } from "./overview-series";
import type { ViewBounds } from "./camera";

export const CARD = { width: 190, height: 92 };
const STEP = 118,
  COLUMN = 268,
  GUTTER = 24;
export type PlanPoint = {
  x: number;
  y: number;
  column: number;
  color: string;
  issue: Issue;
  width: number;
  height: number;
};
type PlanLink = { a: PlanPoint; b: PlanPoint };
export type PlanScene = ReturnType<typeof missionScene>;
export type PlanMode = "dependencies" | "tree";

function hierarchy(mission: Mission) {
  const levels: Issue[][] = [[mission.root]];
  for (const node of mission.nodes) {
    const level = node.depth + 1;
    (levels[level] ??= []).push(node.issue);
  }
  return levels;
}

// Balance whole branches around the root. Each subtree reserves one row per
// leaf, so narrow and deeply nested missions do not collide.
function balanceTree(
  mission: Mission,
  points: Map<string, PlanPoint>,
  scene: { width: number; height: number },
) {
  const units = new Map<string, number>();
  const widths = [0, 0];
  const rows = [0, 0];
  const positions = new Map<string, { side: number; first: number; next: number }>();
  for (let i = mission.nodes.length - 1; i >= 0; i--) {
    const { issue } = mission.nodes[i]!;
    const parent = issue.parent_issue_id!;
    units.set(parent, (units.get(parent) ?? 0) + (units.get(issue.id) ?? 1));
  }
  let left = 0,
    right = 0;
  for (const { issue, depth } of mission.nodes) {
    const span = units.get(issue.id) ?? 1;
    const parent = positions.get(issue.parent_issue_id!);
    const side = parent?.side ?? (rows[0]! <= rows[1]! ? 0 : 1);
    const first = parent?.next ?? rows[side]!;
    if (parent) parent.next += span;
    else rows[side] = rows[side]! + span;
    positions.set(issue.id, { side, first, next: first });
    widths[side] = Math.max(widths[side]!, depth + 1);
    if (side === 0) left = widths[side]!;
    else right = widths[side]!;
  }
  const spacing = 310;
  const row = 74;
  const center = 135 + left * spacing;
  scene.width = 270 + (left + right) * spacing;
  scene.height = Math.max(325, Math.max(...rows) * row + 24);
  const root = points.get(mission.root.id)!;
  root.x = center;
  root.y = scene.height / 2;
  root.width = 228;
  for (const { issue } of mission.nodes) {
    const p = points.get(issue.id)!;
    const pos = positions.get(issue.id)!;
    const size = units.get(issue.id) ?? 1;
    p.x = center + (pos.side === 0 ? -1 : 1) * p.column * spacing;
    p.y = scene.height / 2 + (pos.first + (size - rows[pos.side]!) / 2) * row;
    p.height = 62;
    p.width = 226;
  }
  return root;
}

export function missionScene(mission: Mission, mode: PlanMode) {
  const groups = mode === "tree" ? hierarchy(mission) : mission.waves.map((wave) => wave.map((n) => n.issue));
  const rows = groups.reduce((peak, column) => Math.max(peak, column.length), 1);
  const scene = {
    width: 2 * GUTTER + (groups.length - 1) * COLUMN + CARD.width,
    height: Math.max(325, rows * STEP + 56),
  };
  const points = new Map<string, PlanPoint>();
  const columns = groups.map((column, index) => {
    const x = GUTTER + index * COLUMN + CARD.width / 2;
    const size = column.length;
    const cells = column.map((issue, i) => {
      const y = scene.height / 2 + 18 + (i - (size - 1) / 2) * STEP;
      const point = { x, y, ...CARD, column: index, issue, color: ink(statusTone[issueGroup(issue)]) };
      points.set(issue.id, point);
      return point;
    });
    return { x, y: scene.height / 2 + 18, size, cells, index };
  });
  const origin = mode === "tree" ? balanceTree(mission, points, scene) : undefined;
  if (origin)
    for (const c of columns) {
      c.x = origin.x;
      c.y = origin.y;
    }
  const incoming = new Map<string, Set<string>>(),
    outgoing = new Map<string, Set<string>>();
  const links: PlanLink[] = [];
  function connect(from: string, to: string) {
    const a = points.get(from),
      b = points.get(to);
    if (!a || !b) return;
    const before = incoming.get(to) ?? new Set<string>();
    if (before.has(from)) return;
    before.add(from);
    incoming.set(to, before);
    const after = outgoing.get(from) ?? new Set<string>();
    after.add(to);
    outgoing.set(from, after);
    links.push({ a, b });
  }
  if (mode === "tree") {
    for (const { issue } of mission.nodes)
      if (issue.parent_issue_id) connect(issue.parent_issue_id, issue.id);
  } else {
    for (const edge of mission.edges) connect(edge.sourceId, edge.targetId);
  }
  return { scene, origin, mode, points, columns, links, incoming, outgoing };
}
export function tracePlan(plan: PlanScene, key: string) {
  const walk = (edges: Map<string, Set<string>>) => {
    const reached = new Set([key]);
    for (const id of reached) for (const neighbor of edges.get(id) ?? []) reached.add(neighbor);
    return reached;
  };
  return new Set([...walk(plan.incoming), ...walk(plan.outgoing)]);
}

export function inFrame(plan: PlanScene, bounds: ViewBounds) {
  const cols =
    plan.mode === "tree"
      ? plan.columns
      : plan.columns.filter((c) => c.x >= bounds.left - COLUMN && c.x <= bounds.right + COLUMN);
  const nodes = cols.flatMap((c) =>
    c.cells.filter(
      (p) =>
        p.x >= bounds.left - COLUMN &&
        p.x <= bounds.right + COLUMN &&
        p.y >= bounds.top - STEP &&
        p.y <= bounds.bottom + STEP,
    ),
  );
  const ids = new Set(nodes.map((p) => p.issue.id));
  const links = plan.links.filter(
    (l) => ids.has(l.b.issue.id) || (plan.mode !== "tree" && ids.has(l.a.issue.id)),
  );
  return { nodes, cols, links };
}

export function connector(a: PlanPoint, b: PlanPoint) {
  if (a.column >= b.column) {
    const start = a.x + CARD.width / 2,
      end = b.x + CARD.width / 2;
    return `M${start},${a.y} C${start + 28},${a.y - 35} ${end + 28},${b.y + 35} ${end},${b.y}`;
  }
  const dir = b.x < a.x ? -1 : 1;
  const start = a.x + (dir * a.width) / 2,
    end = b.x - (dir * b.width) / 2;
  if (b.column - a.column === 1) {
    const middle = (start + end) / 2;
    return `M${start},${a.y} C${middle},${a.y} ${middle},${b.y} ${end},${b.y}`;
  }
  // Route long links through the gap, keeping intermediate cards readable.
  const offset = a.y > b.y ? -STEP / 2 : STEP / 2;
  const via = a.y + offset;
  return `M${start},${a.y} C${start + 26},${a.y} ${start + 24},${via} ${start + 49},${via} H${end - 50} C${end - 28},${via} ${end - 30},${b.y} ${end},${b.y}`;
}
