"use client";

import { use } from "react";
import { IssueDetailRoute } from "@multica/views/issues/components";
import { ErrorBoundary } from "@multica/ui/components/common/error-boundary";
import { RequirementCoveragePanel } from "@multica/custom-requirements/coverage-panel";
import { LinearFlowBar } from "@multica/custom-requirements/linear-flow";
import { FlowpilotPanel } from "@multica/custom-requirements/flowpilot";

export default function IssueDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return (
    <ErrorBoundary resetKeys={[id]}>
      <RequirementCoveragePanel issueId={id} />
      <LinearFlowBar issueId={id} />
      <FlowpilotPanel issueId={id} />
      <IssueDetailRoute routeId={id} />
    </ErrorBoundary>
  );
}
