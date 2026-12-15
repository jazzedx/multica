import { queryOptions } from "@tanstack/react-query";
import { api } from "../api";

export const serviceAccountKeys = {
  all: (wsId: string) => ["workspaces", wsId, "service-account"] as const,
  state: (wsId: string) => [...serviceAccountKeys.all(wsId), "state"] as const,
  daemonCredentials: (wsId: string) =>
    [...serviceAccountKeys.all(wsId), "daemon-credentials"] as const,
};

export function serviceAccountOptions(wsId: string) {
  return queryOptions({
    queryKey: serviceAccountKeys.state(wsId),
    queryFn: () => api.getWorkspaceServiceAccount(wsId),
    enabled: !!wsId,
  });
}

export function serviceAccountDaemonCredentialsOptions(wsId: string) {
  return queryOptions({
    queryKey: serviceAccountKeys.daemonCredentials(wsId),
    queryFn: () => api.listServiceAccountDaemonCredentials(wsId),
    enabled: !!wsId,
  });
}
