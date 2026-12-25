"use client";

import { IssueSurface } from "../surface/issue-surface";
import { IssueViewHeader } from "../../issue-views/view-header";
import { IssuesPageEmptyState } from "./my-work-empty-state";

const WORKSPACE_BASE = { kind: "workspace" } as const;
const WORKSPACE_SCOPE = { type: "workspace" } as const;

export function IssuesPage() {
  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <IssueSurface
        scope={WORKSPACE_SCOPE}
        modes={["board", "list", "table", "swimlane"]}
        batchToolbar="list"
        renderHeader={({ controller }) => <IssueViewHeader controller={controller} base={WORKSPACE_BASE} />}
        renderEmpty={({ controller, canCreate }) => (
          <IssuesPageEmptyState controller={controller} canCreate={canCreate} />
        )}
      />
    </div>
  );
}
