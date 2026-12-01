import { issueStatusCategory } from "@multica/core/issues";
import type { Agent, Issue, Squad, SquadMember } from "@multica/core/types";

export interface ExecutionCounts {
  total: number;
  unstarted: number;
  started: number;
  done: number;
  closed: number;
  blocked: number;
}

export interface SquadExecution {
  squad: Squad;
  counts: ExecutionCounts;
  completion: number;
  issueIds: string[];
}

export interface AgentExecution {
  agent: Agent;
  issueCount: number;
  activeCount: number;
  doneCount: number;
  squadIds: string[];
  handoffCount: number;
  partnerCount: number;
}

export interface CollaborationEdge {
  sourceId: string;
  targetId: string;
  count: number;
  issueIds: string[];
  kinds: Array<"delegation" | "dependency">;
}

export interface WorkspaceOverview {
  summary: ExecutionCounts & { completion: number };
  squads: SquadExecution[];
  agents: AgentExecution[];
  edges: CollaborationEdge[];
}

function emptyCounts(): ExecutionCounts {
  return { total: 0, unstarted: 0, started: 0, done: 0, closed: 0, blocked: 0 };
}

function addIssue(counts: ExecutionCounts, issue: Issue) {
  const category = issueStatusCategory(issue);
  counts.total++;
  if (category) counts[category]++;
  if (issue.status === "blocked") counts.blocked++;
}

function completionOf(counts: ExecutionCounts) {
  const denominator = counts.total - counts.closed;
  return denominator > 0 ? Math.round((counts.done / denominator) * 100) : 0;
}

export function buildWorkspaceOverview(
  issues: readonly Issue[],
  squads: readonly Squad[],
  agents: readonly Agent[],
  memberships: Readonly<Record<string, readonly SquadMember[] | undefined>>,
): WorkspaceOverview {
  const liveSquads = squads.filter((squad) => !squad.archived_at);
  const liveAgents = agents.filter((agent) => !agent.archived_at);
  const agentIds = new Set(liveAgents.map((agent) => agent.id));
  const squadById = new Map(liveSquads.map((squad) => [squad.id, squad]));
  const issueById = new Map(issues.map((issue) => [issue.id, issue]));
  const summary = emptyCounts();
  issues.forEach((issue) => addIssue(summary, issue));

  const squadIssues = new Map<string, Set<string>>();
  const squadAgentIds = new Map<string, Set<string>>();
  for (const squad of liveSquads) {
    const members = (memberships[squad.id] ?? [])
      .filter((member) => member.member_type === "agent" && agentIds.has(member.member_id))
      .map((member) => member.member_id);
    const squadAgents = new Set(members);
    if (agentIds.has(squad.leader_id)) squadAgents.add(squad.leader_id);
    squadAgentIds.set(squad.id, squadAgents);
    squadIssues.set(squad.id, new Set());
  }

  const agentIssues = new Map<string, Issue[]>(liveAgents.map((agent) => [agent.id, []]));
  const resolveAgent = (issue: Issue | undefined) => {
    if (!issue?.assignee_id) return null;
    if (issue.assignee_type === "agent") return agentIds.has(issue.assignee_id) ? issue.assignee_id : null;
    if (issue.assignee_type === "squad") {
      const leaderId = squadById.get(issue.assignee_id)?.leader_id;
      return leaderId && agentIds.has(leaderId) ? leaderId : null;
    }
    return null;
  };

  for (const issue of issues) {
    const agentId = resolveAgent(issue);
    if (agentId) agentIssues.get(agentId)?.push(issue);
    if (issue.assignee_type === "squad" && issue.assignee_id && squadIssues.has(issue.assignee_id)) {
      squadIssues.get(issue.assignee_id)?.add(issue.id);
    }
    if (issue.assignee_type === "agent" && issue.assignee_id) {
      for (const squad of liveSquads) {
        if (squadAgentIds.get(squad.id)?.has(issue.assignee_id)) squadIssues.get(squad.id)?.add(issue.id);
      }
    }
  }

  const edgeMap = new Map<string, CollaborationEdge>();
  const addEdge = (fromId: string | null, toId: string | null, issueId: string, kind: "delegation" | "dependency") => {
    if (!fromId || !toId || fromId === toId) return;
    const [sourceId, targetId] = fromId < toId ? [fromId, toId] : [toId, fromId];
    const key = `${sourceId}:${targetId}`;
    const edge = edgeMap.get(key) ?? { sourceId, targetId, count: 0, issueIds: [], kinds: [] };
    edge.count++;
    if (!edge.issueIds.includes(issueId)) edge.issueIds.push(issueId);
    if (!edge.kinds.includes(kind)) edge.kinds.push(kind);
    edgeMap.set(key, edge);
  };

  for (const issue of issues) {
    if (issue.parent_issue_id) {
      addEdge(resolveAgent(issueById.get(issue.parent_issue_id)), resolveAgent(issue), issue.id, "delegation");
    }
    for (const blocker of issue.blocked_by ?? []) {
      addEdge(resolveAgent(issueById.get(blocker.id)), resolveAgent(issue), issue.id, "dependency");
    }
  }
  const edges = [...edgeMap.values()].sort((a, b) => b.count - a.count || a.sourceId.localeCompare(b.sourceId));

  const squadExecutions = liveSquads.map((squad) => {
    const issueIds = [...(squadIssues.get(squad.id) ?? [])];
    const counts = emptyCounts();
    issueIds.forEach((id) => {
      const issue = issueById.get(id);
      if (issue) addIssue(counts, issue);
    });
    return { squad, counts, completion: completionOf(counts), issueIds };
  }).sort((a, b) => b.counts.started - a.counts.started || b.counts.total - a.counts.total || a.squad.name.localeCompare(b.squad.name));

  const agentExecutions = liveAgents.map((agent) => {
    const assigned = agentIssues.get(agent.id) ?? [];
    const relatedEdges = edges.filter((edge) => edge.sourceId === agent.id || edge.targetId === agent.id);
    return {
      agent,
      issueCount: assigned.length,
      activeCount: assigned.filter((issue) => issueStatusCategory(issue) === "started").length,
      doneCount: assigned.filter((issue) => issueStatusCategory(issue) === "done").length,
      squadIds: liveSquads.filter((squad) => squadAgentIds.get(squad.id)?.has(agent.id)).map((squad) => squad.id),
      handoffCount: relatedEdges.reduce((sum, edge) => sum + edge.count, 0),
      partnerCount: relatedEdges.length,
    };
  }).sort((a, b) => b.issueCount - a.issueCount || b.handoffCount - a.handoffCount || a.agent.name.localeCompare(b.agent.name));

  return { summary: { ...summary, completion: completionOf(summary) }, squads: squadExecutions, agents: agentExecutions, edges };
}
