import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { WSClient } from "../api/ws-client";
import { deliveryIssueKeys } from "../delivery/queries";
import { issueKeys } from "../issues/queries";
import { projectSidebarSource } from "../issues/sidebar-list";
import { getCurrentWsId } from "../platform/workspace-storage";
import { markForCoalescedRefresh } from "./coalesced-refresh";

/**
 * A project's task order (pins and manual moves) is shared by everyone who
 * sees the project. When another member or tab changes it, re-read the two
 * lists that show it: the project's row in the sidebar and its drill-down on
 * the delivery board. The order is computed by the server, so nothing is
 * patched here.
 */
export function useProjectIssueOrderSync(client: WSClient | null) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!client) return;
    return client.on("project_issue_order:changed", (payload) => {
      const wsId = getCurrentWsId();
      const projectId = (payload as { project_id?: unknown } | null)?.project_id;
      if (!wsId || typeof projectId !== "string" || !projectId) return;
      markForCoalescedRefresh(qc, wsId, [
        { queryKey: [...issueKeys.sidebarAll(wsId), projectSidebarSource(projectId)] },
        { queryKey: deliveryIssueKeys.byProject(wsId, projectId) },
      ]);
    });
  }, [client, qc]);
}
