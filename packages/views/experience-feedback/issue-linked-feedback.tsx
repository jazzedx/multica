"use client";

import { Fragment } from "react";
import { useQuery } from "@tanstack/react-query";
import { useFeatureEnabled } from "@multica/core/config";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { experienceFeedbackListOptions } from "@multica/core/experience-feedback/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { useT } from "../i18n";
import { AppLink } from "../navigation";

// More than a handful of feedback items on one task is rare; the row is a
// pointer into the hub, not a list.
const LINKED_FEEDBACK_LIMIT = 5;

/**
 * The feedback items an issue is linked to, as one line in the issue sidebar,
 * so whoever changes the issue sees that it moves someone's feedback. Each id
 * opens the item in the feedback hub. Renders nothing while the hub is off,
 * while loading, or when no feedback the viewer can see links to the issue.
 */
export function IssueLinkedFeedback({ issueId }: { issueId: string }) {
  const enabled = useFeatureEnabled(EXPERIENCE_FEEDBACK_V1_FLAG, false);
  const wsId = useWorkspaceId();
  const p = useWorkspacePaths();
  const { t } = useT("issues");
  const { data } = useQuery({
    ...experienceFeedbackListOptions(wsId, {
      linked_issue_id: issueId,
      page_size: LINKED_FEEDBACK_LIMIT,
    }),
    enabled: enabled && !!wsId && !!issueId,
  });
  const items = data?.items ?? [];
  if (!enabled || items.length === 0) return null;
  return (
    <p data-testid="issue-linked-feedback" className="mb-2 px-4 text-caption text-muted-foreground">
      {t(($) => $.feedback_board.linked_feedback)}{" "}
      {items.map((item, index) => (
        <Fragment key={item.id}>
          {index > 0 && ", "}
          <AppLink
            href={`${p.feedback()}?ref=${encodeURIComponent(item.display_id)}`}
            title={item.title}
            className="rounded-xs text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {item.display_id}
          </AppLink>
        </Fragment>
      ))}
    </p>
  );
}
