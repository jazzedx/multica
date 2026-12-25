import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { serviceAccountKeys } from "./queries";
import { workspaceKeys } from "../workspace/queries";
import { runtimeKeys } from "../runtimes/queries";
import { agentTaskSnapshotKeys } from "../agents/queries";

/** Turns the workspace service account on (creates it as a member). */
export function useEnableServiceAccount(wsId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.enableWorkspaceServiceAccount(wsId),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: serviceAccountKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: workspaceKeys.members(wsId) });
    },
  });
}

/**
 * Turns the service account off. The server archives the agents on its
 * runtimes and cancels their tasks, so every projection of those is
 * refreshed once it settles.
 */
export function useDisableServiceAccount(wsId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.disableWorkspaceServiceAccount(wsId),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: serviceAccountKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: workspaceKeys.members(wsId) });
      qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });
      qc.invalidateQueries({ queryKey: runtimeKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: agentTaskSnapshotKeys.all(wsId) });
    },
  });
}

/** Issues a one-hour login token for a new self-hosted daemon. */
export function useIssueServiceAccountBootstrapToken(wsId: string) {
  return useMutation({
    mutationFn: () => api.issueServiceAccountBootstrapToken(wsId),
  });
}

export function useRevokeServiceAccountDaemonCredential(wsId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (credentialId: string) =>
      api.revokeServiceAccountDaemonCredential(wsId, credentialId),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: serviceAccountKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: runtimeKeys.all(wsId) });
    },
  });
}
