"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { useCurrentMember } from "@multica/core/permissions";
import type { Issue } from "@multica/core/types";
import { issueReviewOptions } from "@multica/core/workbench";
import { TaskReviewPanel } from "../../boards/task-board/task-review-panel";

/**
 * Human review on the issue page. The same panel, query and update the
 * Boards task drawer uses, shown only while the issue awaits review and the
 * viewer is offered a review decision. Once shown it stays mounted for this
 * issue, so the decision dialog can finish and the recorded review appears
 * after the status moves on.
 */
export function IssueReviewSection({ issue }: { issue: Issue }) {
  const wsId = issue.workspace_id;
  const { userId, role } = useCurrentMember(wsId);
  const paths = useWorkspacePaths();
  const [shownFor, setShownFor] = useState<string | null>(null);
  const shown = shownFor === issue.id;
  const awaiting = issue.status === "in_review";
  const member = !!userId && !!role && role !== "guest";
  const review = useQuery({
    ...issueReviewOptions(wsId, userId ?? "", issue.id, issue.revision),
    enabled: member && !!issue.revision && (awaiting || shown),
  });
  const data = review.data;
  const canReview = member && awaiting && !!data && (!!data.approve || !!data.return);

  useEffect(() => {
    if (canReview) setShownFor(issue.id);
  }, [canReview, issue.id]);

  if (!member || !(canReview || shown)) return null;
  return (
    <div className="mt-6" data-issue-review>
      {/* Keyed like the Boards drawer: the panel freezes a draft per issue. */}
      <TaskReviewPanel
        key={issue.id}
        issue={issue}
        query={review}
        issueHref={paths.issueDetail(issueRouteRef(issue))}
      />
    </div>
  );
}
