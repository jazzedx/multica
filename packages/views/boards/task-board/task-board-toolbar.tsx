"use client";

import {
  TASK_PERIOD_WINDOWS,
  type CollaborationWindow,
} from "@multica/core/collaboration";
import type { IssueWorkflow } from "@multica/core/types";
import { BoardSelect } from "../../common/board-select";
import { SegmentedToggle } from "../../common/segmented-toggle";
import { IssueSearchField } from "../../issues/components/issue-search-field";
import { useBoardsT } from "../i18n";
import type { WorkflowScope } from "./task-board-scope";

const WINDOW_KEYS = { 168: "week", 720: "month", 0: "all" } as const satisfies Record<(typeof TASK_PERIOD_WINDOWS)[number], string>;

export function TaskBoardToolbar({
  workflows,
  scope,
  onScopeChange,
  search,
  onSearchChange,
  windowHours,
  onWindowHoursChange,
}: {
  workflows: readonly IssueWorkflow[] | undefined;
  scope: WorkflowScope;
  onScopeChange: (scope: WorkflowScope) => void;
  search: string;
  onSearchChange: (search: string) => void;
  windowHours: CollaborationWindow;
  onWindowHoursChange: (hours: CollaborationWindow) => void;
}) {
  const { t } = useBoardsT();
  const options = [
    { value: "all", label: t(($) => $.task.workflow.all) },
    ...(workflows ?? []).map((workflow) => ({
      value: workflow.id,
      label: [
        workflow.name,
        workflow.is_default ? t(($) => $.task.workflow.default_badge) : "",
        t(($) => $.task.workflow.step_count, { count: workflow.steps.length }),
      ]
        .filter(Boolean)
        .join(" · "),
    })),
  ];

  return (
    <div className="flex flex-none flex-wrap items-center gap-2">
      <BoardSelect
        value={scope.kind === "all" ? "all" : (scope.workflowId ?? "all")}
        options={options}
        onChange={(value) =>
          onScopeChange(value === "all" ? { kind: "all" } : { kind: "workflow", workflowId: value })
        }
        label={t(($) => $.task.workflow.label)}
        ariaLabel={t(($) => $.task.workflow.menu_title)}
        className="w-72 max-w-full"
      />
      <IssueSearchField
        value={search}
        onChange={onSearchChange}
        placeholder={t(($) => $.task.delivery.search_placeholder)}
        clearLabel={t(($) => $.task.delivery.search_clear)}
        className="max-w-full"
      />
      <SegmentedToggle
        size="board"
        value={String(windowHours) as `${CollaborationWindow}`}
        options={TASK_PERIOD_WINDOWS.map(
          (hours) => [String(hours) as `${CollaborationWindow}`, t(($) => $.window[WINDOW_KEYS[hours]])] as const,
        )}
        onChange={(value) => onWindowHoursChange(Number(value) as CollaborationWindow)}
        aria-label={t(($) => $.window.label)}
      />
    </div>
  );
}
