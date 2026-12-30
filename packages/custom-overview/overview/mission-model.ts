import type { Issue } from "@multica/core/types";
import { issueStatusCategory } from "@multica/core/issues";

export interface MissionNode {
  issue: Issue;
  depth: number;
  externalBlockers: string[];
}

export interface MissionDependency {
  sourceId: string;
  targetId: string;
}

export interface MissionCounts {
  total: number;
  unstarted: number;
  started: number;
  done: number;
  closed: number;
  blocked: number;
}

export interface Mission {
  root: Issue;
  nodes: MissionNode[];
  nodeById: Map<string, MissionNode>;
  waves: MissionNode[][];
  edges: MissionDependency[];
  counts: MissionCounts;
  completion: number;
  hasCycles: boolean;
}

export interface MissionOverview {
  missions: Mission[];
  missionById: Map<string, Mission>;
}

export interface ForestNode {
  issue: Issue;
  depth: number;
  parentId: string | null;
  childIds: string[];
  treeId: string;
  subtreeSize: number;
  subtreeDepth: number;
  externalBlockers: string[];
}

export interface MissionTree {
  root: ForestNode;
  nodes: ForestNode[];
  nodeById: Map<string, ForestNode>;
  depth: number;
  counts: MissionCounts;
  completion: number;
}

export interface MissionForest {
  /** Parent tasks that have at least one visible subtask. */
  trees: MissionTree[];
  /** Parent tasks without subtasks, kept in the overview so every task is visible. */
  standalone: ForestNode[];
  nodeById: Map<string, ForestNode>;
  /** Tasks per decomposition level: 0 is the parent level, 1+ are subtask levels. */
  depthCounts: number[];
  /** Parent tasks per tree depth: index 1 is a one-level breakdown. */
  missionDepthCounts: number[];
  totals: {
    trees: number;
    standalone: number;
    tasks: number;
    subtasks: number;
    maxDepth: number;
  };
}

function compareIssues(left: Issue, right: Issue) {
  const order = (left.position ?? 0) - (right.position ?? 0);
  if (order !== 0) return order;
  const number = (left.number ?? 0) - (right.number ?? 0);
  if (number !== 0) return number;
  return left.identifier.localeCompare(right.identifier);
}

function isOpen(issue: Issue) {
  const category = issueStatusCategory(issue);
  return category !== "done" && category !== "closed";
}

/**
 * Every visible task as one forest: parent tasks with subtasks become trees
 * laid out by depth, while tasks without subtasks are returned separately so
 * the board can show them without pretending they were broken down.
 */
