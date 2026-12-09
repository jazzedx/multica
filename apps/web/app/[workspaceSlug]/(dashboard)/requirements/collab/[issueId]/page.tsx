"use client";

import { use } from "react";
import { RequirementWorkbench } from "@multica/custom-requirements/collab";

export default function RequirementCollabPage({
  params,
}: {
  params: Promise<{ issueId: string }>;
}) {
  const { issueId } = use(params);
  return <RequirementWorkbench issueId={issueId} />;
}
