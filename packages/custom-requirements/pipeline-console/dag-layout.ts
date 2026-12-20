import type { ConsoleEdge, ConsoleNode } from "./model";

export const DAG_NODE_WIDTH = 148;
export const DAG_NODE_HEIGHT = 78;
const DAG_GAP_X = 40;
const DAG_GAP_Y = 28;
const DAG_PADDING = 20;

export interface DagLayoutNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
}

export interface DagLayoutEdge {
  id: string;
  from: string;
  to: string;
  kind: ConsoleEdge["kind"];
  state: ConsoleEdge["state"];
  path: string;
}

export interface DagLayout {
  width: number;
  height: number;
  nodes: DagLayoutNode[];
  edges: DagLayoutEdge[];
}

function curve(x1: number, y1: number, x2: number, y2: number): string {
  const mid = x1 + (x2 - x1) / 2;
  return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
}

/**
 * Deterministic layered DAG layout: dependency edges advance one layer,
 * fix nodes sit one layer right of their source node. Pure and unit-tested.
 */
export function layoutDag(
  nodes: readonly Pick<ConsoleNode, "id" | "kind" | "fix_of" | "deps">[],
  edges: readonly Pick<ConsoleEdge, "id" | "from" | "to" | "kind" | "state">[],
): DagLayout {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const depsByNode = new Map<string, string[]>();
  for (const node of nodes) {
    depsByNode.set(
      node.id,
      node.deps.filter((dep) => nodeIds.has(dep)),
    );
  }
  const fixSource = new Map<string, string>();
  for (const node of nodes) {
    if (node.kind === "fix" && node.fix_of && nodeIds.has(node.fix_of)) {
      fixSource.set(node.id, node.fix_of);
    }
    if (node.fix_of && node.kind !== "fix" && nodeIds.has(node.fix_of)) {
      fixSource.set(node.id, node.fix_of);
    }
  }
  // Also honor explicit rework edges when fix_of is missing.
  for (const edge of edges) {
    if (edge.kind === "rework" && nodeIds.has(edge.from) && nodeIds.has(edge.to)) {
      fixSource.set(edge.to, edge.from);
    }
  }

  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const layerOf = (id: string): number => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let layer = 0;
    for (const dep of depsByNode.get(id) ?? []) {
      layer = Math.max(layer, layerOf(dep) + 1);
    }
    const source = fixSource.get(id);
    if (source) layer = Math.max(layer, layerOf(source) + 1);
    visiting.delete(id);
    memo.set(id, layer);
    return layer;
  };
  for (const node of nodes) layerOf(node.id);

  const layers = new Map<number, string[]>();
  for (const node of nodes) {
    const layer = memo.get(node.id) ?? 0;
    const list = layers.get(layer) ?? [];
    list.push(node.id);
    layers.set(layer, list);
  }
  const sortedLayers = [...layers.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(1, ...sortedLayers.map((layer) => layers.get(layer)?.length ?? 0));
  const height = DAG_PADDING * 2 + maxRows * DAG_NODE_HEIGHT + (maxRows - 1) * DAG_GAP_Y;
  const maxLayer = sortedLayers[sortedLayers.length - 1] ?? 0;
  const width = DAG_PADDING * 2 + (maxLayer + 1) * DAG_NODE_WIDTH + maxLayer * DAG_GAP_X;

  const positioned = new Map<string, DagLayoutNode>();
  for (const layer of sortedLayers) {
    const ids = [...(layers.get(layer) ?? [])].sort((a, b) => a.localeCompare(b));
    const totalHeight = ids.length * DAG_NODE_HEIGHT + (ids.length - 1) * DAG_GAP_Y;
    const startY = Math.round((height - totalHeight) / 2);
    ids.forEach((id, index) => {
      positioned.set(id, {
        id,
        x: DAG_PADDING + layer * (DAG_NODE_WIDTH + DAG_GAP_X),
        y: startY + index * (DAG_NODE_HEIGHT + DAG_GAP_Y),
        width: DAG_NODE_WIDTH,
        height: DAG_NODE_HEIGHT,
        layer,
      });
    });
  }

  const layoutEdges: DagLayoutEdge[] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    const from = positioned.get(edge.from);
    const to = positioned.get(edge.to);
    if (!from || !to) continue;
    const key = `${edge.kind}:${edge.from}->${edge.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Route back edges (to <= from layer) around below so arrows stay readable.
    let d: string;
    if (to.x <= from.x) {
      const startX = from.x + from.width / 2;
      const startY = from.y + from.height;
      const endX = to.x + to.width / 2;
      const endY = to.y + to.height;
      const dip = Math.max(startY, endY) + 36;
      d = `M ${startX} ${startY} C ${startX} ${dip}, ${endX} ${dip}, ${endX} ${endY}`;
    } else {
      d = curve(
        from.x + from.width,
        from.y + from.height / 2,
        to.x,
        to.y + to.height / 2,
      );
    }
    layoutEdges.push({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      kind: edge.kind,
      state: edge.state,
      path: d,
    });
  }

  return {
    width: Math.max(width, DAG_NODE_WIDTH + DAG_PADDING * 2),
    height: Math.max(height, DAG_NODE_HEIGHT + DAG_PADDING * 2),
    nodes: nodes
      .map((node) => positioned.get(node.id))
      .filter((item): item is DagLayoutNode => Boolean(item)),
    edges: layoutEdges,
  };
}
