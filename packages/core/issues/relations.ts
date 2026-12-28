import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { issueKeys } from "./queries";

function refreshAfterRelationWrite(qc: ReturnType<typeof useQueryClient>, wsId: string, issueId: string) {
  void qc.invalidateQueries({ queryKey: issueKeys.relations(wsId, issueId) });
  void qc.invalidateQueries({ queryKey: issueKeys.detail(wsId, issueId), exact: true });
}

/** Adds a manual relation to an issue (VTX-447). */
export function useCreateIssueRelation(wsId: string, issueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { target_issue_id: string; relation_type: string; reason?: string }) =>
      api.createIssueRelation(issueId, data),
    onSuccess: () => refreshAfterRelationWrite(qc, wsId, issueId),
  });
}

/** Removes a relation from an issue; a mirrored parent/dependency edge is cleared too. */
export function useDeleteIssueRelation(wsId: string, issueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (relationId: string) => api.deleteIssueRelation(issueId, relationId),
    onSuccess: () => refreshAfterRelationWrite(qc, wsId, issueId),
  });
}
