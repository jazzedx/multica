import type { BlueprintTask } from "./model";

export const BLUEPRINT_NODE_WIDTH = 240;
export const BLUEPRINT_NODE_HEIGHT = 112;
const HORIZONTAL_GAP = 72;
const VERTICAL_GAP = 24;
const PADDING = 24;

export interface BlueprintGraphNode {
  id: string;
  task: BlueprintTask;
  column: number;
  /** One-based dependency wave: tasks with no prerequisites are wave 1. */
  wave: number;
  row: number;
  x: number;
  y: number;
}

export interface BlueprintGraphWave {
  wave: number;
  column: number;
  x: number;
  width: number;
  taskIds: string[];
}

export interface BlueprintGraphEdge {
  from: string;
  to: string;
  path: string;
}

export interface BlueprintGraphLayout {
  nodes: BlueprintGraphNode[];
  edges: BlueprintGraphEdge[];
  waves: BlueprintGraphWave[];
  width: number;
  height: number;
  hasCycle: boolean;
}

interface Point {
  x: number;
  y: number;
}

function roundedPath(points: Point[], radius = 12): string {
  if (points.length < 2) return "";
  const [start, ...rest] = points;
  let path = `M ${start!.x} ${start!.y}`;
  for (let index = 0; index < rest.length; index++) {
    const corner = rest[index]!;
    const next = rest[index + 1];
    if (!next) {
      path += ` L ${corner.x} ${corner.y}`;
      break;
    }
    const previous = index === 0 ? start! : rest[index - 1]!;
    const inLength = Math.hypot(corner.x - previous.x, corner.y - previous.y);
    const outLength = Math.hypot(next.x - corner.x, next.y - corner.y);
    if (inLength === 0 || outLength === 0) {
      path += ` L ${corner.x} ${corner.y}`;
      continue;
    }
    const cornerRadius = Math.min(radius, inLength / 2, outLength / 2);
    const before = {
      x: corner.x - ((corner.x - previous.x) / inLength) * cornerRadius,
      y: corner.y - ((corner.y - previous.y) / inLength) * cornerRadius,
    };
    const after = {
      x: corner.x + ((next.x - corner.x) / outLength) * cornerRadius,
      y: corner.y + ((next.y - corner.y) / outLength) * cornerRadius,
    };
    path += ` L ${before.x} ${before.y} Q ${corner.x} ${corner.y} ${after.x} ${after.y}`;
  }
  return path;
}

function adjacentPath(from: BlueprintGraphNode, to: BlueprintGraphNode): string {
  const startX = from.x + BLUEPRINT_NODE_WIDTH;
  const startY = from.y + BLUEPRINT_NODE_HEIGHT / 2;
  const endX = to.x;
  const endY = to.y + BLUEPRINT_NODE_HEIGHT / 2;
  const curve = Math.min(80, Math.max(24, (endX - startX) / 2));
  return `M ${startX} ${startY} C ${startX + curve} ${startY}, ${endX - curve} ${endY}, ${endX} ${endY}`;
}

function forwardPath(from: BlueprintGraphNode, to: BlueprintGraphNode): string {
  const startX = from.x + BLUEPRINT_NODE_WIDTH;
  const startY = from.y + BLUEPRINT_NODE_HEIGHT / 2;
  const endX = to.x;
  const endY = to.y + BLUEPRINT_NODE_HEIGHT / 2;
  const sourceGapX = startX + HORIZONTAL_GAP / 2;
  const targetGapX = endX - HORIZONTAL_GAP / 2;
  const corridorY = from.y + BLUEPRINT_NODE_HEIGHT + VERTICAL_GAP / 2;
  return roundedPath([
    { x: startX, y: startY },
    { x: sourceGapX, y: startY },
    { x: sourceGapX, y: corridorY },
    { x: targetGapX, y: corridorY },
    { x: targetGapX, y: endY },
    { x: endX, y: endY },
  ]);
}

