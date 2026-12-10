"use client";

import type { CollaborationIndex } from "../boards-model";
import { BoardIssueLink } from "../board-issue-link";

export function PipelineTaskLink({
  taskId,
  collaborationIndex,
}: {
  taskId: string;
  collaborationIndex: CollaborationIndex | null;
}) {
  if (!collaborationIndex) {
    return <span className="font-mono">{taskId}</span>;
  }
  const key = taskId.toUpperCase();
  const issue = collaborationIndex.snapshot.issues.find(
    (row) => row.identifier.toUpperCase() === key,
  );
  if (!issue) {
    return <span className="font-mono text-muted-foreground">{taskId}</span>;
  }
  return <BoardIssueLink issue={issue} />;
}