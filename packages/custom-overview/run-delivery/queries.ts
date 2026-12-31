import { queryOptions } from "@tanstack/react-query";
import { workbenchKeys } from "@multica/core/workbench";
import { api, ApiError, parseWithFallback } from "@multica/core/api";
import { deliverySchema, dispatchSchema, type Verification, type Acceptance, type Decision, type Delivery, type DeliveryDraft, type Dispatch } from "./model";

export type Scope = { wsId: string; userId: string; issueId: string; runId: string };

function endpoint({ issueId, runId }: Scope) {
  return `/api/issues/${encodeURIComponent(issueId)}/task-runs/${encodeURIComponent(runId)}`;
}

export function runKey({ wsId, userId, issueId, runId }: Scope) {
  return [...workbenchKeys.viewer(wsId, userId), "run-delivery", issueId, runId] as const;
}

function headers(scope: Scope) {
  return { "X-Workspace-ID": scope.wsId, "X-Workspace-Slug": "" };
}

export function denied(error: unknown) {
  return error instanceof ApiError && [401, 403, 404, 410].includes(error.status);
}

function parseDelivery(value: unknown, scope: Scope) {
  const data = parseWithFallback<Delivery | null>(value, deliverySchema, null, {
    endpoint: "task-runs/delivery", sensitive: true,
  });
  if (!data || data.run_id !== scope.runId || (!!data.revision !== !!data.delivery)) {
    throw new Error("Invalid delivery");
  }
  return data;
}

export function deliveryOptions(scope: Scope) {
  return queryOptions({
    queryKey: [...runKey(scope), "delivery"],
    queryFn: async ({ signal }) => parseDelivery(await api.request(endpoint(scope) + "/delivery", { signal, headers: headers(scope) }), scope),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
  });
}

export function dispatchOptions(scope: Scope) {
  return queryOptions({
    queryKey: [...runKey(scope), "dispatch"],
    queryFn: async ({ signal }) => {
      const raw = await api.request(endpoint(scope) + "/dispatch-receipts", { signal, headers: headers(scope) });
      const data = parseWithFallback<{ receipts: Dispatch[] } | null>(raw, dispatchSchema, null, {
        endpoint: "task-runs/dispatch-receipts", sensitive: true,
      });
      if (!data) throw new Error("Invalid dispatch receipts");
      const matching = data.receipts.filter((r) => r.source_run_id === scope.runId || r.actual_run_id === scope.runId || r.requested_run_id === scope.runId);
      return [...new Map(matching.map((r) => [r.request_id, r])).values()];
    },
    retry: false,
    gcTime: 0,
  });
}

export function attachmentsOptions(scope: Scope) {
  return queryOptions({
    queryKey: [...runKey(scope), "attachments"],
    queryFn: async () => (await api.listAttachments(scope.issueId))
      .filter((a) => a.workspace_id === scope.wsId && a.issue_id === scope.issueId && !a.comment_id && !a.chat_session_id && !a.chat_message_id)
      .map(({ id, filename }) => ({ id, filename })),
    retry: false,
    gcTime: 0,
  });
}

export async function saveDelivery(scope: Scope, revision: number, issueRevision: number, requestId: string, change: DeliveryDraft | Decision | Verification | Acceptance) {
  const path = "stage" in change ? "/delivery/verification"
    : !("decision" in change) ? "/delivery"
    : change.decision === "approve" || change.decision === "return" ? "/delivery/acceptance" : "/delivery/receipt";
  const raw = await api.request(endpoint(scope) + path, {
    method: "PUT",
    headers: headers(scope),
    body: JSON.stringify({ expected_revision: revision, expected_issue_revision: issueRevision, request_id: requestId, ...change }),
    sensitiveBody: true,
  });
  return parseDelivery(raw, scope);
}
