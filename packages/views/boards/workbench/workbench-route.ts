import {
  workbenchScopes,
  workbenchOwners,
  type WorkbenchScope,
  type WorkbenchOwner,
} from "@multica/core/workbench";
import { boardViewSearch } from "../board-views";

export type WorkbenchViewFilter = { scope: WorkbenchScope; owner: WorkbenchOwner; projectId?: string };

export function parseWorkbenchView(params: URLSearchParams): WorkbenchViewFilter {
  const projectId = params.get("project");
  return {
    scope: workbenchScopes.find((scope) => params.get("scope") === scope) ?? "mine",
    owner: workbenchOwners.find((owner) => params.get("owner") === owner) ?? "all",
    projectId:
      projectId && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(projectId)
        ? projectId
        : undefined,
  };
}

// Only durable filters belong in a shared link. Keep typed searches private.
export function workbenchSearch({
  scope = "mine",
  owner = "all",
  projectId,
}: Partial<WorkbenchViewFilter> = {}) {
  const params = new URLSearchParams(boardViewSearch("workbench"));
  if (scope !== "mine") params.set("scope", scope);
  if (owner !== "all") params.set("owner", owner);
  if (projectId) params.set("project", projectId);
  return "?" + params.toString();
}
