// Places a flow model on the canvas. The columns are fixed by meaning (the
// model names them), so only a node's row is laid out. On the agents board
// the worker column is cut into one block per squad, each under its name.
// Every edge is one cubic curve, which lets the canvas tween an edge from its
// old shape to its new one.

import type { FlowEdge, FlowModel } from "./boards-model";

export interface FlowSize {
  nodeWidth: number;
  nodeHeight: number;
  gapX: number;
  gapY: number;
  /** Room left of the first column, for the arcs between two of its nodes. */
  marginLeft: number;
  /** Room above the nodes for the column titles. */
  headerHeight: number;
  /** Height of a squad's name above its agents. */
  groupLabelHeight: number;
  /** Space between two squads' blocks. */
  groupGap: number;
}

/** The narrowest a column and the gap between two columns may get to fit. */
const MIN_NODE_WIDTH = 112;
const MIN_GAP_X = 22;

/**
 * `size`, narrowed until `columns` of it fit in `width`: the gaps give way
 * first, then the nodes. Returns `size` itself when it already fits or the
 * width is not known yet. Past the minimums the canvas scrolls sideways.
 */
export function fitFlowSize(size: FlowSize, columns: number, width: number): FlowSize {
  const gaps = Math.max(0, columns - 1);
  const needed = (nodeWidth: number, gapX: number) => size.marginLeft + columns * nodeWidth + gaps * gapX;
  if (width <= 0 || columns <= 0 || needed(size.nodeWidth, size.gapX) <= width) return size;
  const room = width - size.marginLeft;
  const gapX = gaps === 0 ? size.gapX : Math.max(MIN_GAP_X, Math.min(size.gapX, Math.floor((room - columns * size.nodeWidth) / gaps)));
  const nodeWidth = Math.max(MIN_NODE_WIDTH, Math.min(size.nodeWidth, Math.floor((room - gaps * gapX) / columns)));
  return { ...size, nodeWidth, gapX };
}

export interface PlacedFlowNode {
  id: string;
  column: number;
  x: number;
  y: number;
}

/** A squad's block in the worker column: where its name goes. */
export interface PlacedFlowGroup {
  key: string;
  x: number;
  y: number;
}

export interface PlacedFlowEdge extends FlowEdge {
  /** `M x y C x1 y1, x2 y2, x y` from the source's edge to the target's. */
  path: string;
  /** Where the edge arrives, for the end marker. */
  end: { x: number; y: number };
  /** Where a count sits: the curve's midpoint, or beside it for one of a pair. */
  mid: { x: number; y: number };
}

export interface FlowLayout {
  nodes: PlacedFlowNode[];
  groups: PlacedFlowGroup[];
  edges: PlacedFlowEdge[];
  /** Left edge of each of the model's columns, for their titles. */
  columns: number[];
  width: number;
  height: number;
}

/** How far an edge leaves its anchor's centre when its reverse is drawn too. */
const PAIR_OFFSET = 6;
/** How far each count of such a pair moves from the curve's midpoint, within a column. */
const PAIR_COUNT_OFFSET = 10;
/**
 * The same between two columns, as a share of the curve: far enough that the
 * two counts clear each other in the narrowest gap the canvas is drawn with.
 */
const PAIR_COUNT_SHIFT = 0.25;
/** A short column is centred beside the tallest, but no further down than this. */
const MAX_CENTRE_DROP = 200;

const curve = (x1: number, y1: number, cx1: number, cx2: number, x2: number, y2: number) =>
  `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`;

/** One coordinate of a cubic curve at `t`. */
const along = (p0: number, p1: number, p2: number, p3: number, t: number) => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
};

export function layoutFlow(model: FlowModel, size: FlowSize): FlowLayout {
  const columns = model.columns.map((_, column) => size.marginLeft + column * (size.nodeWidth + size.gapX));
  const pitch = size.nodeHeight + size.gapY;

  // Each column as offsets from its own top; the columns are then centred
  // beside the tallest.
  const offsets = new Map<string, number>();
  const groupOffsets: { key: string; column: number; y: number }[] = [];
  const heights = columns.map(() => 0);
  for (let column = 0; column < columns.length; column += 1) {
    let y = 0;
    let group: string | null = null;
    let first = true;
    for (const node of model.nodes) {
      if (node.column !== column) continue;
      if (node.group !== null && node.group !== group) {
        if (!first) y += size.groupGap - size.gapY;
        groupOffsets.push({ key: node.group, column, y });
        y += size.groupLabelHeight;
        group = node.group;
      }
      offsets.set(node.id, y);
      y += pitch;
      first = false;
    }
    heights[column] = Math.max(0, y - size.gapY);
  }
  const bodyHeight = Math.max(size.nodeHeight, ...heights);
  // Centred, up to a point: beside forty agents, the requesters and the
  // outcomes still start on the first screen.
  const tops = heights.map(
    (height) => size.headerHeight + Math.min(MAX_CENTRE_DROP, Math.round((bodyHeight - height) / 2)),
  );

  const placed = new Map<string, PlacedFlowNode>();
  for (const node of model.nodes) {
    placed.set(node.id, { id: node.id, column: node.column, x: columns[node.column]!, y: tops[node.column]! + offsets.get(node.id)! });
  }
  const groups = groupOffsets.map((group) => ({ key: group.key, x: columns[group.column]!, y: tops[group.column]! + group.y }));

  const ids = new Set(model.edges.map((edge) => edge.id));
  const half = size.nodeHeight / 2;
  const edges: PlacedFlowEdge[] = [];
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
      // Within a column the edge bows out to the side that has room, further
      // the more rows it spans: the first column into the left margin, every
      // other into the gap on its right.
      const left = from.column === 0;
      const x = left ? from.x : from.x + size.nodeWidth;
      const span = Math.abs(to.y - from.y) / pitch;
      const room = Math.max(0, (left ? size.marginLeft : size.gapX / 2) - 2);
      const reach = Math.min(room, 10 + span * 5) * (left ? -1 : 1);
      const y1 = from.y + half + (paired ? PAIR_OFFSET : 0);
      const y2 = to.y + half - (paired ? PAIR_OFFSET : 0);
      path = curve(x, y1, x + reach, x + reach, x, y2);
      end = { x, y: y2 };
      // Both control points sit `reach` out, so the curve peaks at 3/4 of it.
      // The two counts of a pair step apart along the curve, each toward its
      // own arrowhead, or they would sit on one spot.
      mid = { x: x + reach * 0.75, y: (y1 + y2) / 2 + (paired ? (y2 > y1 ? PAIR_COUNT_OFFSET : -PAIR_COUNT_OFFSET) : 0) };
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
      // Each count of a pair sits past the middle, toward its own arrowhead.
      const t = 0.5 + PAIR_COUNT_SHIFT;
      mid = paired
        ? { x: along(x1, x1 + bend, x2 - bend, x2, t), y: along(y1, y1, y2, y2, t) }
        : { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
    }
    edges.push({ ...edge, path, end, mid });
  }

  return {
    nodes: [...placed.values()],
    groups,
    edges,
    columns,
    width: columns[columns.length - 1]! + size.nodeWidth,
    height: size.headerHeight + bodyHeight,
  };
}
