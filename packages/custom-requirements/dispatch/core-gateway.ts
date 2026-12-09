import { isAgentRuntimeBound } from "@multica/core/agents";
import type { ApiClient } from "@multica/core/api";
import type {
  MulticaDispatchGateway,
  DispatchAgentLike,
  DispatchCommentLike,
  DispatchIssueLike,
  DispatchMemberLike,
  DispatchSquadLike,
} from "./gateway";

type GatewayApi = Pick<
  ApiClient,
  | "getIssue"
  | "listComments"
  | "listChildIssues"
  | "listTasksByIssue"
  | "createIssue"
  | "createComment"
  | "listMembers"
  | "listAgents"
  | "listSquads"
>;

/**
 * The gateway over the workspace's own API client. It only maps values: every
 * decision about what to create stays in the adapter.
 */
export function createCoreApiGateway(api: GatewayApi, workspaceId: string): MulticaDispatchGateway {
  return {
    getIssue: (issueId) => api.getIssue(issueId) as Promise<DispatchIssueLike>,
    listComments: async (issueId): Promise<DispatchCommentLike[]> =>
      (await api.listComments(issueId)).map((comment) => ({
        content: comment.content,
        created_at: comment.created_at,
      })),
    listChildren: async (parentIssueId): Promise<DispatchIssueLike[]> =>
      (await api.listChildIssues(parentIssueId)).issues,
    listRuns: (issueId) => api.listTasksByIssue(issueId),
    createIssue: (request) => api.createIssue(request) as Promise<DispatchIssueLike>,
    addComment: async (issueId, content) => {
      await api.createComment(issueId, content);
    },
    listMembers: async (): Promise<DispatchMemberLike[]> =>
      (await api.listMembers(workspaceId)).map((member) => ({ id: member.id, user_id: member.user_id })),
    listAgents: async (): Promise<DispatchAgentLike[]> =>
      (await api.listAgents({ workspace_id: workspaceId })).map((agent) => ({
        id: agent.id,
        name: agent.name,
        archived_at: agent.archived_at,
        runtime_bound: isAgentRuntimeBound(agent),
      })),
    listSquads: async (): Promise<DispatchSquadLike[]> =>
      (await api.listSquads()).map((squad) => ({
        id: squad.id,
        leader_id: squad.leader_id,
        archived_at: squad.archived_at,
      })),
  };
}