export function buildMissionForest(issues: readonly Issue[]): MissionForest {
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  const children = new Map<string, Issue[]>();
  for (const issue of issues) {
    const parentId = issue.parent_issue_id;
    if (!parentId || parentId === issue.id || !byId.has(parentId)) continue;
    const list = children.get(parentId) ?? [];
    list.push(issue);
    children.set(parentId, list);
  }
  for (const list of children.values()) list.sort(compareIssues);

  const visited = new Set<string>();
  const nodeById = new Map<string, ForestNode>();

  const buildStandalone = (issue: Issue): ForestNode => {
    visited.add(issue.id);
    const node: ForestNode = {
      issue,
      depth: 0,
      parentId: null,
      childIds: [],
      treeId: issue.id,
      subtreeSize: 1,
      subtreeDepth: 0,
      externalBlockers: (issue.blocked_by ?? []).map((blocker) => blocker.identifier ?? blocker.id),
    };
    nodeById.set(issue.id, node);
    return node;
  };

  const buildTree = (rootIssue: Issue): MissionTree => {
    const nodes: ForestNode[] = [];
    const treeNodes = new Map<string, ForestNode>();
    const queue: Array<{ issue: Issue; depth: number; parentId: string | null }> = [
      { issue: rootIssue, depth: 0, parentId: null },
    ];
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const current = queue[cursor]!;
      if (visited.has(current.issue.id)) continue;
      visited.add(current.issue.id);
      const node: ForestNode = {
        issue: current.issue,
        depth: current.depth,
        parentId: current.parentId,
        childIds: [],
        treeId: rootIssue.id,
        subtreeSize: 1,
        subtreeDepth: 0,
        externalBlockers: [],
      };
      nodes.push(node);
      treeNodes.set(node.issue.id, node);
      nodeById.set(node.issue.id, node);
      for (const child of children.get(current.issue.id) ?? []) {
        if (visited.has(child.id)) continue;
        node.childIds.push(child.id);
        queue.push({ issue: child, depth: current.depth + 1, parentId: current.issue.id });
      }
    }
    for (let index = nodes.length - 1; index >= 0; index--) {
      const node = nodes[index]!;
      if (!node.parentId) continue;
      const parent = treeNodes.get(node.parentId);
      if (!parent) continue;
      parent.subtreeSize += node.subtreeSize;
      parent.subtreeDepth = Math.max(parent.subtreeDepth, node.subtreeDepth + 1);
    }
    for (const node of nodes) {
      node.externalBlockers = (node.issue.blocked_by ?? [])
        .filter((blocker) => !treeNodes.has(blocker.id))
        .map((blocker) => blocker.identifier ?? blocker.id);
    }
    const depth = nodes.reduce((peak, node) => Math.max(peak, node.depth), 0);
    const counts = countIssues(nodes.map((node) => node.issue));
    const denominator = counts.total - counts.closed;
    return {
      root: treeNodes.get(rootIssue.id)!,
      nodes,
      nodeById: treeNodes,
      depth,
      counts,
      completion: denominator > 0 ? Math.round((counts.done / denominator) * 100) : 0,
    };
  };

  const trees: MissionTree[] = [];
  const standalone: ForestNode[] = [];
  const roots = issues.filter(
    (issue) => !issue.parent_issue_id || issue.parent_issue_id === issue.id || !byId.has(issue.parent_issue_id),
  );
  const consider = (issue: Issue) => {
    if (visited.has(issue.id)) return;
    if ((children.get(issue.id)?.length ?? 0) > 0) trees.push(buildTree(issue));
    else standalone.push(buildStandalone(issue));
  };
  for (const root of roots) consider(root);
  // A parent cycle leaves its members without a top-level parent; show each
  // remaining component as its own tree instead of dropping it from the board.
  for (const issue of issues) consider(issue);

  trees.sort((left, right) => {
    const leftOpen = left.counts.total - left.counts.done - left.counts.closed;
    const rightOpen = right.counts.total - right.counts.done - right.counts.closed;
    if (leftOpen > 0 !== rightOpen > 0) return leftOpen > 0 ? -1 : 1;
    if (right.counts.blocked !== left.counts.blocked) return right.counts.blocked - left.counts.blocked;
    const updated =
      new Date(right.root.issue.updated_at).getTime() - new Date(left.root.issue.updated_at).getTime();
    return updated || compareIssues(left.root.issue, right.root.issue);
  });
  standalone.sort(
    (left, right) =>
      Number(isOpen(right.issue)) - Number(isOpen(left.issue)) ||
      new Date(right.issue.updated_at).getTime() - new Date(left.issue.updated_at).getTime() ||
      compareIssues(left.issue, right.issue),
  );

  const allNodes = [...nodeById.values()];
  const maxDepth = allNodes.reduce((peak, node) => Math.max(peak, node.depth), 0);
  const depthCounts = allNodes.length ? Array<number>(maxDepth + 1).fill(0) : [];
  const missionDepthCounts = allNodes.length ? Array<number>(maxDepth + 1).fill(0) : [];
  for (const node of allNodes) depthCounts[node.depth] = (depthCounts[node.depth] ?? 0) + 1;
  for (const tree of trees) missionDepthCounts[tree.depth] = (missionDepthCounts[tree.depth] ?? 0) + 1;

  return {
    trees,
    standalone,
    nodeById,
    depthCounts,
    missionDepthCounts,
    totals: {
      trees: trees.length,
      standalone: standalone.length,
      tasks: allNodes.length,
      subtasks: allNodes.length - trees.length - standalone.length,
      maxDepth,
    },
  };
}

export function buildMissionOverview(issues: readonly Issue[]): MissionOverview {
  const visible = issues;
  const byId = new Map(visible.map((issue) => [issue.id, issue]));
  const descendants = new Map<string, Issue[]>();

  for (const issue of visible) {
    if (!issue.parent_issue_id || !byId.has(issue.parent_issue_id)) continue;
    const siblings = descendants.get(issue.parent_issue_id) ?? [];
    siblings.push(issue);
    descendants.set(issue.parent_issue_id, siblings);
  }

  const missions: Mission[] = [];
  for (const root of visible) {
    const children = descendants.get(root.id);
    if (!children?.length) continue;
    if (root.parent_issue_id && byId.has(root.parent_issue_id)) continue;

    const nodes: MissionNode[] = [];
    const nodeById = new Map<string, MissionNode>();
    const queue = [{ issue: root, depth: 0 }];
    const visited = new Set<string>();
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const current = queue[cursor];
      if (!current || visited.has(current.issue.id)) continue;
      visited.add(current.issue.id);
      if (current.depth > 0) {
        const node = {
          issue: current.issue,
          depth: current.depth - 1,
          externalBlockers: [],
        };
        nodes.push(node);
        nodeById.set(current.issue.id, node);
      }
      for (const child of descendants.get(current.issue.id) ?? []) {
        queue.push({ issue: child, depth: current.depth + 1 });
      }
    }

    const counts = countIssues(nodes.map((node) => node.issue));
    const edges = nodes.flatMap((node) =>
      (node.issue.blocked_by ?? [])
        .filter((blocker) => nodeById.has(blocker.id))
        .map((blocker) => ({
          sourceId: blocker.id,
          targetId: node.issue.id,
        })),
    );
    for (const node of nodes) {
      node.externalBlockers = (node.issue.blocked_by ?? [])
        .filter((blocker) => !nodeById.has(blocker.id))
        .map((blocker) => blocker.identifier ?? blocker.id);
    }

    const { waves, hasCycles } = buildWaves(nodes, edges);
    edges.sort(
      (left, right) =>
        left.sourceId.localeCompare(right.sourceId) || left.targetId.localeCompare(right.targetId),
    );
    const denominator = counts.total - counts.closed;
    missions.push({
      root,
      nodes,
      nodeById,
      waves,
      edges,
      counts,
      completion: denominator > 0 ? Math.round((counts.done / denominator) * 100) : 0,
      hasCycles,
    });
  }

  missions.sort((left, right) => {
    const leftOpen = left.counts.total - left.counts.done - left.counts.closed;
    const rightOpen = right.counts.total - right.counts.done - right.counts.closed;
    if (leftOpen > 0 !== rightOpen > 0) return leftOpen > 0 ? -1 : 1;
    if (right.counts.blocked !== left.counts.blocked) {
      return right.counts.blocked - left.counts.blocked;
    }
    return new Date(right.root.updated_at).getTime() - new Date(left.root.updated_at).getTime();
  });

  return {
    missions,
    missionById: new Map(missions.map((mission) => [mission.root.id, mission])),
  };
}

