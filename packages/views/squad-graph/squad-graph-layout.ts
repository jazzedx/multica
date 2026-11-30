// Places a squad graph model on the canvas. The columns are fixed by meaning
// (intake, leader, members, outcomes), so unlike the sub-issue graph there is
// no layering to compute: a node's column is given and only its row is laid
// out. Every edge is one cubic curve, which lets the canvas tween an edge
// from its old shape to its new one.

import type { SquadGraphEdge, SquadGraphModel } from "./squad-graph-model";

export interface SquadGraphSize {
  nodeWidth: number;
  nodeHeight: number;
  gapX: number;
  gapY: number;
  /** Room left of the first column for the arcs between issues. */
  marginLeft: number;
  /** Room above the nodes for the column titles. */
  headerHeight: number;
}

export interface PlacedSquadNode {
  id: string;
  column: number;
  x: number;
  y: number;
}

export interface PlacedSquadEdge extends SquadGraphEdge {
  /** `M x y C x1 y1, x2 y2, x y` from the source's edge to the target's. */
  path: string;
  /** Where the edge arrives, for the end marker. */
  end: { x: number; y: number };
  /** The curve's midpoint, where a count sits. */
  mid: { x: number; y: number };
}

export interface SquadGraphLayout {
  nodes: PlacedSquadNode[];
  edges: PlacedSquadEdge[];
  /** Left edge of each of the four columns, for their titles. */
  columns: number[];
  width: number;
  height: number;
}

const COLUMN_COUNT = 4;
/** How far an edge leaves its anchor's centre when its reverse is drawn too. */
const PAIR_OFFSET = 6;

const curve = (x1: number, y1: number, cx1: number, cx2: number, x2: number, y2: number) =>
  `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`;

export function layoutSquadGraph(model: SquadGraphModel, size: SquadGraphSize): SquadGraphLayout {
  const columns = Array.from({ length: COLUMN_COUNT }, (_, column) => size.marginLeft + column * (size.nodeWidth + size.gapX));
  const rows: string[][] = columns.map(() => []);
  for (const node of model.nodes) rows[node.column]!.push(node.id);

  const pitch = size.nodeHeight + size.gapY;
  const tallest = Math.max(1, ...rows.map((ids) => ids.length));
  const bodyHeight = tallest * pitch - size.gapY;

  const placed = new Map<string, PlacedSquadNode>();
  rows.forEach((ids, column) => {
    // Shorter columns sit centred beside the tallest, so the leader faces the
    // middle of its members.
    const top = size.headerHeight + Math.round((bodyHeight - (ids.length * pitch - size.gapY)) / 2);
    ids.forEach((id, row) => placed.set(id, { id, column, x: columns[column]!, y: top + row * pitch }));
  });

  const ids = new Set(model.edges.map((edge) => edge.id));
  const half = size.nodeHeight / 2;
  const edges: PlacedSquadEdge[] = [];
  for (const edge of model.edges) {
    const from = placed.get(edge.from);
    const to = placed.get(edge.to);
    if (!from || !to) continue;
    // A report back shares its two nodes with the hand-off it answers; the
    // pair is drawn as two lanes instead of one line.
    const paired = ids.has(`${edge.to}>${edge.from}`);
    let path: string;
    let end: { x: number; y: number };
    let mid: { x: number; y: number };
    if (from.column === to.column) {
      // Within a column the edge bows out to the side that has room: issues to
      // the left margin, everyone else into the gap on the right.
      const left = from.column === 0;
      const x = left ? from.x : from.x + size.nodeWidth;
      const span = Math.abs(to.y - from.y) / pitch;
      const reach = Math.min(left ? size.marginLeft - 2 : size.gapX / 2, 8 + span * 4) * (left ? -1 : 1);
      const y1 = from.y + half + (paired ? PAIR_OFFSET : 0);
      const y2 = to.y + half - (paired ? PAIR_OFFSET : 0);
      path = curve(x, y1, x + reach, x + reach, x, y2);
      end = { x, y: y2 };
      // Both control points sit `reach` out, so the curve peaks at 3/4 of it.
      mid = { x: x + reach * 0.75, y: (y1 + y2) / 2 };
    } else {
      const forward = from.column < to.column;
      const x1 = forward ? from.x + size.nodeWidth : from.x;
      const x2 = forward ? to.x : to.x + size.nodeWidth;
      const lane = paired ? (forward ? -PAIR_OFFSET : PAIR_OFFSET) : 0;
      const y1 = from.y + half + lane;
      const y2 = to.y + half + lane;
      const bend = (size.gapX / 2 + 4) * (forward ? 1 : -1);
      path = curve(x1, y1, x1 + bend, x2 - bend, x2, y2);
      end = { x: x2, y: y2 };
      mid = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
    }
    edges.push({ ...edge, path, end, mid });
  }

  return {
    nodes: [...placed.values()],
    edges,
    columns,
    width: columns[COLUMN_COUNT - 1]! + size.nodeWidth,
    height: size.headerHeight + bodyHeight,
  };
}
