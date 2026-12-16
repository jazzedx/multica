"use client";

import type { UpdateIssueRequest } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { AssigneePicker } from "../issues/components/pickers/assignee-picker";

export function FeedbackAcceptAssign({
  disabled,
  onAssign,
}: {
  disabled?: boolean;
  onAssign: (handler: { type: "member" | "agent"; id: string }) => void;
}) {
  return (
    <AssigneePicker
      assigneeType={null}
      assigneeId={null}
      recordPicks={false}
      onUpdate={(updates: Partial<UpdateIssueRequest>) => {
        const type = updates.assignee_type;
        const id = updates.assignee_id;
        if (type !== "member" && type !== "agent") return;
        if (!id) return;
        onAssign({ type, id });
      }}
      trigger={
        <Button type="button" size="sm" variant="outline" className="h-7" disabled={disabled}>
          指派
        </Button>
      }
    />
  );
}