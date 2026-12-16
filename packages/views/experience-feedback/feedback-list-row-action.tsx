"use client";

import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { Button } from "@multica/ui/components/ui/button";
import { CollectionEmptyValue } from "../layout/collection-list";

function isTerminalStatus(status: string): boolean {
  return status === "closed" || status === "declined";
}

export function FeedbackListRowAction({
  row,
  onAccept,
  onHandover,
  onVerifyPass,
  acceptPending,
  verifyPending,
}: {
  row: ExperienceFeedbackListItem;
  onAccept?: (row: ExperienceFeedbackListItem) => void;
  onHandover?: (row: ExperienceFeedbackListItem) => void;
  onVerifyPass?: (row: ExperienceFeedbackListItem) => void;
  acceptPending?: boolean;
  verifyPending?: boolean;
}) {
  if (isTerminalStatus(row.status)) {
    return <CollectionEmptyValue />;
  }

  if (row.permissions.can_accept && row.status === "pending") {
    return (
      <Button
        type="button"
        size="sm"
        className="h-8"
        disabled={acceptPending}
        onClick={(e) => {
          e.stopPropagation();
          onAccept?.(row);
        }}
      >
        接纳
      </Button>
    );
  }

  if (row.permissions.can_verify && row.status === "awaiting_verification") {
    return (
      <Button
        type="button"
        size="sm"
        className="h-8"
        disabled={verifyPending}
        onClick={(e) => {
          e.stopPropagation();
          onVerifyPass?.(row);
        }}
      >
        通过
      </Button>
    );
  }

  if (
    row.permissions.can_handover &&
    !row.linked_issue &&
    (row.status === "accepted" || row.status === "in_progress")
  ) {
    return (
      <Button
        type="button"
        size="sm"
        variant="default"
        className="h-8 bg-foreground text-background hover:bg-foreground/90"
        onClick={(e) => {
          e.stopPropagation();
          onHandover?.(row);
        }}
      >
        交接
      </Button>
    );
  }

  return <CollectionEmptyValue />;
}