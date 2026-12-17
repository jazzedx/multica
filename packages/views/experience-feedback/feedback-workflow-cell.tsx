"use client";

import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { Button } from "@multica/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { ChevronDown, GitMerge } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import {
  experienceFeedbackStatusDotVariant,
  experienceFeedbackStatusLabel,
} from "./feedback-labels";
import { isExperienceFeedbackTerminalStatus } from "./feedback-labels";

/** The row needs the reporter's verification pass right now. */
function feedbackRowNeedsVerifyHint(row: ExperienceFeedbackListItem): boolean {
  return row.status === "awaiting_verification" && row.permissions.can_verify;
}

/**
 * The workflow options the current viewer may pick for this row. The server
 * authors the list per viewer, so a member who is neither admin nor reporter
 * simply gets an empty list and a static pill.
 */
function feedbackRowStatusChoices(
  row: ExperienceFeedbackListItem,
): { to_status: string; action: string }[] {
  if (isExperienceFeedbackTerminalStatus(row.status)) return [];
  return row.transitions;
}

function StatusDot({ variant }: { variant: ReturnType<typeof experienceFeedbackStatusDotVariant> }) {
  return (
    <span
      className={cn(
        "inline-block size-[7px] shrink-0 rounded-full align-middle",
        variant === "ring" && "border-[1.5px] border-muted-foreground/50 bg-transparent",
        variant === "brand" && "bg-brand",
        variant === "solid" && "bg-muted-foreground/70",
        variant === "pulse" &&
          "bg-brand motion-safe:animate-[feedback-status-pulse_1.4s_ease-in-out_infinite] motion-reduce:opacity-100",
      )}
      aria-hidden
    />
  );
}

/**
 * The list's「流程状态」cell, in the shape Ones uses: the state itself is the
 * control. Clicking it opens the states this viewer may move the feedback to;
 * a viewer with no options (or a terminal feedback) gets the plain pill.
 */
export function FeedbackWorkflowCell({
  row,
  onTransitionStatus,
  onViewWorkflow,
  pending,
}: {
  row: ExperienceFeedbackListItem;
  onTransitionStatus?: (row: ExperienceFeedbackListItem, choice: { to_status: string; action: string }) => void;
  onViewWorkflow?: (row: ExperienceFeedbackListItem) => void;
  pending?: boolean;
}) {
  const label = experienceFeedbackStatusLabel(row.status, row.type_key);
  const dot = experienceFeedbackStatusDotVariant(row.status, row.type_key);
  const choices = feedbackRowStatusChoices(row);
  const showVerifyHint = feedbackRowNeedsVerifyHint(row);

  const pill = (
    <span className="inline-flex max-w-full items-center gap-1.5 whitespace-nowrap">
      <span className="inline-flex items-center gap-1.5 min-w-0">
        <StatusDot variant={dot} />
        <span className="truncate text-body">{label}</span>
      </span>
      {showVerifyHint ? (
        <span className="shrink-0 rounded-md bg-warning/15 px-1 py-0.5 text-[10px] font-semibold text-warning">
          需你验证
        </span>
      ) : null}
    </span>
  );

  if (choices.length === 0 && !onViewWorkflow) return pill;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={cn(
              "h-6 max-w-full gap-1 px-1.5 text-body font-normal",
              choices.length > 0 ? "border-border hover:border-brand/50" : "border-transparent",
            )}
            disabled={pending}
            onClick={(event) => event.stopPropagation()}
          >
            {pill}
            {choices.length > 0 ? <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden /> : null}
          </Button>
        }
      />
      <DropdownMenuContent align="start" className="min-w-52">
        {/* `DropdownMenuLabel` is Base UI's Menu.GroupLabel, which throws
            (invariant #31) unless a Menu.Group wraps it. */}
        <DropdownMenuGroup>
          <DropdownMenuLabel>选择流转状态</DropdownMenuLabel>
          {choices.map((choice) => (
            <DropdownMenuItem
              key={choice.to_status}
              disabled={pending}
              onClick={() => onTransitionStatus?.(row, choice)}
            >
              <StatusDot variant={experienceFeedbackStatusDotVariant(choice.to_status, row.type_key)} />
              {experienceFeedbackStatusLabel(choice.to_status, row.type_key)}
            </DropdownMenuItem>
          ))}
          {choices.length === 0 ? (
            <DropdownMenuItem disabled>当前状态无可流转选项</DropdownMenuItem>
          ) : null}
        </DropdownMenuGroup>
        {onViewWorkflow ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onViewWorkflow(row)}>
              <GitMerge className="size-3.5" aria-hidden />
              查看状态流程图
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

