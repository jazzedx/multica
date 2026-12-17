"use client";

import type { UpdateIssueRequest } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { AssigneePicker } from "../issues/components/pickers/assignee-picker";

export function FeedbackAcceptAssign({
  disabled,
  handler,
  onAssign,
}: {
  disabled?: boolean;
  handler?: { type: string; id: string; name?: string } | null;
  onAssign: (handler: { type: "member" | "agent"; id: string }) => void;
}) {
  const current =
    handler && (handler.type === "member" || handler.type === "agent")
      ? { type: handler.type as "member" | "agent", id: handler.id }
      : null;
  return (
    <AssigneePicker
      assigneeType={current?.type ?? null}
      assigneeId={current?.id ?? null}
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
          {current ? "改派处理人" : "指派处理人"}
          {current && handler?.name?.trim() ? (
            <span className="ml-1 max-w-32 truncate text-muted-foreground">{handler.name.trim()}</span>
          ) : null}
        </Button>
      }
    />
  );
}