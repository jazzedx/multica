"use client";

import { use } from "react";
import { RequirementPipelineDetail } from "@multica/custom-requirements/pipeline";

export default function RequirementPipelineDetailPage({
  params,
}: {
  params: Promise<{ issueId: string }>;
}) {
  const { issueId } = use(params);
  return <RequirementPipelineDetail issueId={issueId} />;
}
