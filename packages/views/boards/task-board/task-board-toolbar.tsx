"use client";

import { ChevronDown } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  COLLABORATION_WINDOWS,
  type CollaborationWindow,
} from "@multica/core/collaboration";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import type { IssueWorkflow } from "@multica/core/types";
import { SegmentedToggle } from "../../common/segmented-toggle";
import { useBoardsT } from "../i18n";
import type { WorkflowScope } from "./task-board-scope";

const WINDOW_KEYS = { 1: "hour", 24: "day", 168: "week" } as const satisfies Record<CollaborationWindow, string>;

export function TaskBoardToolbar({
  workflows,
  scope,
  onScopeChange,
  windowHours,
  onWindowHoursChange,
}: {
  workflows: readonly IssueWorkflow[] | undefined;
  scope: WorkflowScope;
  onScopeChange: (scope: WorkflowScope) => void;
  windowHours: CollaborationWindow;
  onWindowHoursChange: (hours: CollaborationWindow) => void;
}) {
  const { t } = useBoardsT();
  const currentId = scope.kind === "workflow" ? scope.workflowId : undefined;
  const currentLabel = scope.kind === "all" ? t(($) => $.task.workflow.all) :
    workflows?.find((w) => w.id === currentId)?.name ?? t(($) => $.task.workflow.unknown);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="outline" size="sm" className="h-7 gap-1 text-label font-medium">
                {t(($) => $.task.workflow.label)}
                <span className="max-w-[12rem] truncate font-semibold text-foreground">{currentLabel}</span>
                <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="w-80">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t(($) => $.task.workflow.menu_title)}</DropdownMenuLabel>
              <DropdownMenuItem
                onClick={() => onScopeChange({ kind: "all" })}
                className={scope.kind === "all" ? "bg-accent" : undefined}
              >
                {t(($) => $.task.workflow.all)}
              </DropdownMenuItem>
              {(workflows ?? []).map((wf) => (
                <DropdownMenuItem
                  key={wf.id}
                  onClick={() => onScopeChange({ kind: "workflow", workflowId: wf.id })}
                  className={scope.kind === "workflow" && scope.workflowId === wf.id ? "bg-accent" : undefined}
                >
                  <span className="block font-medium">{wf.name}</span>
                  <span className="block text-caption text-muted-foreground">
                    {t(($) => $.task.workflow.step_count, { count: wf.steps.length })}
                    {wf.is_default ? ` · ${t(($) => $.task.workflow.default_badge)}` : ""}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <SegmentedToggle
          size="board"
          value={String(windowHours) as `${CollaborationWindow}`}
          options={COLLABORATION_WINDOWS.map(
            (hours) => [String(hours) as `${CollaborationWindow}`, t(($) => $.window[WINDOW_KEYS[hours]])] as const,
          )}
          onChange={(value) => onWindowHoursChange(Number(value) as CollaborationWindow)}
          aria-label={t(($) => $.window.label)}
        />
      </div>
      <p className="w-full text-caption text-muted-foreground">{t(($) => $.task.page_meta)}</p>
    </div>
  );
}