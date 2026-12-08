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

export interface Mission {
  root: Issue;
  nodes: MissionNode[];
  nodeById: Map<string, MissionNode>;
  waves: MissionNode[][];
  edges: MissionDependency[];
  counts: {
    total: number;
    unstarted: number;
    started: number;
    done: number;
    closed: number;
    blocked: number;
  };
  completion: number;
  hasCycles: boolean;
}

export interface MissionOverview {
  missions: Mission[];
  missionById: Map<string, Mission>;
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
    while (queue.length > 0) {
      const current = queue.shift();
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
    edges.sort((left, right) =>
      left.sourceId.localeCompare(right.sourceId) ||
      left.targetId.localeCompare(right.targetId),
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
    if ((leftOpen > 0) !== (rightOpen > 0)) return leftOpen > 0 ? -1 : 1;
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

function buildWaves(nodes: MissionNode[], edges: MissionDependency[]) {
  const remaining = new Set(nodes.map((node) => node.issue.id));
  const incoming = new Map<string, Set<string>>();
  for (const node of nodes) {
    incoming.set(node.issue.id, new Set());
  }
  for (const edge of edges) {
    incoming.get(edge.targetId)?.add(edge.sourceId);
  }

  const waves: MissionNode[][] = [];
  let hasCycles = false;
  while (remaining.size > 0) {
    let candidates = nodes.filter((node) => {
      if (!remaining.has(node.issue.id)) return false;
      for (const blocker of incoming.get(node.issue.id) ?? []) {
        if (remaining.has(blocker)) return false;
      }
      return true;
    });
    const minimumDepth = Math.min(
      ...nodes
        .filter((node) => remaining.has(node.issue.id))
        .map((node) => node.depth),
    );
    candidates = candidates.filter((node) => node.depth === minimumDepth);
    const minimumStage = Math.min(
      ...candidates.map((node) => node.issue.stage ?? 0),
    );
    candidates = candidates.filter((node) => (node.issue.stage ?? 0) === minimumStage);
    if (candidates.length === 0) {
      hasCycles = true;
      candidates = nodes.filter(
        (node) => remaining.has(node.issue.id) && node.depth === minimumDepth,
      );
    }
    const wave = candidates.sort(compareNodes);
    waves.push(wave);
    for (const node of wave) remaining.delete(node.issue.id);
  }

  return { waves, hasCycles };
}

function compareNodes(left: MissionNode, right: MissionNode) {
  if (left.depth !== right.depth) return left.depth - right.depth;
  const stageOrder = (left.issue.stage ?? 0) - (right.issue.stage ?? 0);
  if (stageOrder !== 0) return stageOrder;
  return left.issue.identifier.localeCompare(right.issue.identifier);
}