function countIssues(issues: Issue[]) {
  const counts = {
    total: issues.length,
    unstarted: 0,
    started: 0,
    done: 0,
    closed: 0,
    blocked: 0,
  };
  for (const issue of issues) {
    switch (issueStatusCategory(issue)) {
      case "unstarted":
        counts.unstarted += 1;
        break;
      case "started":
        counts.started += 1;
        break;
      case "done":
        counts.done += 1;
        break;
      case "closed":
        counts.closed += 1;
        break;
    }
    if (issue.status === "blocked") counts.blocked += 1;
  }
  return counts;
}

// A binary heap of ready tasks avoids scanning the entire tree for each wave.
// Depth and stage only break ties between tasks whose dependencies are met.
function enqueue(queue: MissionNode[], node: MissionNode) {
  let i = queue.length;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (compareNodes(queue[parent]!, node) <= 0) break;
    queue[i] = queue[parent]!;
    i = parent;
  }
  queue[i] = node;
}

function dequeue(queue: MissionNode[]) {
  const first = queue[0]!;
  const tail = queue.pop()!;
  if (queue.length) {
    let i = 0;
    while (2 * i + 1 < queue.length) {
      let child = 2 * i + 1;
      if (child + 1 < queue.length && compareNodes(queue[child + 1]!, queue[child]!) < 0) child++;
      if (compareNodes(tail, queue[child]!) <= 0) break;
      queue[i] = queue[child]!;
      i = child;
    }
    queue[i] = tail;
  }
  return first;
}

function buildWaves(nodes: MissionNode[], edges: MissionDependency[]) {
  const remaining = new Map(nodes.map((node) => [node.issue.id, node]));
  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map<string, number>();
  for (const edge of edges) {
    const targets = outgoing.get(edge.sourceId) ?? new Set<string>();
    if (targets.has(edge.targetId)) continue;
    targets.add(edge.targetId);
    outgoing.set(edge.sourceId, targets);
    incoming.set(edge.targetId, (incoming.get(edge.targetId) ?? 0) + 1);
  }
  const ready: MissionNode[] = [];
  for (const node of nodes) if (!incoming.has(node.issue.id)) enqueue(ready, node);
  const waves: MissionNode[][] = [];
  while (ready.length) {
    const first = ready[0]!;
    const wave: MissionNode[] = [];
    while (
      ready.length &&
      ready[0]!.depth === first.depth &&
      (ready[0]!.issue.stage ?? 0) === (first.issue.stage ?? 0)
    )
      wave.push(dequeue(ready));
    waves.push(wave);
    // Do not release the next wave until the entire current wave is fixed.
    for (const node of wave) {
      remaining.delete(node.issue.id);
      for (const id of outgoing.get(node.issue.id) ?? []) {
        const count = incoming.get(id)! - 1;
        incoming.set(id, count);
        if (!count) enqueue(ready, remaining.get(id)!);
      }
    }
  }
  // The remaining subgraph consists of cycles and tasks that depend on them.
  if (remaining.size) waves.push([...remaining.values()].sort(compareNodes));
  return { waves, hasCycles: remaining.size > 0 };
}

function compareNodes(left: MissionNode, right: MissionNode) {
  if (left.depth !== right.depth) return left.depth - right.depth;
  const stageOrder = (left.issue.stage ?? 0) - (right.issue.stage ?? 0);
  if (stageOrder !== 0) return stageOrder;
  return left.issue.identifier.localeCompare(right.issue.identifier);
}