function backPath(from: BlueprintGraphNode, to: BlueprintGraphNode, laneY: number): string {
  const startX = from.x + BLUEPRINT_NODE_WIDTH;
  const startY = from.y + BLUEPRINT_NODE_HEIGHT / 2;
  const endX = to.x;
  const endY = to.y + BLUEPRINT_NODE_HEIGHT / 2;
  const sourceGapX = startX + HORIZONTAL_GAP / 2;
  const targetGapX = endX - HORIZONTAL_GAP / 2;
  return roundedPath([
    { x: startX, y: startY },
    { x: sourceGapX, y: startY },
    { x: sourceGapX, y: laneY },
    { x: targetGapX, y: laneY },
    { x: targetGapX, y: endY },
    { x: endX, y: endY },
  ]);
}

export function layoutBlueprintGraph(tasks: BlueprintTask[]): BlueprintGraphLayout {
  const knownIds = new Set(tasks.map((task) => task.id));
  const dependencies = new Map<string, string[]>();
  for (const task of tasks) {
    const validDeps = [...new Set(task.deps)].filter((dep) => dep !== task.id && knownIds.has(dep));
    dependencies.set(task.id, validDeps);
  }

  let hasCycle = false;
  const layers = new Map<string, number>();
  const visiting = new Set<string>();
  const visit = (id: string): number => {
    const cached = layers.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) {
      hasCycle = true;
      return 0;
    }
    visiting.add(id);
    let layer = 0;
    for (const dep of dependencies.get(id) ?? []) {
      layer = Math.max(layer, visit(dep) + 1);
    }
    visiting.delete(id);
    layers.set(id, layer);
    return layer;
  };
  for (const task of tasks) visit(task.id);

  const columns = new Map<number, BlueprintTask[]>();
  for (const task of tasks) {
    const column = layers.get(task.id) ?? 0;
    const columnTasks = columns.get(column) ?? [];
    columnTasks.push(task);
    columns.set(column, columnTasks);
  }

  const columnCount = columns.size > 0 ? Math.max(...columns.keys()) + 1 : 0;
  const maxRows = Math.max(0, ...[...columns.values()].map((columnTasks) => columnTasks.length));
  const width = columnCount === 0
    ? PADDING * 2
    : PADDING * 2 + columnCount * BLUEPRINT_NODE_WIDTH + (columnCount - 1) * HORIZONTAL_GAP;
  const height = maxRows === 0
    ? PADDING * 2
    : PADDING * 2 + maxRows * BLUEPRINT_NODE_HEIGHT + (maxRows - 1) * VERTICAL_GAP;

  const nodes: BlueprintGraphNode[] = [];
  for (let column = 0; column < columnCount; column++) {
    const columnTasks = columns.get(column) ?? [];
    columnTasks.forEach((task, row) => {
      nodes.push({
        id: task.id,
        task,
        column,
        wave: column + 1,
        row,
        x: PADDING + column * (BLUEPRINT_NODE_WIDTH + HORIZONTAL_GAP),
        y: PADDING + row * (BLUEPRINT_NODE_HEIGHT + VERTICAL_GAP),
      });
    });
  }
  const waves: BlueprintGraphWave[] = [];
  for (let column = 0; column < columnCount; column++) {
    const x = Math.max(0, PADDING + column * (BLUEPRINT_NODE_WIDTH + HORIZONTAL_GAP) - HORIZONTAL_GAP / 2);
    waves.push({
      wave: column + 1,
      column,
      x,
      width: Math.min(width - x, BLUEPRINT_NODE_WIDTH + HORIZONTAL_GAP),
      taskIds: (columns.get(column) ?? []).map((task) => task.id),
    });
  }

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const edges: BlueprintGraphEdge[] = [];
  const laneY = height - PADDING / 2;
  for (const node of nodes) {
    for (const dep of dependencies.get(node.id) ?? []) {
      const from = nodeById.get(dep);
      if (!from) continue;
      let path: string;
      if (node.column === from.column + 1) path = adjacentPath(from, node);
      else if (node.column > from.column + 1) path = forwardPath(from, node);
      else path = backPath(from, node, laneY);
      edges.push({ from: from.id, to: node.id, path });
    }
  }

  return { nodes, edges, waves, width, height, hasCycle };
}
