import { useQueries, useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { issueStatusListOptions } from "@multica/core/issue-statuses";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows";
import { issueDetailOptions } from "@multica/core/issues";
import { projectListOptions } from "@multica/core/projects";
import { agentListOptions, memberListOptions, squadListOptions } from "@multica/core/workspace/queries";
import {
  pipelineSquadIds,
  resolveRequirementFlowSource,
  type FlowSourceSquadMemberRow,
  type RequirementFlowSource,
  type SettledFlowSourceRows,
} from "./flow-source";

/**
 * The real flow source for one requirement issue (MULT-36).
 *
 * It reads the workspace's own caches — issue, projects, workflows, status
 * catalog, people, agents and squads — so the page shares them with the rest of
 * the app and a workflow edit invalidates the same keys. Squad rosters come
 * from `GET /api/squads/{id}/members`: the list endpoint's preview truncates,
 * and a truncated roster would drop the human member.
 */

export const requirementFlowSourceKeys = {
  all: (wsId: string, issueId: string) => ["custom-requirements", "flow-source", wsId, issueId] as const,
  squadMembers: (squadId: string) => ["custom-requirements", "squad-members", squadId] as const,
};

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : String(error);
}

/**
 * The flow the page renders, with loading and failure as first-class states.
 * A failed read never turns into a template: the page is told what failed.
 */
export function useRequirementFlowSource(wsId: string, issueId: string): RequirementFlowSource {
  const issue = useQuery(issueDetailOptions(wsId, issueId));
  const projects = useQuery(projectListOptions(wsId));
  const workflows = useQuery(issueWorkflowListOptions(wsId));
  const statuses = useQuery(issueStatusListOptions(wsId));
  const agents = useQuery(agentListOptions(wsId));
  const members = useQuery(memberListOptions(wsId));
  const squads = useQuery(squadListOptions(wsId));

  const squadRows = squads.data ?? [];
  const memberQueries = useQueries({
    queries: squadRows.map((squad) => ({
      queryKey: requirementFlowSourceKeys.squadMembers(squad.id),
      queryFn: () => api.listSquadMembers(squad.id),
      enabled: !squad.archived_at,
    })),
  });

  const failed = issue.error ?? projects.error ?? workflows.error ?? statuses.error ?? agents.error ?? members.error ?? squads.error;
  if (failed) return { status: "failed", message: errorMessage(failed) };

  const projectRows = projects.data;
  const workflowRows = workflows.data;
  if (issue.data === undefined || projectRows === undefined || workflowRows === undefined) {
    return { status: "loading" };
  }
  if (statuses.data === undefined || agents.data === undefined || members.data === undefined) {
    return { status: "loading" };
  }
  if (issue.data === null) return { status: "no_issue" };

  // Only the squads the pipeline actually hands work to need a full roster; a
  // squad nobody names never blocks the page.
  const project = projectRows.find((row) => row.id === issue.data.project_id) ?? null;  const workflow = project
    ? (project.workflow_id ? workflowRows.find((row) => row.id === project.workflow_id) : undefined) ??
      workflowRows.find((row) => row.is_default) ??
      null
    : null;
  const neededSquadIds = workflow ? pipelineSquadIds(workflow) : [];

  const squadMembers: Record<string, FlowSourceSquadMemberRow[]> = {};
  for (const [index, squad] of squadRows.entries()) {
    if (!neededSquadIds.includes(squad.id)) continue;
    const query = memberQueries[index];
    if (!query) continue;
    if (query.error) return { status: "failed", message: errorMessage(query.error) };
    if (!query.data) return { status: "loading" };
    squadMembers[squad.id] = query.data.map((row) => ({
      member_type: row.member_type,
      member_id: row.member_id,
      role: row.role,
    }));
  }

  const rows: SettledFlowSourceRows = {
    issue: { id: issue.data.id, project_id: issue.data.project_id },
    project: project ? { id: project.id, name: project.title, workflow_id: project.workflow_id } : null,
    workflows: workflowRows,
    statuses: statuses.data.map((status) => ({ key: status.key, name: status.name })),
    agents: agents.data.map((agent) => ({
      id: agent.id,
      name: agent.name,
      archived_at: agent.archived_at,
    })),
    members: members.data.map((member) => ({
      id: member.id,
      user_id: member.user_id,
      name: member.name,
    })),
    squads: squadRows.map((squad) => ({
      id: squad.id,
      name: squad.name,
      leader_id: squad.leader_id,
      archived_at: squad.archived_at,
    })),
    squadMembers,
  };
  return resolveRequirementFlowSource(rows);
}
